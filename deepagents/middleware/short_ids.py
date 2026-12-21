"""Show the model compact rule, requirement and accepted receipt IDs.

The IDs are ``src-<64 hex>:<slug>`` and the model shortens or mistypes the hash when it copies one,
which the API then rejects. Only the model sees the short form: state, tools, events and the API keep
the real ID, because the response is restored before any other middleware reads it.
"""

from __future__ import annotations

import re
from dataclasses import replace
from collections import Counter
from functools import partial
from typing import Any, Callable

from langchain.agents.middleware import AgentMiddleware, ModelRequest, ModelResponse
from langchain_core.messages import BaseMessage

# Only exact, server-issued IDs from this model turn may receive an evidence alias.
_RECEIPT = re.compile(r"(?<![\w-])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\w-])")
_LONG = re.compile(r"\bsrc-([0-9a-f]{8})[0-9a-f]{56}(?![0-9a-f])")
_SHORT = re.compile(r"\bsrc-[0-9a-f]{8}(?![0-9a-f])")
# Signed by the provider: a changed block is rejected on the next request.
_SIGNED_BLOCKS = {"thinking", "redacted_thinking", "reasoning"}


def _walk(value: Any, rewrite: Callable[[str], str]) -> Any:
    """Business purpose: Rewrite every string of a message payload while keeping its shape.

    Business rules:
    - Provider-signed reasoning blocks are returned untouched.

    Execution flow:
    1. Rewrite strings and recurse into lists and dictionaries, keys included.

    Failure cases:
    - Values of other types are returned as they are.

    Side effects:
    - Pure; builds new containers and leaves the input unchanged.
    """
    if isinstance(value, str):
        return rewrite(value)
    if isinstance(value, list):
        return [_walk(item, rewrite) for item in value]
    if isinstance(value, dict):
        if value.get("type") in _SIGNED_BLOCKS:
            return value
        return {_walk(key, rewrite): _walk(item, rewrite) for key, item in value.items()}
    return value


def _rewrite_message(message: BaseMessage, rewrite: Callable[[str], str]) -> BaseMessage:
    """Business purpose: Apply one ID rewrite to everything a message shows about IDs.

    Business rules:
    - Content, tool call arguments and provider extras are rewritten together so they never disagree.

    Execution flow:
    1. Rewrite the content and each populated tool call field on a copy.

    Failure cases:
    - None; absent fields are skipped.

    Side effects:
    - Pure; the stored message is not modified.
    """
    update = {"content": _walk(message.content, rewrite)}
    for name in ("tool_calls", "invalid_tool_calls", "additional_kwargs"):
        if getattr(message, name, None):
            update[name] = _walk(getattr(message, name), rewrite)
    return message.model_copy(update=update)


def _short_form(match: re.Match[str], known: dict[str, str], receipts: dict[str, str] | None = None) -> str:
    """Business purpose: Choose the short alias the model sees for one long pinned ID.

    Business rules:
    - A source alias uses the pinned hash. Evidence aliases require an explicit accepted receipt map.
    - An alias already taken by a different long ID is never reused; the second ID stays long.

    Execution flow:
    1. Build the alias from the matched hash.
    2. Record it against the long ID in `known` unless another ID already holds it.

    Failure cases:
    - A clashing alias returns the long ID unchanged rather than merging two IDs.

    Side effects:
    - Adds one entry to the caller's `known` map; no other state is touched.
    """
    # Customer text and model history cannot mint their own receipt aliases.
    if receipts is not None:
        alias = receipts.get(match[0])
        if not alias:
            return match[0]
    else:
        alias = f"src-{match[1]}"
    return alias if known.setdefault(alias, match[0]) == match[0] else match[0]


def _shorten_text(text: str, known: dict[str, str], receipts: dict[str, str] | None = None) -> str:
    """Business purpose: Replace each pinned long ID in a text with its short form for the model.

    Business rules:
    - The short form is `src-` plus the first eight hash characters, so the slug after it stays readable.
    - A short form already taken by a different long ID is not reused; the second ID stays long.

    Execution flow:
    1. Compact whole accepted receipt IDs, then find each long rule ID in the text.
    2. Record the short form against the long ID in `known` and substitute it when it is free for that ID.

    Failure cases:
    - A clashing short form leaves that long ID unchanged rather than merging two IDs.

    Side effects:
    - Adds entries to the caller's `known` map; no other state is touched.
    """

    # Only visible, non-colliding receipt IDs enter the response map.
    if receipts and "-" in text:
        text = _RECEIPT.sub(partial(_short_form, known=known, receipts=receipts), text)
    return _LONG.sub(partial(_short_form, known=known), text)


