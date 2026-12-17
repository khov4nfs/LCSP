"""Show the model a short form of the pinned rule and requirement IDs.

The IDs are ``src-<64 hex>:<slug>`` and the model shortens or mistypes the hash when it copies one,
which the API then rejects. Only the model sees the short form: state, tools, events and the API keep
the real ID, because the response is restored before any other middleware reads it.
"""

from __future__ import annotations

import re
from dataclasses import replace
from functools import partial
from typing import Any, Callable

from langchain.agents.middleware import AgentMiddleware, ModelRequest, ModelResponse
from langchain_core.messages import BaseMessage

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


def _short_form(match: re.Match[str], known: dict[str, str]) -> str:
    """Business purpose: Choose the short alias the model sees for one long pinned ID.

    Business rules:
    - The alias is `src-` plus the first eight hash characters of the ID.
    - An alias already taken by a different long ID is never reused; the second ID stays long.

    Execution flow:
    1. Build the alias from the matched hash.
    2. Record it against the long ID in `known` unless another ID already holds it.

    Failure cases:
    - A clashing alias returns the long ID unchanged rather than merging two IDs.

    Side effects:
    - Adds one entry to the caller's `known` map; no other state is touched.
    """
    alias = f"src-{match[1]}"
    return alias if known.setdefault(alias, match[0]) == match[0] else match[0]


def _shorten_text(text: str, known: dict[str, str]) -> str:
    """Business purpose: Replace each pinned long ID in a text with its short form for the model.

    Business rules:
    - The short form is `src-` plus the first eight hash characters, so the slug after it stays readable.
    - A short form already taken by a different long ID is not reused; the second ID stays long.

    Execution flow:
    1. Find each long ID in the text.
    2. Record the short form against the long ID in `known` and substitute it when it is free for that ID.

    Failure cases:
    - A clashing short form leaves that long ID unchanged rather than merging two IDs.

    Side effects:
    - Adds entries to the caller's `known` map; no other state is touched.
    """

    return _LONG.sub(partial(_short_form, known=known), text)


def _restore_text(text: str, known: dict[str, str]) -> str:
    """Business purpose: Turn each short form the model wrote back into the real pinned ID.

    Business rules:
    - Only short forms recorded for this request are restored; anything else is left as written.

    Execution flow:
    1. Find each short form in the text.
    2. Substitute the recorded long ID when there is one.

    Failure cases:
    - An invented short form stays unchanged and is rejected later by the normal ID checks.

    Side effects:
    - None; reads the caller's `known` map.
    """
    return _SHORT.sub(lambda match: known.get(match[0], match[0]), text)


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

    def _shorten(self, request: ModelRequest) -> tuple[ModelRequest, Callable[[Any], Any]]:
        """Business purpose: Prepare one model request with short IDs and the matching restore step.

        Business rules:
        - The short form depends only on the ID, so it is the same on every turn and after a resume.
        - Two IDs that would share a short form keep the second one long.
        - Only short forms present in this request are restored.

        Execution flow:
        1. Shorten the system message and history while recording each short form.
        2. Return the request with a function that restores the model response.

        Failure cases:
        - A short form the model invents stays as written and is rejected by the usual ID checks.

        Side effects:
        - Pure; the agent state keeps the real IDs.
        """
        known: dict[str, str] = {}

        shorten = partial(_shorten_text, known=known)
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