def _restore_text(text: str, known: dict[str, str]) -> str:
    """Business purpose: Turn each short form the model wrote back into the real pinned ID.

    Business rules:
    - Only short forms recorded for this request are restored; anything else is left as written.

    Execution flow:
    1. Resolve exact receipt values and locate shortened rule IDs in the text.
    2. Substitute the recorded long ID when there is one.

    Failure cases:
    - An invented short form stays unchanged and is rejected later by the normal ID checks.

    Side effects:
    - None; reads the caller's `known` map.
    """
    # A partial, stale or spliced receipt must reach validation unchanged.
    return known.get(text) or _SHORT.sub(lambda match: known.get(match[0], match[0]), text)


def _restore_response(response: Any, restore: Callable[[str], str]) -> Any:
    """Business purpose: Give outer middleware and tools the model's answer with real IDs again.

    Business rules:
    - A bare message and a model response wrapper are both restored before anything else reads them.

    Execution flow:
    1. Restore the message directly, or each message of the response result.

    Failure cases:
    - None; messages without IDs pass through unchanged.

    Side effects:
    - None; builds new message objects.
    """
    if isinstance(response, BaseMessage):
        return _rewrite_message(response, restore)
    return replace(response, result=[_rewrite_message(message, restore) for message in response.result])


class ShortIdMiddleware(AgentMiddleware):
    """Innermost model wrapper: shorten IDs on the way to the model and restore them on the way back."""

    def __init__(self, *, receipt_ids: Callable[[], list[str]] | None = None) -> None:
        # Other agents have no authority over Root's receipts.
        self.receipt_ids = receipt_ids

    def _shorten(self, request: ModelRequest) -> tuple[ModelRequest, Callable[[Any], Any]]:
        """Business purpose: Prepare one model request with short IDs and the matching restore step.

        Business rules:
        - The short form depends only on the ID, so it is the same on every turn and after a resume.
        - Two IDs that would share a short form keep the second one long.
        - Only short forms present in this request are restored.

        Execution flow:
        1. Derive collision-free aliases from the current accepted receipt IDs.
        2. Shorten the system message and history while recording each visible short form.
        3. Return the request with a function that restores the model response.

        Failure cases:
        - A short form the model invents stays as written and is rejected by the usual ID checks.

        Side effects:
        - Pure; the agent state keeps the real IDs.
        """
        known: dict[str, str] = {}

        # Do not learn UUIDs from customer text, file contents or model history.
        # Resolve whole reference values only. Never fuzzy-match a spliced UUID.
        ids = {eid for eid in self.receipt_ids() if _RECEIPT.fullmatch(eid)} if self.receipt_ids else set()
        counts = Counter(eid[:8] for eid in ids)
        aliases = {eid: "ev-" + eid[:8] for eid in ids if counts[eid[:8]] == 1}
        shorten = partial(_shorten_text, known=known, receipts=aliases)
        restore = partial(_restore_text, known=known)

        system = request.system_message
        shortened = request.override(
            system_message=_rewrite_message(system, shorten) if system is not None else None,
            messages=[_rewrite_message(message, shorten) for message in request.messages],
        )
        return shortened, lambda response: _restore_response(response, restore)

    def wrap_model_call(self, request: ModelRequest, handler: Callable[[ModelRequest], ModelResponse]) -> ModelResponse:
        """Business purpose: Keep long IDs out of the model's hands for a synchronous call.

        Business rules:
        - The response is restored before any outer middleware or tool reads it.

        Execution flow:
        1. Shorten the request, call the model, restore the response.

        Failure cases:
        - Model errors propagate unchanged.

        Side effects:
        - None beyond the wrapped model call.
        """
        shortened, restore_response = self._shorten(request)
        return restore_response(handler(shortened))

    async def awrap_model_call(self, request: ModelRequest, handler: Callable[[ModelRequest], Any]) -> ModelResponse:
        """Business purpose: Keep long IDs out of the model's hands for an asynchronous call.

        Business rules:
        - The response is restored before any outer middleware or tool reads it.

        Execution flow:
        1. Shorten the request, await the model, restore the response.

        Failure cases:
        - Model errors propagate unchanged.

        Side effects:
        - None beyond the wrapped model call.
        """
        shortened, restore_response = self._shorten(request)
        return restore_response(await handler(shortened))
