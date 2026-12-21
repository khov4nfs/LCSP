"""Working-context compaction and retention policy for LCSP agent workloads.

Governs working-context window bounds, trigger/keep thresholds, tool-argument
truncation, and output headroom per agent role (Assessment Root, Researcher,
Rule Set Preparation, Default) independently of cumulative execution budgets.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

ROLE_ASSESSMENT_ROOT = "assessment-root"
ROLE_REPOSITORY_RESEARCHER = "repository-researcher"
ROLE_RULE_SET_PREPARATION = "rule-set-preparation"
ROLE_DEFAULT = "default"

TRIGGER_MODE_FRACTION = "fraction"
TRIGGER_MODE_TOKENS = "tokens"
TRIGGER_MODE_MESSAGES = "messages"

KEEP_MODE_FRACTION = "fraction"
KEEP_MODE_TOKENS = "tokens"
KEEP_MODE_MESSAGES = "messages"

CRITICAL_CONTEXT_CATEGORIES = (
    "PINNED_SCOPE",
    "RULE_IDS",
    "LEGAL_CITATIONS",
    "LEGAL_EXCEPTIONS",
    "VERIFIED_EVIDENCE",
    "ACCEPTED_CASE_FACTS",
    "CONFIRMED_HITL_FACTS",
    "UNRESOLVED_AND_OPEN_REQUESTS",
    "CONTRADICTIONS_AND_INVALIDATIONS",
    "STALE_AND_INVALIDATED",
    "SCRATCH_AND_OFFLOAD_PATHS",
)

SUMMARY_NON_PROMOTION_MARKER = (
    "AUTHORITY: SUMMARY_WORKING_CONTEXT_ONLY — NOT_ACCEPTED_EVIDENCE_OR_VERDICT; "
    "USE_PRESERVED_IDS_FETCH_ONLY_WHAT_IS_MISSING"
)
# Summaries persisted before the auditor-autonomy change carry the former marker; strip it on the next compaction.
_LEGACY_SUMMARY_NON_PROMOTION_MARKERS = (
    "AUTHORITY: SUMMARY_WORKING_CONTEXT_ONLY — NOT_ACCEPTED_EVIDENCE_OR_VERDICT; "
    "RE-READ_PINNED_SOURCES_BEFORE_DECISION",
)

_MAX_INLINE_ITEMS_DEFAULT = 32
_MAX_OVERFLOW_KEYS = 256
_MAX_INLINE_TEXT_CHARS = 240
# Aligns serialized invalidation/request reconciliation headroom with a single canonical 4,096-byte page (~1,024 est. tokens).
_MAX_RECONCILIATION_ENTRIES_DEFAULT = _MAX_INLINE_ITEMS_DEFAULT
_MAX_RECONCILIATION_BYTES_DEFAULT = 4096

_AUTHORITATIVE_ROOT_API_TOOLS = frozenset(
    {
        "get_assessment_context",
        "get_assessment_context_page",
        "get_assessment_context_detail",
        "get_assessment_coverage",
        "get_pinned_rule_set",
        "get_assessment_rule",
        "get_assessment_rule_detail",
        "get_rule_decision",
        "read_legal_source",
        "search_legal_source",
        "start_rule_investigation",
        "cite_repository_source",
        "cite_repository_document",
        "record_search_coverage",
        "accept_case_fact",
        "submit_rule_decision",
        "open_human_request",
        "open_human_requests_batch",
        "get_human_request_resume_page",
        "wait_for_human_requests",
        "report_human_fact_unresolvable",
        "report_existing_human_fact_unresolvable",
        "request_finalization",
        "submit_final_report",
    }
)

_NON_AUTHORITATIVE_TOOLS = frozenset(
    {
        "read_file",
        "grep",
        "glob",
        "ls",
        "write_file",
        "edit_file",
        "search_code_text",
        "search_code_graph",
        "trace_call_path",
        "get_repository_architecture",
        "task",
        "list_assessment_skills",
        "load_assessment_skill",
        "retrieve_shared_heuristics",
        "write_todos",
    }
)

# Native filesystem eviction and native overflow retry preserve ToolMessage.artifact.
# Keep a small digest, not a second copy of the authoritative payload in checkpoints.
_AUTHORITY_RECEIPT = "lcsp_authority_sha256"
_NATIVE_EVICTION_PREFIX = "Tool result too large, the result of this tool call "


def stamp_authoritative_tool_result(result: Any, *, tool_name: str, tool_call_id: str) -> Any:
    """Business purpose: Bind native offload recovery to the original governed JSON response.

    Business rules:
    - Only authoritative Root tools with matching native message identity and a JSON status receive a receipt.
    - The digest is checkpoint metadata, never new evidence or model-visible instruction.
    - Preserve unrelated artifacts and all original model-visible bytes.
    Execution flow:
    1. Match the tool response to its native request and parse the complete JSON envelope.
    2. Attach its SHA-256 to a copy of the ToolMessage artifact.
    Failure cases:
    - Non-authoritative, malformed, or mismatched results pass through unchanged.
    Side effects:
    - Pure message copy; no filesystem access, provider call, or domain write.
    """
    if (tool_name not in _AUTHORITATIVE_ROOT_API_TOOLS or not tool_call_id
            or not isinstance(result, ToolMessage) or result.name != tool_name
            or result.tool_call_id != tool_call_id or result.status == "error"
            or not isinstance(result.content, str)):
        return result
    try:
        body = json.loads(result.content)
    except ValueError:
        return result
    if not isinstance(body, Mapping) or not isinstance(body.get("ok"), bool):
        return result
    if result.artifact is not None and not isinstance(result.artifact, Mapping):
        return result
    artifact = dict(result.artifact or {})
    artifact[_AUTHORITY_RECEIPT] = hashlib.sha256(result.content.encode("utf-8")).hexdigest()
    return result.model_copy(update={"artifact": artifact})


def bind_authority_redaction(original: Any, redacted: Any) -> Any:
    """Business purpose: Bind compaction to a governed result after native privacy redaction.

    Business rules:
    - Only the trusted privacy middleware may call this with its own output.
    - Existing receipts must still match the exact original inline body.
    Execution flow:
    1. Match the tool identity and original receipt before rebinding the redacted JSON.
    Failure cases:
    - Offloaded, modified or unrecognized inputs retain the previous fail-closed behavior.
    Side effects:
    - Returns a message copy without reading or writing stored authority.
    """
    # A damaged receipt or an eviction notice must never be blessed by a later redaction.
    if (original is redacted or not isinstance(original, ToolMessage) or not isinstance(redacted, ToolMessage)
            or not isinstance(original.artifact, Mapping) or not isinstance(original.content, str)
            or original.artifact.get(_AUTHORITY_RECEIPT) != hashlib.sha256(original.content.encode("utf-8")).hexdigest()):
        return redacted
    return stamp_authoritative_tool_result(redacted, tool_name=original.name, tool_call_id=original.tool_call_id)


def _authority_recovery_path(message: Any, backend: Any, *, artifacts_root: str | None = None) -> tuple[str, str] | None:
    """Business purpose: Locate only a native-evicted governed response with a checkpointed digest.

    Business rules:
    - The trusted native tool-call identity determines the artifact path, not model prose.
    - Intact responses require no storage read; non-authoritative messages are ignored.
    Execution flow:
    1. Check the message identity, receipt and currently visible content digest.
    2. Resolve the native artifact root and sanitized tool-call ID; verify the eviction notice.
    Failure cases:
    - A malformed receipt or changed non-eviction payload raises before any summary call.
    Side effects:
    - Pure identity and digest validation; no backend access.
    """
    if (not isinstance(message, ToolMessage) or message.name not in _AUTHORITATIVE_ROOT_API_TOOLS
            or not isinstance(message.artifact, Mapping) or _AUTHORITY_RECEIPT not in message.artifact):
        return None
    digest = message.artifact[_AUTHORITY_RECEIPT]
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise AssertionError("AUTHORITY_OFFLOAD_RECEIPT_INVALID")
    if isinstance(message.content, str) and hashlib.sha256(message.content.encode("utf-8")).hexdigest() == digest:
        return None
    from deepagents.backends import CompositeBackend
    from deepagents.backends.utils import sanitize_tool_call_id

    root = artifacts_root if artifacts_root is not None else (backend.artifacts_root if isinstance(backend, CompositeBackend) else "/")
    first_line = message.content.split("\n", 1)[0] if isinstance(message.content, str) else ""
    if not message.tool_call_id or not first_line.startswith(_NATIVE_EVICTION_PREFIX):
        # Keep the failure diagnostic structural so it cannot disclose unredacted source text.
        raise AssertionError(
            f"AUTHORITY_OFFLOAD_IDENTITY_MISMATCH: not a native eviction notice tool={message.name} "
            f"content_type={type(message.content).__name__} content_len={len(message.content)} "
            f"has_tool_call_id={bool(message.tool_call_id)}"
        )
    # Threads checkpointed before the artifact root was configured evicted under "/"; both roots are trusted runtime
    # configuration, and the notice must still name exactly the path derived from this native tool-call identity.
    for candidate_root in (root, "/"):
        path = f"{candidate_root.rstrip('/')}/large_tool_results/{sanitize_tool_call_id(message.tool_call_id)}"
        if first_line.endswith(f"was saved in the filesystem at this path: {path}"):
            return path, digest
    raise AssertionError(
        f"AUTHORITY_OFFLOAD_IDENTITY_MISMATCH: notice names a different path tool={message.name}"
    )


def _verified_authority_message(message: ToolMessage, downloaded: Sequence[Any], digest: str) -> ToolMessage:
    """Business purpose: Recover original authority for deterministic P19 classification only.

    Business rules:
    - Exact original UTF-8 bytes must match the digest captured before native eviction.
    - A mutable scratch file alone can never establish authority.
    Execution flow:
    1. Validate the backend download and its SHA-256.
    2. Decode and return an ephemeral message copy with the original JSON.
    Failure cases:
    - Missing, unreadable, malformed or changed bytes fail closed before inference.
    Side effects:
    - Pure message copy; no checkpoint or domain mutation.
    """
    item = downloaded[0] if len(downloaded) == 1 else None
    content = getattr(item, "content", None)
    if (getattr(item, "error", None) or not isinstance(content, bytes)
            or hashlib.sha256(content).hexdigest() != digest):
        raise AssertionError("AUTHORITY_OFFLOAD_CONTENT_MISMATCH")
    return message.model_copy(update={"content": content.decode("utf-8")})


def recover_authoritative_offloads(
    messages: Sequence[Any], backend: Any, *, artifacts_root: str | None = None,
) -> list[Any]:
    """Business purpose: Verify evicted authority before synchronous governed compaction.

    Business rules:
    - Read only receipt-bound native artifacts; leave all other messages unchanged.
    - The explicit artifact root, when supplied by the resume boundary, is trusted runtime configuration.
    Execution flow:
    1. Resolve each receipt-bound recovery path and verify exact downloaded bytes.
    2. Return a classification-only view without modifying original messages.
    Failure cases:
    - Missing or tampered artifacts propagate before summary inference.
    Side effects:
    - May read the assessment-local scratch backend; never writes or invokes a model.
    """
    recovered = []
    for message in messages:
        identity = _authority_recovery_path(message, backend, artifacts_root=artifacts_root)
        if identity is None:
            recovered.append(message)
            continue
        path, digest = identity
        recovered.append(_verified_authority_message(message, backend.download_files([path]), digest))
    return recovered


async def arecover_authoritative_offloads(messages: Sequence[Any], backend: Any) -> list[Any]:
    """Business purpose: Verify evicted authority before asynchronous governed compaction.

    Business rules:
    - Apply the same receipt, scope and exact-byte requirements as synchronous recovery.
    Execution flow:
    1. Resolve each receipt-bound path and await the native backend download.
    2. Return the verified classification-only view in original order.
    Failure cases:
    - Invalid receipts, unreadable or changed bytes abort before summary inference.
    Side effects:
    - May read the assessment-local scratch backend; no writes or model calls.
    """
    recovered = []
    for message in messages:
        identity = _authority_recovery_path(message, backend)
        if identity is None:
            recovered.append(message)
            continue
        path, digest = identity
        recovered.append(_verified_authority_message(message, await backend.adownload_files([path]), digest))
    return recovered


_INVALIDATED_STATES = frozenset({"INVALIDATED", "SUPERSEDED", "RETRACTED", "REVOKED", "REJECTED", "STALE"})
_NON_EFFECTIVE_LEGAL_STATUSES = frozenset({"REPEALED", "FUTURE", "UNKNOWN", "NOT_YET_EFFECTIVE", "SUPERSEDED"})
_UNRESOLVED_HUMAN_REQUEST_STATUSES = frozenset({"OPEN", "UNKNOWN"})
_NON_RESOLVED_TERMINAL_REQUEST_STATUSES = frozenset({"SUPERSEDED", "CANCELLED"})
_BLOCKING_HUMAN_REQUEST_STATES = frozenset({"OPEN", "UNKNOWN", "AMBIGUOUS_ORDER", "SUPERSEDED", "CANCELLED"})

_RULE_ID_RE = re.compile(r"\b(?:VN-[A-Z0-9-]+|ER-[A-Za-z0-9-]+|ar-[A-Za-z0-9-]+)\b")
_EVIDENCE_ID_RE = re.compile(r"\b(?:ev-[A-Za-z0-9-]+|sc-[A-Za-z0-9-]+)\b")
_FACT_ID_RE = re.compile(r"\b(?:fact-[A-Za-z0-9-]+)\b")
_REQUEST_ID_RE = re.compile(r"\b(?:hr-[A-Za-z0-9-]+)\b")
_LEGAL_DOC_RE = re.compile(r"\b\d{1,4}-\d{4}-[A-Z]{2,}(?:-[A-Z]+)*\b")
_LOCATOR_RE = re.compile(r"\b(?:art-\d+(?:::cl-\d+)?(?:::pt-[a-z0-9]+)?|Điều\s+\d+(?:\s+khoản\s+\d+)?(?:\s+điểm\s+[a-zđ])?)\b")
_SHA256_RE = re.compile(r"\b[0-9a-f]{64}\b")
_SCRATCH_PATH_RE = re.compile(r"/\.lcsp/agent/[A-Za-z0-9_./-]+|/conversation_history/[A-Za-z0-9_./-]+")
_EXCEPTION_CUES = (
    "trừ trường hợp",
    "ngoại trừ",
    "miễn trừ",
    "không áp dụng đối với",
    "không thực hiện yêu cầu",
    "except ",
    "unless ",
    "exempt",
)
_CONTRADICTION_CUES = (
    "INVALIDATED",
    "SUPERSEDED",
    "CONTRADICTORY_CONFIRMED_FACTS",
    "contradict",
    "conflict",
    "mismatch",
    "inconsistent",
    "counter-evidence",
    "counterevidence",
    "bypass",
    "unreachable",
    "skipped",
    "mâu thuẫn",
    "xung đột",
)


@dataclass(frozen=True)
class WorkingContextPolicy:
    """Immutable working-context policy configuration for an agent role."""

    role: str
    trigger: tuple[str, float | int]
    keep: tuple[str, float | int]
    truncate_args_settings: dict[str, tuple[str, int]]
    output_headroom_tokens: int
    trim_tokens_to_summarize: int
    max_working_context_tokens: int | None = None


def normalize_working_context_role(role: str) -> str:
    """Business purpose: Normalize arbitrary agent role strings to canonical working-context roles.

    Business rules:
    - Hyphenated and underscored names are handled uniformly in case-insensitive fashion.
    - Known roles for assessment-root, repository-researcher, and rule-set-preparation map to their canonical strings.
    - Unrecognized or empty role strings safely fall back to the default role.

    Execution flow:
    1. Strip whitespace, convert to lowercase, and normalize hyphens to underscores.
    2. Check against known role patterns.
    3. Return the matching canonical role or default.

    Failure cases:
    - Empty, none, or non-matching role strings return the canonical default role.

    Side effects:
    - Pure function; performs string matching without external side effects.
    """
    if not role or not isinstance(role, str):
        return ROLE_DEFAULT
    clean = role.strip().lower().replace("-", "_")
    if clean in ("assessment_root", "root"):
        return ROLE_ASSESSMENT_ROOT
    if clean in ("repository_researcher", "researcher"):
        return ROLE_REPOSITORY_RESEARCHER
    if clean in ("rule_set_preparation", "preparation"):
        return ROLE_RULE_SET_PREPARATION
    return ROLE_DEFAULT


def _parse_positive_int_env(env_name: str, fallback: int) -> int:
    """Business purpose: Read an optional positive integer override from the environment.

    Business rules:
    - Only positive integers (> 0) are accepted.
    - Missing or non-numeric values return the supplied fallback.

    Execution flow:
    1. Check presence of environment variable.
    2. Convert to int and verify positivity.
    3. Return valid value or fallback.

    Failure cases:
    - Non-numeric or non-positive values safely return the fallback value.

    Side effects:
    - Pure function reading process environment without mutation.
    """
    raw = os.environ.get(env_name)
    if not raw:
        return fallback
    try:
        val = int(raw.strip())
        return val if val > 0 else fallback
    except (ValueError, TypeError):
        return fallback


def _parse_float_env(env_name: str, fallback: float) -> float:
    """Business purpose: Read an optional float fraction override from the environment.

    Business rules:
    - Only fractions strictly between 0.0 and 1.0 are accepted.
    - Missing or out-of-bounds values return the fallback.

    Execution flow:
    1. Check presence of environment variable.
    2. Convert to float and verify 0.0 < val < 1.0.
    3. Return valid fraction or fallback.

    Failure cases:
    - Values <= 0.0, >= 1.0, or non-float strings return the fallback.

    Side effects:
    - Pure function reading process environment without mutation.
    """
    raw = os.environ.get(env_name)
    if not raw:
        return fallback
    try:
        val = float(raw.strip())
        return val if 0.0 < val < 1.0 else fallback
    except (ValueError, TypeError):
        return fallback


def resolve_working_context_policy(
    role: str,
    model: Any | None = None,
    options: Mapping[str, Any] | None = None,
) -> WorkingContextPolicy:
    """Business purpose: Resolve the authoritative working-context policy for an agent role and model.

    Business rules:
    - Enforce explicit role-tailored compaction thresholds, retention policies, and output headroom.
    - Ensure output headroom is preserved so model generations never trigger context-overflow errors.
    - An explicit Admin trigger reserves output headroom. Otherwise Root uses its cost-control ceiling or 80% of input.
    - Other roles with model profiles use fraction-based compaction calibrated against that capacity.
    - If a model lacks profile metadata, safe fixed-token thresholds bound the working context.
    - Dynamic max_output_tokens in model options expands headroom to prevent truncated responses.

    Execution flow:
    1. Normalize role to its canonical representation.
    2. Inspect model profile and options for context window and max output tokens.
    3. Determine role-specific base defaults for trigger, keep, argument truncation, and headroom.
    4. Prefer the configured route trigger and resolve environment defaults when omitted.
    5. Return an immutable WorkingContextPolicy instance.

    Failure cases:
    - Negative or malformed options raise ValueError to fail closed.

    Side effects:
    - Pure calculation; does not mutate the model instance or execute inference calls.
    """
    canonical_role = normalize_working_context_role(role)

    # 1. Inspect model capacity from profile
    profile = getattr(model, "profile", None)
    has_profile = (
        profile is not None
        and isinstance(profile, Mapping)
        and isinstance(profile.get("max_input_tokens"), int)
        and profile["max_input_tokens"] > 0
    )
    max_input_tokens: int | None = profile.get("max_input_tokens") if has_profile else None

    # 2. Inspect options for max_output_tokens and context_window_tokens
    # Native clients expose limits on their attached LCSP route, not SDK kwargs.
    from model_policy import model_route_config
    route = model_route_config(model)
    opts = options or (route.options if route else getattr(model, "options", None)) or {}
    if not isinstance(opts, (dict, Mapping)):
        opts = {}

    configured_output_tokens = opts.get("max_output_tokens")
    if configured_output_tokens is not None and (not isinstance(configured_output_tokens, int) or configured_output_tokens <= 0):
        raise ValueError(f"max_output_tokens must be a positive integer, got {configured_output_tokens!r}")

    context_window_tokens = opts.get("context_window_tokens")
    if context_window_tokens is not None and (not isinstance(context_window_tokens, int) or context_window_tokens <= 0):
        raise ValueError(f"context_window_tokens must be a positive integer, got {context_window_tokens!r}")

    effective_context_window = context_window_tokens or max_input_tokens

    # 3. Base defaults by role
    if canonical_role == ROLE_ASSESSMENT_ROOT:
        base_headroom = 8192
        base_trim = 8192
        base_keep = (KEEP_MODE_MESSAGES, 10)
        base_truncate = {"trigger": ("messages", 20), "keep": ("messages", 10)}
        # Why: The one-million-token route made the former 80% trigger effectively unreachable
        # during a normal Assessment Root run, while a 250k ceiling (with chars_per_token=2.0)
        # summarized too early (~145k real tokens) and dropped active rule state mid-audit.
        # How: Use a 500k ceiling (or LCSP_ROOT_COMPACTION_TRIGGER_TOKENS when configured at
        # runtime), or 80% of a smaller declared input window.
        # Pinned legal facts still use governed summary preservation.
        # Invariants: This bounds replayed context, not per-call output or cumulative run usage.
        raw_root_trigger = os.environ.get("LCSP_ROOT_COMPACTION_TRIGGER_TOKENS", "").strip()
        root_trigger_ceiling = 500_000
        if raw_root_trigger:
            try:
                parsed_trigger = int(raw_root_trigger)
                if parsed_trigger > 0:
                    root_trigger_ceiling = parsed_trigger
            except ValueError:
                pass
        base_trigger = (
            TRIGGER_MODE_TOKENS,
            min(root_trigger_ceiling, int(effective_context_window * 0.80))
            if effective_context_window is not None
            else root_trigger_ceiling,
        )

    elif canonical_role == ROLE_REPOSITORY_RESEARCHER:
        base_headroom = 4096
        base_trim = 4096
        base_keep = (KEEP_MODE_MESSAGES, 6)
        base_truncate = {"trigger": ("messages", 15), "keep": ("messages", 6)}
        if has_profile:
            base_trigger = (TRIGGER_MODE_FRACTION, 0.75)
        else:
            base_trigger = (TRIGGER_MODE_TOKENS, 70000)

    elif canonical_role == ROLE_RULE_SET_PREPARATION:
        base_headroom = 65536
        base_trim = 16384
        base_truncate = {"trigger": ("messages", 30), "keep": ("messages", 15)}
        if has_profile:
            base_trigger = (TRIGGER_MODE_FRACTION, 0.85)
            base_keep = (KEEP_MODE_FRACTION, 0.10)
        else:
            base_trigger = (TRIGGER_MODE_TOKENS, 850000)
            base_keep = (KEEP_MODE_MESSAGES, 15)

    else:  # DEFAULT
        base_headroom = 4096
        base_trim = 4096
        base_keep = (KEEP_MODE_MESSAGES, 10)
        base_truncate = {"trigger": ("messages", 20), "keep": ("messages", 10)}
        if has_profile:
            base_trigger = (TRIGGER_MODE_FRACTION, 0.80)
        else:
            base_trigger = (TRIGGER_MODE_TOKENS, 140000)

    # 4. Adapt output headroom
    output_headroom = base_headroom
    if configured_output_tokens and configured_output_tokens > output_headroom:
        output_headroom = configured_output_tokens

    output_headroom = _parse_positive_int_env("LCSP_WORKING_CONTEXT_OUTPUT_HEADROOM", output_headroom)

    # 4b. Allow customized compute_summarization_defaults (e.g. test harness monkeypatching)
    try:
        from deepagents.middleware.summarization import compute_summarization_defaults
        comp_defaults = compute_summarization_defaults(model) if model is not None else None
    except Exception:
        comp_defaults = None

    if (
        isinstance(comp_defaults, dict)
        and comp_defaults.get("trigger") is not None
        and comp_defaults["trigger"] != ("tokens", 170000)
        and comp_defaults["trigger"] != ("fraction", 0.85)
    ):
        base_trigger = comp_defaults["trigger"]
        if comp_defaults.get("keep") is not None:
            base_keep = comp_defaults["keep"]
        if "truncate_args_settings" in comp_defaults:
            base_truncate = comp_defaults["truncate_args_settings"]

    # 5. Environment overrides for trigger/keep
    # A saved threshold wins across roles, including those with fraction defaults.
    # Reject incompatible metadata instead of allowing the next output to overflow.
    saved_trigger = opts.get("compaction_trigger_tokens")
    if saved_trigger is not None:
        # Admin validates these limits as a pair. A legacy reserve could reject a
        # smaller model or allow a turn with too little space for its declared output.
        output_headroom = configured_output_tokens or output_headroom
        if (type(saved_trigger) is not int or saved_trigger <= 0 or not effective_context_window
                or saved_trigger + output_headroom > effective_context_window):
            raise ValueError("Invalid compaction trigger or insufficient output headroom")
        trigger = (TRIGGER_MODE_TOKENS, saved_trigger)
    elif base_trigger[0] == TRIGGER_MODE_FRACTION:
        trigger_val = _parse_float_env("LCSP_WORKING_CONTEXT_TRIGGER_FRACTION", float(base_trigger[1]))
        trigger = (TRIGGER_MODE_FRACTION, trigger_val)
    elif base_trigger[0] == TRIGGER_MODE_TOKENS:
        trigger_val = _parse_positive_int_env("LCSP_WORKING_CONTEXT_TRIGGER_TOKENS", int(base_trigger[1]))
        trigger = (TRIGGER_MODE_TOKENS, trigger_val)
    else:
        # Preserve native message-count triggers rather than interpreting message counts as tokens.
        trigger = base_trigger

    if base_keep[0] == KEEP_MODE_MESSAGES:
        keep_val = _parse_positive_int_env("LCSP_WORKING_CONTEXT_KEEP_MESSAGES", int(base_keep[1]))
        keep = (KEEP_MODE_MESSAGES, keep_val)
    else:
        keep_val = _parse_float_env("LCSP_WORKING_CONTEXT_KEEP_FRACTION", float(base_keep[1]))
        keep = (KEEP_MODE_FRACTION, keep_val)

    return WorkingContextPolicy(
        role=role,
        trigger=trigger,
        keep=keep,
        truncate_args_settings=base_truncate,
        output_headroom_tokens=output_headroom,
        trim_tokens_to_summarize=base_trim,
        max_working_context_tokens=effective_context_window,
    )


def _message_text_fragments(message: Any) -> list[str]:
    """Business purpose: Extract all inspectable text fragments from a LangChain or dict message without mutating state.

    Business rules:
    - Captures string content, structured content blocks, and serialized tool call arguments so critical IDs are never missed.

    Execution flow:
    1. Read message content and normalize list/dict content blocks into text strings.
    2. Serialize any attached tool_calls payload cleanly for inspection.

    Failure cases:
    - Malformed or non-serializable tool payloads fall back to str() representation.

    Side effects:
    - Pure read-only extraction.
    """
    fragments: list[str] = []
    content = message.get("content") if isinstance(message, Mapping) else getattr(message, "content", None)
    if isinstance(content, str):
        if content:
            fragments.append(content)
    elif isinstance(content, Sequence):
        for block in content:
            if isinstance(block, str) and block:
                fragments.append(block)
            elif isinstance(block, Mapping):
                text = block.get("text")
                if isinstance(text, str) and text:
                    fragments.append(text)
    tool_calls = message.get("tool_calls") if isinstance(message, Mapping) else getattr(message, "tool_calls", None)
    if tool_calls:
        try:
            fragments.append(json.dumps(tool_calls, ensure_ascii=False, sort_keys=True, default=str))
        except Exception:
            fragments.append(str(tool_calls))
    return fragments


def _text_sha256(text: str) -> str:
    """Business purpose: Compute a deterministic SHA-256 digest for normalized textual content.

    Business rules:
    - Normalizes line endings (`\\r\\n` -> `\\n`) while preserving intentional internal newlines, semicolons, quotes, backslashes, and Vietnamese Unicode.

    Execution flow:
    1. Replace CRLF with LF and strip outer leading/trailing whitespace.
    2. Return full 64-character lowercase SHA-256 hex digest.

    Failure cases:
    - Coerces non-string inputs cleanly via str().

    Side effects:
    - Pure digest computation with no I/O.
    """
    normalized = str(text).replace("\r\n", "\n").strip()
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _collection_recovery_hint(collection: str) -> str:
    """Business purpose: Return canonical snapshot-bound bounded retrieval instructions for a Root context collection.

    Business rules:
    - Always requires obtaining current `snapshot_token` via `get_assessment_context()`, paging via `get_assessment_context_page`, and selecting actual `<detailIndex>` before invoking `get_assessment_context_detail`.
    - Never omits required `snapshot_token` or hardcodes `index=0`.

    Execution flow:
    1. Interpolate `collection` into the three-step canonical recovery sequence string.

    Failure cases:
    - Accepts any valid string collection name cleanly.

    Side effects:
    - Pure string formatting.
    """
    return (
        "get_assessment_context() -> "
        f"get_assessment_context_page(snapshot_token=<snapshot_token>,collection='{collection}',offset=0) -> "
        f"get_assessment_context_detail(snapshot_token=<snapshot_token>,collection='{collection}',index=<detailIndex>)"
    )


def _encode_ledger_json(data: Any) -> str:
    """Business purpose: Serialize preservation ledger entries losslessly on one delimiter-safe line.

    Business rules:
    - Encodes strings and dicts via UTF-8 JSON so semicolons, newlines, quotes, backslashes, and Vietnamese Unicode roundtrip identically.
    - Escapes `<` and `>` as `\\u003c` and `\\u003e` so literal closing-tag text inside record values can never terminate `<preserved_pinned_context>` prematurely.

    Execution flow:
    1. Serialize `data` via `json.dumps(..., ensure_ascii=False)`.
    2. Escape angle brackets cleanly.

    Failure cases:
    - Non-serializable fallback uses `default=str`.

    Side effects:
    - Pure string transformation.
    """
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"), default=str)
    return raw.replace("<", "\\u003c").replace(">", "\\u003e")


def _bound_reconciliation_state(
    *,
    invalidated_fact_ids: set[str],
    fact_state_by_id: Mapping[str, Mapping[str, Any]],
    invalidated_evidence_ids: set[str],
    evidence_state_by_id: Mapping[str, Mapping[str, Any]],
    request_revisions: Mapping[str, Mapping[str, Any]],
    prior_omitted_counts: Mapping[str, int] | None = None,
    max_entries: int = _MAX_RECONCILIATION_ENTRIES_DEFAULT,
    max_bytes: int = _MAX_RECONCILIATION_BYTES_DEFAULT,
) -> dict[str, Any]:
    """Business purpose: Enforce an explicit, headroom-derived size bound on serialized invalidation and request reconciliation state without weakening stale-authority safety.

    Business rules:
    - Bounds total retained reconciliation identities to `max_entries` (`_MAX_RECONCILIATION_ENTRIES_DEFAULT = 32`) and total serialized JSON bytes to `max_bytes` (`_MAX_RECONCILIATION_BYTES_DEFAULT = 4096`, aligned to one canonical page budget).
    - Keeps unresolved `OPEN`/`UNKNOWN`/`AMBIGUOUS_ORDER` requests, `DEMOTED` facts, and highest-revision invalidated records first when pruning is needed.
    - Never drops entries silently: whenever any identity is omitted or `prior_omitted_counts` is positive, marks `overflowed=True`, records exact `omittedCounts`, and sets `requiresCanonicalVerification=True` so omitted replays must verify via canonical APIs.

    Execution flow:
    1. Build prioritized ordered lists for requests, facts, and evidence records.
    2. Retain unfiltered output when within both `max_entries` and `max_bytes` and zero prior overflow existed.
    3. Iteratively trim lowest-priority records across maps/lists until total entries <= `max_entries` and UTF-8 JSON size <= `max_bytes`, emitting explicit overflow metadata.

    Failure cases:
    - Tight custom byte bounds gracefully retain as many priority entries as fit while keeping overflow flags intact.

    Side effects:
    - Pure deterministic serialization projection.
    """
    prior = {
        "facts": int((prior_omitted_counts or {}).get("facts") or 0),
        "evidence": int((prior_omitted_counts or {}).get("evidence") or 0),
        "requests": int((prior_omitted_counts or {}).get("requests") or 0),
    }

    def _compact_fact(info: Mapping[str, Any]) -> dict[str, Any]:
        """Business purpose: Project minimal safety-relevant metadata fields for serialized fact reconciliation state.

        Business rules:
        - Preserves state, revision, digest, ruleId, and request demotion linkage while dropping verbose extras cleanly.

        Execution flow:
        1. Copy non-empty safety keys into a compact dict.

        Failure cases:
        - Missing optional keys are omitted safely.

        Side effects:
        - Pure mapping projection.
        """
        out: dict[str, Any] = {}
        for k in ("state", "revision", "answerSha256", "ruleId", "demotedByRequestId", "demotedReqRevision"):
            if info.get(k) is not None and info.get(k) != "":
                out[k] = info[k]
        return out

    def _compact_ev(info: Mapping[str, Any]) -> dict[str, Any]:
        """Business purpose: Project minimal safety-relevant metadata fields for serialized evidence reconciliation state.

        Business rules:
        - Preserves invalidation state and revision without verbose extras cleanly.

        Execution flow:
        1. Copy non-empty evidence state and revision keys.

        Failure cases:
        - Missing optional keys are omitted cleanly.

        Side effects:
        - Pure mapping projection.
        """
        out: dict[str, Any] = {}
        for k in ("state", "revision"):
            if info.get(k) is not None and info.get(k) != "":
                out[k] = info[k]
        return out

    def _compact_req(info: Mapping[str, Any]) -> dict[str, Any]:
        """Business purpose: Project minimal safety-relevant metadata fields for serialized human request reconciliation state.

        Business rules:
        - Preserves request status, revision, and resolved/demoted fact linkage cleanly.

        Execution flow:
        1. Copy status, revision, and factId keys into a compact dict.

        Failure cases:
        - Missing optional keys are omitted safely.

        Side effects:
        - Pure mapping projection.
        """
        out: dict[str, Any] = {}
        for k in ("status", "revision", "factId"):
            if info.get(k) is not None and info.get(k) != "":
                out[k] = info[k]
        return out

    req_items = sorted(
        ((k, _compact_req(v)) for k, v in request_revisions.items()),
        key=lambda kv: (
            0 if str(kv[1].get("status") or "") in {"OPEN", "UNKNOWN", "AMBIGUOUS_ORDER"} else 1,
            -int(kv[1].get("revision") if isinstance(kv[1].get("revision"), int) else -1),
            kv[0],
        ),
    )
    all_fact_keys = sorted(set(fact_state_by_id.keys()) | set(invalidated_fact_ids))
    fact_items = sorted(
        (
            (
                fid,
                _compact_fact(fact_state_by_id.get(fid) or {"state": "INVALIDATED"}),
                fid in invalidated_fact_ids or str((fact_state_by_id.get(fid) or {}).get("state") or "").upper() in {"INVALIDATED", "SUPERSEDED", "RETRACTED", "REVOKED", "REJECTED", "STALE", "DEMOTED"},
            )
            for fid in all_fact_keys
        ),
        key=lambda row: (
            0 if str(row[1].get("state") or "") == "DEMOTED" else (1 if row[2] else 2),
            -int(row[1].get("revision") if isinstance(row[1].get("revision"), int) else -1),
            row[0],
        ),
    )
    all_ev_keys = sorted(set(evidence_state_by_id.keys()) | set(invalidated_evidence_ids))
    ev_items = sorted(
        (
            (
                eid,
                _compact_ev(evidence_state_by_id.get(eid) or {"state": "INVALIDATED"}),
                eid in invalidated_evidence_ids or str((evidence_state_by_id.get(eid) or {}).get("state") or "").upper() in _INVALIDATED_STATES,
            )
            for eid in all_ev_keys
        ),
        key=lambda row: (
            0 if row[2] else 1,
            -int(row[1].get("revision") if isinstance(row[1].get("revision"), int) else -1),
            row[0],
        ),
    )

    total_entries = len(req_items) + len(fact_items) + len(ev_items)
    unbounded_payload: dict[str, Any] = {
        "invalidatedFactIds": sorted(invalidated_fact_ids),
        "factStateById": {fid: val for fid, val, _ in fact_items},
        "invalidatedEvidenceIds": sorted(invalidated_evidence_ids),
        "evidenceStateById": {eid: val for eid, val, _ in ev_items},
        "requestRevisions": dict(req_items),
    }
    unbounded_bytes = len(_encode_ledger_json(unbounded_payload).encode("utf-8"))
    if total_entries <= max_entries and unbounded_bytes <= max_bytes and not any(prior.values()):
        return {
            **unbounded_payload,
            "overflowed": False,
            "maxEntries": max_entries,
            "maxBytes": max_bytes,
            "retainedEntries": total_entries,
            "totalObservedEntries": total_entries,
            "serializedBytes": unbounded_bytes,
            "omittedCounts": {"facts": 0, "evidence": 0, "requests": 0},
            "requiresCanonicalVerification": False,
        }

    # Proportionally allocate retained entry slots within max_entries while respecting high-priority requests/invalidations.
    req_keep = list(req_items)
    fact_keep = list(fact_items)
    ev_keep = list(ev_items)

    def _assemble(r_list: list[Any], f_list: list[Any], e_list: list[Any]) -> dict[str, Any]:
        """Business purpose: Build serialized bounded reconciliation payload with exact omitted and watermark counters.

        Business rules:
        - Computes cumulative omitted counts across facts, evidence, and requests and attaches canonical recovery instructions.

        Execution flow:
        1. Assemble kept invalidated lists and state dicts from trimmed priority slices.
        2. Attach overflowed flags, counts, and recovery hint.

        Failure cases:
        - Empty slices still emit valid bounded JSON watermark metadata cleanly.

        Side effects:
        - Pure dictionary construction.
        """
        omitted_f = prior["facts"] + (len(fact_items) - len(f_list))
        omitted_e = prior["evidence"] + (len(ev_items) - len(e_list))
        omitted_r = prior["requests"] + (len(req_items) - len(r_list))
        kept_f_inval = sorted(fid for fid, _, is_inv in f_list if is_inv and fid in invalidated_fact_ids)
        kept_e_inval = sorted(eid for eid, _, is_inv in e_list if is_inv and eid in invalidated_evidence_ids)
        return {
            "invalidatedFactIds": kept_f_inval,
            "factStateById": {fid: val for fid, val, _ in f_list},
            "invalidatedEvidenceIds": kept_e_inval,
            "evidenceStateById": {eid: val for eid, val, _ in e_list},
            "requestRevisions": {k: v for k, v in r_list},
            "overflowed": True,
            "maxEntries": max_entries,
            "maxBytes": max_bytes,
            "retainedEntries": len(r_list) + len(f_list) + len(e_list),
            "totalObservedEntries": total_entries + sum(prior.values()),
            "omittedCounts": {"facts": omitted_f, "evidence": omitted_e, "requests": omitted_r},
            "requiresCanonicalVerification": True,
            "recoveryTool": _collection_recovery_hint("facts"),
            "serializedBytes": 0,
        }

    while (len(req_keep) + len(fact_keep) + len(ev_keep)) > max_entries:
        # Drop lowest-priority tail from whichever category holds the most kept items (preserving requests above evidence/facts on ties).
        if len(fact_keep) >= len(ev_keep) and len(fact_keep) >= len(req_keep) and fact_keep:
            fact_keep.pop()
        elif len(ev_keep) >= len(req_keep) and ev_keep:
            ev_keep.pop()
        elif req_keep:
            req_keep.pop()
        elif fact_keep:
            fact_keep.pop()
        elif ev_keep:
            ev_keep.pop()
        else:
            break

    candidate = _assemble(req_keep, fact_keep, ev_keep)
    encoded_bytes = len(_encode_ledger_json(candidate).encode("utf-8")) + 5
    while encoded_bytes > max_bytes and (req_keep or fact_keep or ev_keep):
        if len(fact_keep) >= len(ev_keep) and len(fact_keep) >= len(req_keep) and fact_keep:
            fact_keep.pop()
        elif len(ev_keep) >= len(req_keep) and ev_keep:
            ev_keep.pop()
        elif req_keep:
            req_keep.pop()
        elif fact_keep:
            fact_keep.pop()
        elif ev_keep:
            ev_keep.pop()
        candidate = _assemble(req_keep, fact_keep, ev_keep)
        encoded_bytes = len(_encode_ledger_json(candidate).encode("utf-8")) + 5

    candidate["serializedBytes"] = len(_encode_ledger_json(candidate).encode("utf-8"))
    candidate["serializedBytes"] = len(_encode_ledger_json(candidate).encode("utf-8"))
    return candidate


def _extract_preserved_block_body(text: str) -> str | None:
    """Business purpose: Extract the bounded preserved-context ledger block body safely without truncating on escaped tag payloads.

    Business rules:
    - Matches `<preserved_pinned_context>` up to its closing `</preserved_pinned_context>` line delimiter.

    Execution flow:
    1. Locate the opening tag and the closing tag on a standalone line (or final closing tag).
    2. Return inner block body when found.

    Failure cases:
    - Missing or malformed tags return None cleanly.

    Side effects:
    - Pure read-only string search.
    """
    if not text:
        return None
    open_tag = "<preserved_pinned_context>"
    close_tag = "</preserved_pinned_context>"
    start_idx = text.rfind(open_tag)
    if start_idx < 0:
        return None
    body_start = start_idx + len(open_tag)
    end_idx = text.find(f"\n{close_tag}", body_start)
    if end_idx < 0:
        end_idx = text.find(close_tag, body_start)
    if end_idx < 0:
        return None
    return text[body_start:end_idx].strip()


def _decode_ledger_line_items(label: str, raw_vals: str) -> tuple[list[str], bool]:
    """Business purpose: Decode either R4 lossless JSON ledger arrays or R1-R3 semicolon-delimited legacy rows safely.

    Business rules:
    - JSON array lines (`[...]`) decode losslessly with exact Unicode, newlines, quotes, backslashes, and semicolons intact.
    - Legacy semicolon lines are split and checked for complete canonical anchors (`::`, ID prefix, or `[sha256=`); any fragmented/ambiguous legacy token sets `had_ambiguous=True` rather than silently promoting torn fragments.

    Execution flow:
    1. Parse JSON list cleanly when `raw_vals` starts with `[`.
    2. Otherwise split legacy semicolon entries and validate structural prefixes per label.

    Failure cases:
    - Corrupted JSON or split legacy fragments signal ambiguity cleanly so callers emit a canonical re-read obligation.

    Side effects:
    - Pure read-only parsing.
    """
    stripped = raw_vals.strip()
    if stripped.startswith("["):
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, list):
                return [str(v) for v in parsed if isinstance(v, str) and v], False
        except Exception:
            return [], True
    parts = [v.strip() for v in stripped.split(";") if v.strip()]
    structured_labels = {
        "LEGAL_CITATIONS",
        "LEGAL_EXCEPTIONS",
        "VERIFIED_EVIDENCE",
        "ACCEPTED_CASE_FACTS",
        "CONFIRMED_HITL_FACTS_DO_NOT_REASK",
    }
    if label not in structured_labels:
        return parts, False
    verified: list[str] = []
    had_ambiguous = False
    for part in parts:
        has_anchor = (
            "::" in part
            or "[sha256=" in part
            or "INCOMPLETE_MUST_RE_READ" in part
            or bool(_EVIDENCE_ID_RE.match(part))
            or bool(_FACT_ID_RE.match(part))
            or bool(_LEGAL_DOC_RE.match(part))
        )
        if has_anchor:
            verified.append(part)
        else:
            had_ambiguous = True
            if verified and "INCOMPLETE_MUST_RE_READ" not in verified[-1]:
                verified[-1] = f"{verified[-1]} [INCOMPLETE_MUST_RE_READ:LEGACY_SEMICOLON_SPLIT]"
    return verified, had_ambiguous


def _format_bounded_text(
    value: str,
    recovery_hint: str,
    *,
    max_chars: int = _MAX_INLINE_TEXT_CHARS,
) -> tuple[str, str, bool]:
    """Business purpose: Format bounded legal exception or HITL text without silently hiding late qualifiers or negations.

    Business rules:
    - Preserves full text untouched (including semicolons, quotes, backslashes, Vietnamese Unicode, and internal newlines) whenever length fits within `max_chars`.
    - When longer than `max_chars`, preserves both leading text and trailing text alongside full SHA-256 and an explicit incomplete-reread marker.
    - Never treats a clipped string as semantically complete.

    Execution flow:
    1. Normalize CRLF line endings to LF and compute full SHA-256 digest.
    2. Return full string when within budget, or head+tail+digest+incomplete marker when clipped.

    Failure cases:
    - Empty text returns an empty string, its SHA-256, and False.

    Side effects:
    - Pure string formatting with no I/O.
    """
    cleaned = str(value).replace("\r\n", "\n").strip()
    digest = _text_sha256(cleaned)
    if len(cleaned) <= max_chars:
        return cleaned, digest, False
    half = max(40, (max_chars - 20) // 2)
    bounded = (
        f"{cleaned[:half]} ...[TRUNCATED len={len(cleaned)} sha256={digest} "
        f"INCOMPLETE_MUST_RE_READ:{recovery_hint}]... {cleaned[-half:]}"
    )
    return bounded, digest, True


class _BoundedLedgerBucket:
    """Bounded category bucket that tracks exact inline items plus explicit overflow metadata."""

    def __init__(self, category: str, *, max_inline: int = _MAX_INLINE_ITEMS_DEFAULT, recovery_tool: str = "") -> None:
        """Business purpose: Initialize a bounded ledger bucket with explicit overflow accounting.

        Business rules:
        - Caps inline detailed items at `max_inline` while retaining compact overflow keys up to `_MAX_OVERFLOW_KEYS`.

        Execution flow:
        1. Store category metadata and initialize empty inline and overflow containers.

        Failure cases:
        - Clamps `max_inline` to at least 1.

        Side effects:
        - In-memory state initialization only.
        """
        self.category = category
        self.max_inline = max(1, int(max_inline))
        self.recovery_tool = recovery_tool
        self.inline: list[str] = []
        self.overflow_keys: list[str] = []
        self.unlisted_remainder: int = 0
        self._seen_keys: set[str] = set()

    @staticmethod
    def _compact_key(value: str) -> str:
        """Business purpose: Derive a deterministic compact identity key for deduplication and overflow pointers.

        Business rules:
        - Extracts canonical identity coordinates without retaining long prose bodies in overflow listings.

        Execution flow:
        1. Normalize whitespace and clip long items past identity coordinates cleanly.

        Failure cases:
        - Empty inputs return an empty string.

        Side effects:
        - Pure string extraction.
        """
        cleaned = " ".join(str(value).split()).strip()
        if len(cleaned) <= 96:
            return cleaned
        head = cleaned.split(": ", 1)[0].split(" | ", 1)[0]
        return head[:96]

    def add(self, value: str, *, recovery_key: str | None = None) -> None:
        """Business purpose: Record an item without silently dropping entries that exceed the inline capacity.

        Business rules:
        - Deduplicates identically normalized entries before allocating inline or overflow capacity.
        - Never discards items past `max_inline` without incrementing `overflow_keys` or `unlisted_remainder`.

        Execution flow:
        1. Normalize input string and skip empty or duplicate keys.
        2. Append to `inline` if under `max_inline`; otherwise record compact key in `overflow_keys` or increment `unlisted_remainder`.

        Failure cases:
        - Excess keys beyond `_MAX_OVERFLOW_KEYS` are counted in `unlisted_remainder` instead of growing memory unboundedly.

        Side effects:
        - Mutates bucket state in memory.
        """
        cleaned = str(value).replace("\r\n", "\n").strip()
        if not cleaned or cleaned in self._seen_keys:
            return
        self._seen_keys.add(cleaned)
        if len(self.inline) < self.max_inline:
            self.inline.append(cleaned)
            return
        compact = self._compact_key(recovery_key or cleaned)
        if compact and compact not in self.overflow_keys and len(self.overflow_keys) < _MAX_OVERFLOW_KEYS:
            self.overflow_keys.append(compact)
        else:
            self.unlisted_remainder += 1

    def add_priority(self, value: str) -> None:
        """Business purpose: Record a high-priority global watermark (such as overflow or replay quarantine) so it stays visible in `inline` even when earlier per-item entries reached `max_inline`.

        Business rules:
        - Preserves `len(self.inline) <= self.max_inline` without dropping the displaced per-item entry (moving it to `overflow_keys` or `unlisted_remainder`).

        Execution flow:
        1. Skip duplicates or insert directly if below `max_inline`.
        2. When full, demote the last non-watermark inline item into overflow tracking and prepend the priority item.

        Failure cases:
        - Empty inputs are ignored cleanly.

        Side effects:
        - Mutates `inline`, `overflow_keys`, and `unlisted_remainder` in memory.
        """
        cleaned = str(value).replace("\r\n", "\n").strip()
        if not cleaned or cleaned in self._seen_keys:
            return
        self._seen_keys.add(cleaned)
        if len(self.inline) < self.max_inline:
            self.inline.insert(0, cleaned)
            return
        displaced = self.inline.pop()
        compact = self._compact_key(displaced)
        if compact and compact not in self.overflow_keys and len(self.overflow_keys) < _MAX_OVERFLOW_KEYS:
            self.overflow_keys.append(compact)
        else:
            self.unlisted_remainder += 1
        self.inline.insert(0, cleaned)

    def remove_where(self, predicate: Any) -> None:
        """Business purpose: Remove superseded or resolved items during authoritative state reconciliation.

        Business rules:
        - Prunes matching entries from both inline and overflow containers cleanly so resolved requests or invalidated revisions do not linger.

        Execution flow:
        1. Filter inline and overflow lists using `predicate`.
        2. Recompute seen-key membership cleanly.

        Failure cases:
        - Safe no-op when no items match.

        Side effects:
        - Mutates bucket lists in memory.
        """
        self.inline = [item for item in self.inline if not predicate(item)]
        self.overflow_keys = [item for item in self.overflow_keys if not predicate(item)]
        self._seen_keys = set(self.inline)

    def record_carried_overflow(self, *, overflowed_keys: Sequence[str], overflowed_count: int) -> None:
        """Business purpose: Preserve carried-forward overflow pointers and remainder counts across repeated compaction cycles.

        Business rules:
        - Never drops prior `OVERFLOW_RECOVERY` items when compaction runs again before the agent calls page recovery tools.
        - Avoids duplicating entries already present in `inline` or `overflow_keys`.

        Execution flow:
        1. Add any carried compact keys not already tracked inline or in overflow_keys up to `_MAX_OVERFLOW_KEYS`.
        2. Adjust `unlisted_remainder` so the total preserved overflow count matches at least the carried count.

        Failure cases:
        - Non-positive or empty carried overflow inputs perform a safe no-op.

        Side effects:
        - Mutates `overflow_keys` and `unlisted_remainder` in memory.
        """
        target_total = max(0, int(overflowed_count))
        for raw_key in overflowed_keys:
            compact = self._compact_key(raw_key)
            if not compact or compact in self._seen_keys or compact in self.overflow_keys:
                continue
            if len(self.overflow_keys) < _MAX_OVERFLOW_KEYS:
                self.overflow_keys.append(compact)
            else:
                self.unlisted_remainder += 1
        current_overflow = len(self.overflow_keys) + self.unlisted_remainder
        if target_total > current_overflow:
            self.unlisted_remainder += target_total - current_overflow

    def overflow_metadata(self) -> dict[str, Any]:
        """Business purpose: Export explicit truncation and recovery state for this ledger category.

        Business rules:
        - Reports `truncated=True` whenever one or more items overflowed the inline cap.

        Execution flow:
        1. Count inline, overflow-listed, and unlisted remainder items.
        2. Return structured recovery metadata dictionary.

        Failure cases:
        - Always returns a well-formed summary dict.

        Side effects:
        - Pure read-only summary projection.
        """
        overflow_count = len(self.overflow_keys) + self.unlisted_remainder
        return {
            "totalCount": len(self.inline) + overflow_count,
            "inlineCount": len(self.inline),
            "overflowedCount": overflow_count,
            "truncated": overflow_count > 0,
            "overflowedKeys": list(self.overflow_keys),
            "unlistedRemainderCount": self.unlisted_remainder,
            "recoveryTool": self.recovery_tool,
        }


def _add_unique(target: list[str], value: str, *, max_items: int = 32) -> None:
    """Business purpose: Append normalized non-empty string tokens without duplication up to a bounded cap.

    Business rules:
    - Preserves insertion order so start/middle/end critical items remain deterministic and bounded.

    Execution flow:
    1. Strip surrounding whitespace and skip empty or already-recorded entries.
    2. Append until max_items is reached.

    Failure cases:
    - Excess entries beyond max_items are bounded cleanly without raising.

    Side effects:
    - Mutates target list in-memory.
    """
    cleaned = " ".join(str(value).split()).strip()
    if cleaned and cleaned not in target and len(target) < max_items:
        target.append(cleaned)


def _walk_json_payloads(text: str) -> list[Any]:
    """Business purpose: Parse embedded JSON objects or arrays from tool outputs and structured messages.

    Business rules:
    - Only parses valid JSON payloads; non-JSON prose returns an empty list without raising.

    Execution flow:
    1. Attempt full-string JSON parsing when text begins with '{' or '['.
    2. Return parsed payload list or empty list on decode failure.

    Failure cases:
    - Malformed JSON returns an empty list safely.

    Side effects:
    - Pure read-only parsing.
    """
    stripped = text.strip()
    if not stripped or stripped[0] not in "{[":
        return []
    try:
        return [json.loads(stripped)]
    except Exception:
        return []


def _message_kind_and_meta(message: Any) -> tuple[str, str | None, str | None, str | None, dict[str, Any]]:
    """Business purpose: Determine canonical message provenance without trusting free-text assertions.

    Business rules:
    - Distinguishes AI tool proposals, human messages, prior compaction summaries, and executed tool responses.

    Execution flow:
    1. Read role/type, tool name, tool_call_id, execution status, and additional_kwargs across LangChain or dict messages.
    2. Return normalized `(role, tool_name, tool_call_id, status, additional_kwargs)` tuple.

    Failure cases:
    - Unrecognized or custom message objects degrade safely to a neutral role with empty metadata rather than raising.

    Side effects:
    - Pure read-only message inspection.
    """
    if isinstance(message, ToolMessage):
        return (
            "tool",
            getattr(message, "name", None),
            getattr(message, "tool_call_id", None),
            getattr(message, "status", None),
            dict(getattr(message, "additional_kwargs", None) or {}),
        )
    if isinstance(message, AIMessage):
        return (
            "ai",
            None,
            None,
            None,
            dict(getattr(message, "additional_kwargs", None) or {}),
        )
    if isinstance(message, HumanMessage):
        return (
            "human",
            None,
            None,
            None,
            dict(getattr(message, "additional_kwargs", None) or {}),
        )
    if isinstance(message, Mapping):
        role = str(message.get("role") or message.get("type") or "other").lower()
        return (
            role,
            message.get("name"),
            message.get("tool_call_id"),
            message.get("status"),
            dict(message.get("additional_kwargs") or {}),
        )
    msg_type = str(getattr(message, "type", "other")).lower()
    return (
        msg_type,
        getattr(message, "name", None),
        getattr(message, "tool_call_id", None),
        getattr(message, "status", None),
        dict(getattr(message, "additional_kwargs", None) or {}),
    )


_ASSESSMENT_SCOPE_KEYS = ("assessmentId", "assessment_id", "scopeAssessmentId")
_TENANT_SCOPE_KEYS = ("tenantId", "tenant_id", "workspaceId", "ownerId")


def _scan_authoritative_payload_scope(
    node: Any,
    *,
    expected_assessment: str | None,
    expected_tenant: str | None,
    foreign_bucket: list[str],
    forbidden_foreign_pins: Sequence[str] | None = None,
) -> None:
    """Business purpose: Detect conflicting assessment or tenant scope inside structured authoritative JSON records.

    Business rules:
    - Inspects nested mappings and lists inside authoritative payloads rather than raw source prose so benign code examples never abort compaction.
    - Flags every mismatched `assessmentId`/`tenantId`/`workspaceId`/`ownerId` and any explicit forbidden pin inside structured values.

    Execution flow:
    1. Walk nested Mapping/Sequence nodes iteratively.
    2. Check scope fields against active expected pins and append unique contamination findings.

    Failure cases:
    - Absent expected pins skip mismatch checks for that dimension cleanly.

    Side effects:
    - Appends unique contamination strings into `foreign_bucket`.
    """
    stack: list[Any] = [node]
    while stack:
        current = stack.pop()
        if isinstance(current, Mapping):
            if expected_assessment:
                for key in _ASSESSMENT_SCOPE_KEYS:
                    val = current.get(key)
                    if isinstance(val, str) and val.strip() and val.strip() != expected_assessment:
                        _add_unique(foreign_bucket, f"foreign_assessmentId={val.strip()}")
            if expected_tenant:
                for key in _TENANT_SCOPE_KEYS:
                    val = current.get(key)
                    if isinstance(val, str) and val.strip() and val.strip() != expected_tenant:
                        _add_unique(foreign_bucket, f"foreign_tenantId={val.strip()}")
            if forbidden_foreign_pins:
                for val in current.values():
                    if isinstance(val, str):
                        for fpin in forbidden_foreign_pins:
                            if fpin and fpin in val:
                                _add_unique(foreign_bucket, f"forbidden_pin={fpin}")
            stack.extend(current.values())
        elif isinstance(current, (list, tuple)):
            stack.extend(current)


def _scan_pinned_scope_block(
    text: str,
    *,
    expected_assessment: str | None,
    expected_tenant: str | None,
    foreign_bucket: list[str],
) -> None:
    """Business purpose: Detect conflicting scope pins carried inside `<preserved_pinned_context>` ledger blocks.

    Business rules:
    - Validates `- PINNED_SCOPE:` lines (both R4 JSON arrays and legacy semicolon rows) inside `<preserved_pinned_context>` markers so summary prose remains distinct from structured ledger pins.

    Execution flow:
    1. Locate `<preserved_pinned_context>` block body in `text`.
    2. Inspect decoded `- PINNED_SCOPE:` key=value entries against `expected_assessment` and `expected_tenant`.

    Failure cases:
    - Summaries without `<preserved_pinned_context>` or without `PINNED_SCOPE` perform a safe no-op.

    Side effects:
    - Appends unique contamination findings into `foreign_bucket`.
    """
    body = _extract_preserved_block_body(text or "")
    if not body:
        return
    for line in body.splitlines():
        stripped = line.strip()
        if not stripped.startswith("- PINNED_SCOPE:"):
            continue
        raw_vals = stripped.split(":", 1)[1]
        entries, _ = _decode_ledger_line_items("PINNED_SCOPE", raw_vals)
        for entry in entries:
            if "=" not in entry:
                continue
            k, v = entry.split("=", 1)
            k = k.strip()
            v = v.strip()
            if not v:
                continue
            if k in _ASSESSMENT_SCOPE_KEYS and expected_assessment and v != expected_assessment:
                _add_unique(foreign_bucket, f"foreign_assessmentId={v}")
            elif k in _TENANT_SCOPE_KEYS and expected_tenant and v != expected_tenant:
                _add_unique(foreign_bucket, f"foreign_tenantId={v}")


def _record_non_authoritative_text_clues(
    text: str,
    source_label: str,
    leads_bucket: _BoundedLedgerBucket,
    rejected_bucket: _BoundedLedgerBucket,
) -> None:
    """Business purpose: Retain investigative leads from untrusted messages without promoting them into accepted evidence or facts.

    Business rules:
    - Scans AIMessages, unexecuted tool arguments, repo file reads, failed tools, and Researcher notes strictly as leads or rejected spoofs.
    - Never adds any match from untrusted surfaces to verified evidence, accepted HITL facts, or authoritative citations.

    Execution flow:
    1. Detect embedded spoofed `authority: HUMAN_CONFIRMED` / `fact-*` / `ev-*` tokens and file them under rejected or lead buckets.

    Failure cases:
    - Plain prose without identifier clues records nothing cleanly.

    Side effects:
    - Updates non-authoritative lead and rejected-claim buckets in memory.
    """
    if "HUMAN_CONFIRMED" in text or "HUMAN_PROVIDED" in text:
        for fid in _FACT_ID_RE.findall(text):
            rejected_bucket.add(f"UNTRUSTED_FACT_CLAIM({source_label}):{fid}")
    for fid in _FACT_ID_RE.findall(text):
        leads_bucket.add(f"lead({source_label}):{fid}")
    for eid in _EVIDENCE_ID_RE.findall(text):
        leads_bucket.add(f"lead({source_label}):{eid}")


def classify_critical_legal_evidence_context(
    messages: Sequence[Any],
    *,
    required_pins: Mapping[str, str] | None = None,
    max_inline_items: int = _MAX_INLINE_ITEMS_DEFAULT,
    max_reconciliation_entries: int | None = None,
    max_reconciliation_bytes: int = _MAX_RECONCILIATION_BYTES_DEFAULT,
) -> dict[str, Any]:
    """Business purpose: Classify critical legal, evidence, HITL, exception, contradiction, and scope items using runtime tool provenance.

    Business rules:
    - Scans every message uniformly from start, middle, and end before compaction trimming can drop earlier items.
    - Confers accepted evidence, accepted HITL facts, or authoritative legal citations ONLY from successful (`ok=True`, status != 'error') calls to `_AUTHORITATIVE_ROOT_API_TOOLS`.
    - Keeps unexecuted `AIMessage` tool arguments, `read_file`/search/Researcher (`task`) outputs, and rejected tool responses strictly in `nonAuthoritativeLeads` or `rejectedOrUntrusted`.
    - Preserves complete 64-hex SHA-256 digests, unbroken `(documentId, locator, sha256, effect)` bindings, full-or-flagged incomplete long texts, and explicit overflow recovery counters without silently discarding items past `max_inline_items`.
    - Reconciles `OPEN` HITL requests into `RESOLVED` and `INVALIDATED`/`SUPERSEDED` items out of active state cleanly across turns.
    - Flags any conflicting foreign `assessmentId` or `tenantId` in `foreignContamination`.

    Execution flow:
    1. Index executed `AIMessage.tool_calls` IDs without promoting argument values as accepted facts.
    2. Inspect each message according to role (`tool`, `human` summary carry-forward vs prose, `ai`) and reconcile active vs resolved vs invalidated items.
    3. Project exact lists, structured citation/HITL bindings, overflow states, and contamination findings.

    Failure cases:
    - Unstructured or empty messages produce empty category lists rather than failing compaction.

    Side effects:
    - Pure read-only classification over input messages.
    """
    pinned_bucket = _BoundedLedgerBucket("PINNED_SCOPE", max_inline=max_inline_items, recovery_tool="get_assessment_context")
    rules_bucket = _BoundedLedgerBucket("RULE_IDS", max_inline=max_inline_items, recovery_tool="get_pinned_rule_set")
    citations_bucket = _BoundedLedgerBucket("LEGAL_CITATIONS", max_inline=max_inline_items, recovery_tool="read_legal_source")
    exceptions_bucket = _BoundedLedgerBucket("LEGAL_EXCEPTIONS", max_inline=max_inline_items, recovery_tool="read_legal_source")
    evidence_bucket = _BoundedLedgerBucket("VERIFIED_EVIDENCE", max_inline=max_inline_items, recovery_tool=_collection_recovery_hint("evidence"))
    case_facts_bucket = _BoundedLedgerBucket("ACCEPTED_CASE_FACTS", max_inline=max_inline_items, recovery_tool=_collection_recovery_hint("facts"))
    hitl_bucket = _BoundedLedgerBucket("CONFIRMED_HITL_FACTS", max_inline=max_inline_items, recovery_tool=_collection_recovery_hint("humanRequests"))
    unresolved_bucket = _BoundedLedgerBucket("UNRESOLVED_AND_OPEN_REQUESTS", max_inline=max_inline_items, recovery_tool=_collection_recovery_hint("humanRequests"))
    contradictions_bucket = _BoundedLedgerBucket("CONTRADICTIONS_AND_INVALIDATIONS", max_inline=max_inline_items, recovery_tool="get_rule_decision")
    stale_bucket = _BoundedLedgerBucket("STALE_AND_INVALIDATED", max_inline=max_inline_items, recovery_tool="get_assessment_coverage")
    scratch_bucket = _BoundedLedgerBucket("SCRATCH_AND_OFFLOAD_PATHS", max_inline=max_inline_items, recovery_tool="read_file")
    leads_bucket = _BoundedLedgerBucket("NON_AUTHORITATIVE_LEADS", max_inline=max_inline_items, recovery_tool="read_legal_source / cite_repository_source")
    rejected_bucket = _BoundedLedgerBucket("REJECTED_OR_UNTRUSTED", max_inline=max_inline_items, recovery_tool="get_assessment_context")

    foreign_contamination: list[str] = []
    structured_citations: dict[str, dict[str, Any]] = {}
    structured_hitl: dict[str, dict[str, Any]] = {}
    tool_calls_by_id: dict[str, tuple[str, dict[str, Any]]] = {}
    invalidated_fact_ids: set[str] = set()
    invalidated_evidence_ids: set[str] = set()
    fact_state_by_id: dict[str, dict[str, Any]] = {}
    evidence_state_by_id: dict[str, dict[str, Any]] = {}
    request_revisions: dict[str, dict[str, Any]] = {}
    projected_facts_by_id: dict[str, dict[str, Any]] = {}
    resolved_requests_by_fact: dict[str, dict[str, dict[str, Any]]] = {}
    snapshot_identity_map: dict[tuple[str, str, int], dict[str, Any]] = {}
    partial_detail_objects: dict[tuple[str, str, int], dict[str, Any]] = {}
    expected_detail_keys: dict[tuple[str, str, int], set[str]] = {}
    invalidated_snapshots: set[str] = set()
    detail_fragments: dict[tuple[str, str, int, str, str], dict[str, Any]] = {}
    resolved_detail_values: dict[tuple[str, str, int, str], Any] = {}
    seen_prior_summary: bool = False
    prior_reconciliation_omitted: dict[str, int] = {"facts": 0, "evidence": 0, "requests": 0}
    post_summary_fresh_tokens: set[str] = set()
    recon_entry_cap = max_reconciliation_entries if max_reconciliation_entries is not None else max(8, max_inline_items)

    expected_assessment = (
        (required_pins or {}).get("assessmentId")
        or (required_pins or {}).get("assessment_id")
    )
    expected_tenant = (
        (required_pins or {}).get("tenantId")
        or (required_pins or {}).get("tenant_id")
        or (required_pins or {}).get("workspaceId")
        or (required_pins or {}).get("ownerId")
    )
    if required_pins:
        for key, val in required_pins.items():
            if isinstance(val, str) and val.strip():
                pinned_bucket.add(f"{key}={val.strip()}")

    def _remove_unresolved_request(request_id: str, rule_id: str | None = None) -> None:
        """Business purpose: Remove resolved OPEN and UNKNOWN markers for an authorized request without disturbing unrelated rules.

        Business rules:
        - Removes bare and rule-suffixed `OPEN:` / `OPEN_REQUEST:` / `UNKNOWN_HITL:` entries matching `request_id` and `rule_id`.

        Execution flow:
        1. Filter `unresolved_bucket` against exact bare request markers and rule-scoped prefixes.

        Failure cases:
        - Absent markers perform a safe no-op.

        Side effects:
        - Prunes resolved request entries from `unresolved_bucket`.
        """
        if not request_id:
            return
        bare = {f"OPEN:{request_id}", f"UNKNOWN_HITL:{request_id}", f"OPEN_REQUEST:{request_id}"}

        def _matches_unresolved(item: str) -> bool:
            """Business purpose: Match unresolved OPEN or UNKNOWN_HITL entries scoped to a resolved human request.

            Business rules:
            - Matches bare request tokens and rule-scoped tokens when `rule_id` is supplied.

            Execution flow:
            1. Check exact bare or rule-scoped request token membership before prefix fallback.

            Failure cases:
            - Returns `False` for unrelated requests cleanly.

            Side effects:
            - Pure string predicate.
            """
            if item in bare:
                return True
            if rule_id:
                return item in {
                    f"OPEN:{request_id}:{rule_id}",
                    f"UNKNOWN_HITL:{request_id}:{rule_id}",
                    f"OPEN_REQUEST:{request_id}:{rule_id}",
                }
            return (
                item.startswith(f"OPEN:{request_id}:")
                or item.startswith(f"UNKNOWN_HITL:{request_id}:")
                or item.startswith(f"OPEN_REQUEST:{request_id}:")
            )

        unresolved_bucket.remove_where(_matches_unresolved)

    def _matching_unresolved_request_states(
        request_id: str | None,
        rule_id: str | None,
        fact_id: str,
    ) -> list[tuple[str, dict[str, Any]]]:
        """Business purpose: Find canonical human-request reconciliation states matching a request, rule, or fact ID.

        Business rules:
        - Matches exact `(request_id, rule_id)` scopes, wildcard empty-rule scopes, or any tracked request linking to `fact_id`.

        Execution flow:
        1. Scan `request_revisions` for matching scope keys or `factId` bindings.

        Failure cases:
        - Absent matches return an empty list cleanly.

        Side effects:
        - Pure in-memory lookup.
        """
        matched: list[tuple[str, dict[str, Any]]] = []
        req_clean = (request_id or "").strip()
        rule_clean = (rule_id or "").strip()
        fact_clean = (fact_id or "").strip()
        for skey, sinfo in request_revisions.items():
            s_req, _, s_rule = skey.partition("::")
            req_match = bool(req_clean and s_req == req_clean and (not rule_clean or not s_rule or s_rule == rule_clean))
            fact_match = bool(fact_clean and str(sinfo.get("factId") or "") == fact_clean)
            if req_match or fact_match:
                matched.append((skey, sinfo))
        return matched

    def _demote_hitl_request_binding(
        request_id: str,
        rule_id: str = "",
        reason: str = "REOPENED_OR_UNKNOWN",
        *,
        fact_id_hint: str | None = None,
        req_rev: int | None = None,
    ) -> None:
        """Business purpose: Demote active confirmed HITL bindings and mark linked facts DEMOTED when a request reopens or returns UNKNOWN.

        Business rules:
        - Removes active `CONFIRMED_HITL_FACTS` and `structured_hitl` bindings scoped to `request_id` (and `rule_id` when specified).
        - Persists `DEMOTED` state in `fact_state_by_id` for linked fact IDs so stale fact-page/detail/direct replays cannot resurrect them even without `requestId`.
        - Records demotion in contradictions when a previously confirmed binding was revoked.

        Execution flow:
        1. Collect linked `factId` values from `structured_hitl`, `request_revisions`, and `fact_id_hint`.
        2. Prune matching rows from `hitl_bucket` and `structured_hitl` and mark `fact_state_by_id[fid]` as `DEMOTED`.
        3. Record contradiction notice whenever an active confirmed binding existed.

        Failure cases:
        - Non-existent prior bindings mark demotion state safely without spurious contradiction noise.

        Side effects:
        - Mutates `hitl_bucket`, `structured_hitl`, `fact_state_by_id`, and `contradictions_bucket`.
        """
        if not request_id:
            return
        prior_count = len(hitl_bucket.inline) + len(hitl_bucket.overflow_keys)
        demoted_fact_ids: set[str] = set()
        if isinstance(fact_id_hint, str) and fact_id_hint.strip():
            demoted_fact_ids.add(fact_id_hint.strip())

        def _matches_confirmed(item: str) -> bool:
            """Business purpose: Identify confirmed HITL ledger rows belonging to a reopened or UNKNOWN request scope.

            Business rules:
            - Scopes removal by `request_id` and narrows to `rule_id` when both rows and query carry rule metadata.

            Execution flow:
            1. Check `::req=<request_id>::` and optional `::rule=<rule_id>::` markers on `item`.

            Failure cases:
            - Unrelated requests return `False` without pruning.

            Side effects:
            - Pure string predicate.
            """
            if f"::req={request_id}::" not in item:
                return False
            if rule_id and "::rule=" in item:
                return f"::rule={rule_id}::" in item
            return True

        hitl_bucket.remove_where(_matches_confirmed)
        removed_keys = [
            k
            for k, v in structured_hitl.items()
            if v.get("requestId") == request_id and (not rule_id or v.get("assessmentRuleId") in {None, "", rule_id})
        ]
        for k in removed_keys:
            demoted_fact_ids.add(k)
            structured_hitl.pop(k, None)
        for skey, sinfo in request_revisions.items():
            s_req, _, s_rule = skey.partition("::")
            if s_req == request_id and (not rule_id or not s_rule or s_rule == rule_id):
                sfid = str(sinfo.get("factId") or "").strip()
                if sfid:
                    demoted_fact_ids.add(sfid)
        for dfid in demoted_fact_ids:
            prev_f = dict(fact_state_by_id.get(dfid) or {})
            fact_state_by_id[dfid] = {
                **prev_f,
                "state": "DEMOTED",
                "demotedByRequestId": request_id,
                "demotedReqRevision": req_rev if req_rev is not None else prev_f.get("demotedReqRevision"),
                "ruleId": rule_id or prev_f.get("ruleId") or "",
            }
            hitl_bucket.remove_where(lambda item, _fid=dfid: item.startswith(f"{_fid}::") or f"factId={_fid}" in item)
            if dfid in resolved_requests_by_fact:
                for rk in list(resolved_requests_by_fact[dfid].keys()):
                    rk_req, _, rk_rule = rk.partition("::")
                    if rk_req == request_id and (not rule_id or not rk_rule or rk_rule == rule_id):
                        resolved_requests_by_fact[dfid].pop(rk, None)
        if len(hitl_bucket.inline) + len(hitl_bucket.overflow_keys) < prior_count or removed_keys:
            contradictions_bucket.add(f"HITL_{reason}:{request_id}" + (f":{rule_id}" if rule_id else ""))

    def _record_authoritative_citation(
        *,
        doc_id: str,
        locator: str,
        sha_val: str,
        eff_val: str,
        version_id: str = "",
        as_of: str = "",
        origin: str = "SOURCE",
    ) -> None:
        """Business purpose: Record a canonical bound legal citation tuple without losing version or hash identity.

        Business rules:
        - Preserves full 64-hex source SHA-256 and legal effect status bound atomically with documentId and locator.
        - Flags non-effective sources separately in stale and contradiction buckets.

        Execution flow:
        1. Normalize hash, effect status, version, and as-of fields into a bound citation string.
        2. Store both the ledger string and structured citation binding.

        Failure cases:
        - Missing hashes or effect labels are explicitly recorded as unpinned or unverified rather than omitted.

        Side effects:
        - Appends normalized citation bindings to local ledger buckets.
        """
        full_sha = sha_val.strip() if sha_val else "UNPINNED_HASH"
        eff = eff_val.strip() or "UNVERIFIED_EFFECT"
        binding_key = f"{doc_id.strip()}::{locator.strip()}::sha256={full_sha}::effect={eff}"
        if version_id:
            binding_key += f"::version={version_id.strip()}"
        if as_of:
            binding_key += f"::asOf={as_of.strip()}"
        citations_bucket.add(binding_key, recovery_key=f"{doc_id.strip()}::{locator.strip()}")
        structured_citations[f"{doc_id.strip()}::{locator.strip()}::{full_sha}"] = {
            "documentId": doc_id.strip(),
            "locator": locator.strip(),
            "contentSha256": full_sha,
            "legalEffectStatus": eff,
            "versionId": version_id.strip() or None,
            "asOfDate": as_of.strip() or None,
            "origin": origin,
            "bindingToken": binding_key,
        }
        if eff in _NON_EFFECTIVE_LEGAL_STATUSES:
            stale_bucket.add(f"NON_EFFECTIVE_SOURCE:{doc_id.strip()}::{locator.strip()}::effect={eff}")
            contradictions_bucket.add(f"non_effective_source:{doc_id.strip()}:{locator.strip()}:{eff}")

    def _record_authoritative_exception(exc_text: str, recovery_hint: str) -> None:
        """Business purpose: Retain authoritative legal exceptions cleanly without dropping late qualifiers.

        Business rules:
        - Formats long exceptions with leading/trailing text, full SHA-256, and an incomplete re-read notice when clipped.

        Execution flow:
        1. Format the exception string and record its recovery coordinate cleanly.
        2. Add to the legal exceptions bucket.

        Failure cases:
        - Empty or whitespace-only exceptions are skipped cleanly.

        Side effects:
        - Appends formatted exception entry to local exception bucket.
        """
        bounded, digest, is_incomplete = _format_bounded_text(exc_text, recovery_hint)
        if not bounded:
            return
        entry = f"{bounded} [sha256={digest}]" if not is_incomplete else bounded
        exceptions_bucket.add(entry, recovery_key=f"exc@{recovery_hint}:sha256={digest}")

    def _mark_evidence_invalidated(ev_id: str, state: str, rev: Any = None) -> None:
        """Business purpose: Demote invalidated or stale repository evidence out of active verified evidence authority.

        Business rules:
        - Immediately removes `ev_id` from `evidence_bucket` so an invalidated evidence item never coexists with active verified bindings.
        - Persists invalidation state so replayed older tool outputs or post-compaction cycles never resurrect stale evidence.

        Execution flow:
        1. Add `ev_id` to `invalidated_evidence_ids` and record invalidation revision state.
        2. Purge any existing entry for `ev_id` from `evidence_bucket`.
        3. Record stale and contradiction invalidation entries cleanly.

        Failure cases:
        - Invalidations without prior active entries still record stale authority cleanly.

        Side effects:
        - Mutates `invalidated_evidence_ids`, `evidence_state_by_id`, `evidence_bucket`, `stale_bucket`, and `contradictions_bucket`.
        """
        cleaned_id = ev_id.strip()
        if not cleaned_id:
            return
        invalidated_evidence_ids.add(cleaned_id)
        rev_int = rev if isinstance(rev, int) and not isinstance(rev, bool) else None
        evidence_state_by_id[cleaned_id] = {"state": state, "revision": rev_int}
        evidence_bucket.remove_where(
            lambda item: item == cleaned_id
            or item.startswith(f"{cleaned_id}@")
            or item.startswith(f"{cleaned_id}[")
            or item.startswith(f"{cleaned_id}::")
        )
        stale_bucket.add(f"STALE_EVIDENCE:{cleaned_id}:{state}")
        contradictions_bucket.add(f"REVISION_{state}:EVIDENCE:{cleaned_id}")

    def _mark_fact_invalidated(fact_id: str, state: str, rule_id: str = "", rev: Any = None) -> None:
        """Business purpose: Demote an invalidated or superseded fact out of active HITL and case fact authority.

        Business rules:
        - Removes invalidated fact IDs from active HITL and case-fact buckets while retaining stale/contradiction records.

        Execution flow:
        1. Mark factId as invalidated and prune it from active HITL and case-fact buckets.
        2. Record distinct stale and revision-invalidation markers.

        Failure cases:
        - Invalidations for facts absent from earlier messages still record the stale marker idempotently.

        Side effects:
        - Mutates local classification buckets and invalidation tracking sets.
        """
        cleaned_id = fact_id.strip()
        if not cleaned_id:
            return
        invalidated_fact_ids.add(cleaned_id)
        rev_int = rev if isinstance(rev, int) and not isinstance(rev, bool) else None
        fact_state_by_id[cleaned_id] = {"state": state, "revision": rev_int, "ruleId": rule_id}
        hitl_bucket.remove_where(lambda item: item.startswith(f"{cleaned_id}::") or f"factId={cleaned_id}" in item)
        case_facts_bucket.remove_where(lambda item: item.startswith(f"{cleaned_id}[") or item.startswith(f"{cleaned_id}::"))
        structured_hitl.pop(cleaned_id, None)
        stale_bucket.add(f"STALE_FACT:{cleaned_id}:{state}" + (f":{rule_id}" if rule_id else ""))
        contradictions_bucket.add(f"REVISION_{state}:{cleaned_id}" + (f":{rule_id}" if rule_id else ""))

    def _record_authoritative_hitl_fact(
        *,
        fact_id: str,
        request_id: str | None,
        answer_text: str,
        rule_id: str | None = None,
        case_rev: Any = None,
        allow_resolve_request: bool = False,
        source_req_rev: int | None = None,
        from_fresh_snapshot: bool = False,
        criterion_ids: Sequence[str] = (),
    ) -> None:
        """Business purpose: Record an accepted, non-invalidated HITL fact only after request, revision, overflow-replay, and conflict guards succeed.

        Business rules:
        - Refuses to promote invalidated facts, demoted facts, or facts linked to an OPEN/UNKNOWN/SUPERSEDED/CANCELLED request unless coming from a newer valid canonical request resolution.
        - Rejects replayed pre-overflow facts and RESOLVED human-request replays when reconciliation overflow occurred until both request and fact are re-verified from a fresh post-summary canonical snapshot.
        - Requires explicit integer `caseRevision` and verified request linkage (`request_id`) before promoting `CONFIRMED_HITL_FACTS_DO_NOT_REASK` or clearing unresolved markers.
        - Rejects same-revision conflicting values into contradictions and unresolved re-read obligations instead of last-message-wins.

        Execution flow:
        1. Abort if `fact_id` is invalidated or subject to an unresolved post-overflow replay hold.
        2. Verify matching `request_revisions` and `fact_state_by_id` do not hold a blocking or demoted state against this ingestion path.
        3. Require explicit integer `caseRevision` and verified `request_id` (routing standalone facts without request association cleanly to `acceptedCaseFacts` instead of inventing `req=resolved`).
        4. Record active HITL binding and clear matching unresolved request markers last.

        Failure cases:
        - Stale, demoted, conflicting, missing-revision, standalone, or unverified post-overflow inputs leave request-bound confirmation inactive and retain recovery obligations cleanly.

        Side effects:
        - Updates local HITL, case-fact, unresolved, contradiction, fact state, and structured-binding containers.
        """
        fid = fact_id.strip()
        if not fid or fid in invalidated_fact_ids:
            return
        req_clean = (request_id or "").strip()
        rule_clean = (rule_id or "").strip()
        recovery_hint = _collection_recovery_hint("humanRequests" if allow_resolve_request else "facts")
        overflow_active = seen_prior_summary and (
            prior_reconciliation_omitted["facts"] > 0 or prior_reconciliation_omitted["requests"] > 0
        )
        matching_reqs = _matching_unresolved_request_states(req_clean or None, rule_clean or None, fid)
        req_known = bool(
            req_clean
            and (
                f"{req_clean}::{rule_clean}" in request_revisions
                or any(skey.startswith(f"{req_clean}::") for skey in request_revisions)
            )
        )
        fact_known = fid in fact_state_by_id
        if overflow_active and not from_fresh_snapshot and (not fact_known or (allow_resolve_request and not req_known)):
            src_kind = "humanRequests" if allow_resolve_request else "facts"
            tid = f"{req_clean}:{fid}" if (allow_resolve_request and req_clean) else fid
            unresolved_bucket.add_priority(f"UNVERIFIED_POST_OVERFLOW_REPLAY:{src_kind}:{tid}:{_collection_recovery_hint(src_kind)}")
            return

        for _, req_info in matching_reqs:
            req_st = str(req_info.get("status") or "")
            if req_st in _NON_RESOLVED_TERMINAL_REQUEST_STATUSES:
                return
            if req_st in {"OPEN", "UNKNOWN", "AMBIGUOUS_ORDER"}:
                if not allow_resolve_request:
                    return

        rev_int = case_rev if isinstance(case_rev, int) and not isinstance(case_rev, bool) else None
        if rev_int is None:
            unresolved_bucket.add_priority(
                f"MISSING_FACT_REVISION:{'humanRequests' if req_clean else 'facts'}:fact={fid}"
                + (f":req={req_clean}" if req_clean else "")
                + f":{_collection_recovery_hint('facts')}"
            )
            return

        prev_info = fact_state_by_id.get(fid)
        if prev_info is not None:
            prev_state = str(prev_info.get("state") or "").upper()
            prev_rev = prev_info.get("revision")
            if prev_state == "DEMOTED":
                demoted_req_rev = prev_info.get("demotedReqRevision")
                allowed_by_req_reresolve = (
                    allow_resolve_request
                    and (
                        demoted_req_rev is None
                        or (source_req_rev is not None and source_req_rev >= int(demoted_req_rev))
                    )
                )
                allowed_by_newer_fact_rev = (
                    not any(str(ri.get("status") or "") in _BLOCKING_HUMAN_REQUEST_STATES for _, ri in matching_reqs)
                    and prev_rev is not None
                    and rev_int > prev_rev
                )
                if not (allowed_by_req_reresolve or allowed_by_newer_fact_rev):
                    return
            # Why: Same-revision conflicts must stay quarantined across historical replays until
            # either a fresh canonical reread (from_fresh_snapshot) or a newer canonical revision arrives.
            if prev_state == "CONFLICT":
                allowed_conflict_recovery = (
                    (prev_rev is not None and rev_int > prev_rev)
                    or (from_fresh_snapshot and (prev_rev is None or rev_int >= prev_rev))
                )
                if not allowed_conflict_recovery:
                    return
            if prev_rev is not None and rev_int < prev_rev:
                return

        bounded_ans, ans_sha, is_incomplete = _format_bounded_text(answer_text, recovery_hint)
        if prev_info is not None:
            prev_state = str(prev_info.get("state") or "").upper()
            prev_rev = prev_info.get("revision")
            prev_sha = prev_info.get("answerSha256")
            prev_demoted_rev = prev_info.get("demotedReqRevision")
            strictly_newer_req = (
                allow_resolve_request
                and source_req_rev is not None
                and prev_demoted_rev is not None
                and source_req_rev > int(prev_demoted_rev)
            )
            if prev_sha and prev_sha != ans_sha:
                if (prev_rev is not None and rev_int > prev_rev) or strictly_newer_req or (prev_state == "CONFLICT" and from_fresh_snapshot):
                    hitl_bucket.remove_where(lambda item: item.startswith(f"{fid}::"))
                    case_facts_bucket.remove_where(lambda item: item.startswith(f"{fid}[") or item.startswith(f"{fid}::"))
                else:
                    hitl_bucket.remove_where(lambda item: item.startswith(f"{fid}::"))
                    case_facts_bucket.remove_where(lambda item: item.startswith(f"{fid}[") or item.startswith(f"{fid}::"))
                    structured_hitl.pop(fid, None)
                    projected_facts_by_id.pop(fid, None)
                    fact_state_by_id[fid] = {
                        "state": "CONFLICT",
                        "revision": rev_int,
                        "answerSha256": prev_sha,
                        "ruleId": rule_clean or str(prev_info.get("ruleId") or ""),
                    }
                    contradictions_bucket.add(f"CONFLICTING_FACT_REVISION:{fid}:rev={rev_int}")
                    unresolved_bucket.add(f"CONFLICT_RE_READ_FACT:{fid}:{recovery_hint}")
                    return

        fact_state_by_id[fid] = {
            "state": "ACTIVE",
            "revision": rev_int,
            "answerSha256": ans_sha,
            "ruleId": rule_clean,
            **({"demotedByRequestId": req_clean} if req_clean else {}),
        }
        unresolved_bucket.remove_where(lambda item: item.startswith(f"CONFLICT_RE_READ_FACT:{fid}:"))

        if not req_clean:
            case_facts_bucket.add(
                f"{fid}[HUMAN_CONFIRMED]::rev={rev_int}::sha256={ans_sha}: {bounded_ans}",
                recovery_key=fid,
            )
            if from_fresh_snapshot:
                unresolved_bucket.remove_where(lambda item: item.startswith(f"UNVERIFIED_POST_OVERFLOW_REPLAY:facts:{fid}:"))
            return

        crit_list = [str(c).strip() for c in criterion_ids if isinstance(c, str) and str(c).strip()]
        req_rev_part = f"::reqRev={source_req_rev}" if source_req_rev is not None else ""
        rule_part = f"::rule={rule_clean}" if rule_clean else ""
        crit_part = f"::criteria={','.join(crit_list)}" if crit_list else ""
        binding_tok = f"{fid}::req={req_clean}{req_rev_part}::rev={rev_int}{rule_part}{crit_part}::sha256={ans_sha}"
        entry = f"{binding_tok}: {bounded_ans}" if bounded_ans else binding_tok
        hitl_bucket.add(entry, recovery_key=f"{fid}::req={req_clean}::sha256={ans_sha}")
        structured_hitl[fid] = {
            "factId": fid,
            "requestId": req_clean,
            "requestRevision": source_req_rev,
            "assessmentRuleId": rule_clean,
            "criterionIds": crit_list,
            "caseRevision": rev_int,
            "answerSha256": ans_sha,
            "isComplete": not is_incomplete,
            "bindingToken": binding_tok,
        }
        unresolved_bucket.remove_where(
            lambda item: item.startswith(f"MISSING_FACT_REVISION:") and f"fact={fid}" in item
        )
        unresolved_bucket.remove_where(
            lambda item: item.startswith(f"UNVERIFIED_REQUEST_BINDING:") and f"fact={fid}" in item
        )
        # Why: Compact resume records PENDING_FACT_VERIFICATION scoped to fact=<fid>:req=<req_clean>.
        # How: Clear only the exact matching pending marker once canonical join succeeds, preserving unrelated obligations.
        unresolved_bucket.remove_where(
            lambda item: item.startswith("PENDING_FACT_VERIFICATION:")
            and f"fact={fid}:" in item
            and f"req={req_clean}:" in item
        )
        if from_fresh_snapshot:
            unresolved_bucket.remove_where(
                lambda item: item.startswith(f"UNVERIFIED_POST_OVERFLOW_REPLAY:facts:{fid}:")
                or item.startswith(f"UNVERIFIED_POST_OVERFLOW_REPLAY:humanRequests:{req_clean}:")
            )
        if allow_resolve_request or not any(str(ri.get("status") or "") in _BLOCKING_HUMAN_REQUEST_STATES for _, ri in matching_reqs):
            _remove_unresolved_request(req_clean, rule_clean or None)

    def _try_complete_request_fact_join(fact_id: str) -> bool:
        """Business purpose: Promote confirmed HITL authority only when canonical human-request resolution joins cleanly with complete projected fact metadata.

        Business rules:
        - Production `facts` omit `requestId` and `assessmentRuleId`, while `humanRequests` may omit `fact.caseRevision`.
        - Joins `fact.factId == humanRequest.resolvedFactId` and enforces explicit integer `caseRevision`, non-negative `requestRevision`, `RESOLVED` status, active rule/criterion binding, and post-overflow freshness on BOTH sides.

        Execution flow:
        1. Verify a complete active projected fact entry exists for `fact_id`.
        2. Inspect resolved human-request candidates pointing to `fact_id`, validate current request state and post-overflow freshness, and call `_record_authoritative_hitl_fact`.

        Failure cases:
        - Missing request, blocked/unresolved request status, missing revisions, or unverified post-overflow replay returns `False` without promoting confirmation or clearing unresolved markers.

        Side effects:
        - Delegates validated HITL promotion to `_record_authoritative_hitl_fact`.
        """
        fid = fact_id.strip()
        fact_info = projected_facts_by_id.get(fid)
        req_map = resolved_requests_by_fact.get(fid)
        if not fact_info or not req_map:
            return False
        crev = fact_info.get("caseRevision")
        if isinstance(crev, bool) or not isinstance(crev, int):
            return False
        stmt = str(fact_info.get("statement") or "").strip()
        if not stmt or str(fact_info.get("state") or "").upper() != "ACTIVE" or fid in invalidated_fact_ids:
            return False
        overflow_active = seen_prior_summary and (
            prior_reconciliation_omitted["facts"] > 0 or prior_reconciliation_omitted["requests"] > 0
        )
        joined_any = False
        for scope_key, req_info in list(req_map.items()):
            req_st_row = request_revisions.get(scope_key)
            r_id = str(req_info.get("requestId") or "").strip()
            r_rule = str(req_info.get("ruleId") or "").strip()
            r_rev = req_info.get("reqRevision")
            # Why: Cached resolved_requests_by_fact entries can become stale if the same request moves
            # from fact A to fact B at a newer requestRevision without an intermediate OPEN.
            # How: Require request_revisions[scope_key] to match RESOLVED status, exact revision, and resolvedFactId;
            # evict any superseded cached mapping immediately.
            if (
                req_st_row is None
                or str(req_st_row.get("status") or "") != "RESOLVED"
                or not r_id
                or str(req_info.get("resolvedFactId") or "").strip() != fid
                or isinstance(r_rev, bool)
                or not isinstance(r_rev, int)
                or r_rev < 0
                or req_st_row.get("revision") != r_rev
                or str(req_st_row.get("factId") or "").strip() != fid
            ):
                req_map.pop(scope_key, None)
                continue
            if not r_rule:
                # Invariant: Rule-level requests may have empty criterionIds, but assessmentRuleId is mandatory.
                unresolved_bucket.add_priority(
                    f"UNVERIFIED_REQUEST_BINDING:humanRequests:fact={fid}:req={r_id}:{_collection_recovery_hint('humanRequests')}"
                )
                continue
            both_fresh = bool(fact_info.get("fromFreshSnapshot")) and bool(req_info.get("fromFreshSnapshot"))
            retained_both = bool(req_info.get("retainedBaseline")) and bool(fact_info.get("retainedBaseline"))
            if overflow_active and not (both_fresh or retained_both):
                unresolved_bucket.add(
                    f"UNVERIFIED_POST_OVERFLOW_REPLAY:humanRequests:{r_id}:{fid}:{_collection_recovery_hint('humanRequests')}"
                )
                continue
            _record_authoritative_hitl_fact(
                fact_id=fid,
                request_id=r_id,
                answer_text=stmt or str(req_info.get("answerText") or ""),
                rule_id=r_rule or None,
                case_rev=crev,
                allow_resolve_request=True,
                source_req_rev=r_rev,
                from_fresh_snapshot=both_fresh or bool(req_info.get("fromFreshSnapshot") and fact_info.get("retainedBaseline")),
                criterion_ids=tuple(req_info.get("criterionIds") or ()),
            )
            joined_any = fid in structured_hitl
        if not req_map:
            resolved_requests_by_fact.pop(fid, None)
        return joined_any

    def _process_fact_record(fact: Mapping[str, Any], *, from_fresh_snapshot: bool = False) -> None:
        """Business purpose: Reconcile one authoritative fact mapping into invalidated, standalone fact, or joined HITL authority.

        Business rules:
        - Enforces assessment isolation, invalidation/demotion non-resurrection, overflow-replay quarantine, revision consistency, and detail-required incompleteness tracking.
        - Never substitutes unrelated current case revision values or invents request associations (`req=resolved`) for projected `facts` rows lacking `requestId`/`assessmentRuleId`.

        Execution flow:
        1. Validate assessment scope and extract fact ID and lifecycle status.
        2. Demote invalidated facts, hold incomplete `detailRequired` rows, or store verified standalone projected facts in `projected_facts_by_id` and `case_facts_bucket`.
        3. Invoke `_try_complete_request_fact_join` when a projected HUMAN fact lacks direct request scoping, or delegate direct explicit request-scoped fact mutations cleanly.

        Failure cases:
        - Foreign assessment IDs are quarantined into `foreign_contamination`; incomplete page rows or missing metadata keep explicit recovery obligations.

        Side effects:
        - Mutates classification buckets, `projected_facts_by_id`, and `fact_state_by_id`.
        """
        if expected_assessment and isinstance(fact.get("assessmentId"), str) and fact["assessmentId"] != expected_assessment:
            _add_unique(foreign_contamination, f"foreign_assessmentId={fact['assessmentId']}")
            return
        fid = str(fact.get("factId") or "").strip()
        if not fid:
            return
        fstate = str(fact.get("state") or fact.get("status") or "ACTIVE").upper()
        rule_val = str(fact.get("assessmentRuleId") or "")
        if fstate in _INVALIDATED_STATES:
            _mark_fact_invalidated(fid, fstate, rule_val, rev=fact.get("caseRevision"))
            return
        if fid in invalidated_fact_ids:
            return
        if fact.get("detailRequired") is True and "statement" not in fact and "answer" not in fact:
            d_idx = fact.get("detailIndex")
            unresolved_bucket.add(f"INCOMPLETE_DETAIL_READ:facts:id={fid}:index={d_idx}")
            return
        authority = str(fact.get("authority") or "").upper()
        ans_text = str(fact.get("answer") or fact.get("statement") or "").strip()
        req_id = str(fact.get("requestId") or "").strip()
        recovery_hint = _collection_recovery_hint("facts")
        overflow_active = seen_prior_summary and (
            prior_reconciliation_omitted["facts"] > 0 or prior_reconciliation_omitted["requests"] > 0
        )
        if "HUMAN" in authority or fact.get("kind") == "HUMAN_CONFIRMATION":
            if req_id and rule_val:
                # Why: Direct scoped fact payloads must not promote without an exact verified requestRevision
                # and matching current request->fact association.
                # How: Validate requestRevision on the fact or from a matching RESOLVED request_revisions row;
                # if absent or mismatched, fall through to standalone projection / unresolved recovery.
                raw_fact_req_rev = fact.get("requestRevision")
                fact_req_rev = (
                    raw_fact_req_rev
                    if isinstance(raw_fact_req_rev, int) and not isinstance(raw_fact_req_rev, bool) and raw_fact_req_rev >= 0
                    else None
                )
                fact_scope_key = f"{req_id}::{rule_val}"
                req_st_row = request_revisions.get(fact_scope_key)
                req_is_blocking = req_st_row is not None and str(req_st_row.get("status") or "") != "RESOLVED"
                req_fact_mismatch = (
                    req_st_row is not None
                    and str(req_st_row.get("status") or "") == "RESOLVED"
                    and (
                        (str(req_st_row.get("factId") or "").strip() not in {"", fid})
                        or (fact_req_rev is not None and req_st_row.get("revision") != fact_req_rev)
                    )
                )
                effective_req_rev = (
                    fact_req_rev
                    if fact_req_rev is not None
                    else (
                        req_st_row.get("revision")
                        if req_st_row is not None
                        and str(req_st_row.get("status") or "") == "RESOLVED"
                        and str(req_st_row.get("factId") or "").strip() == fid
                        and isinstance(req_st_row.get("revision"), int)
                        and not isinstance(req_st_row.get("revision"), bool)
                        else None
                    )
                )
                if req_is_blocking:
                    _record_authoritative_hitl_fact(
                        fact_id=fid,
                        request_id=req_id,
                        answer_text=ans_text,
                        rule_id=rule_val,
                        case_rev=fact.get("caseRevision"),
                        allow_resolve_request=False,
                        from_fresh_snapshot=from_fresh_snapshot,
                    )
                    return
                if not req_fact_mismatch and effective_req_rev is not None:
                    raw_fact_criteria = fact.get("criterionIds")
                    fact_criteria: tuple[str, ...] = (
                        tuple(str(c).strip() for c in raw_fact_criteria if isinstance(c, str) and str(c).strip())
                        if isinstance(raw_fact_criteria, Sequence) and not isinstance(raw_fact_criteria, (str, bytes))
                        else ()
                    )
                    if not fact_criteria:
                        joined_req_info = resolved_requests_by_fact.get(fid, {}).get(fact_scope_key)
                        if isinstance(joined_req_info, Mapping):
                            fact_criteria = tuple(joined_req_info.get("criterionIds") or ())
                    _record_authoritative_hitl_fact(
                        fact_id=fid,
                        request_id=req_id,
                        answer_text=ans_text,
                        rule_id=rule_val,
                        case_rev=fact.get("caseRevision"),
                        allow_resolve_request=False,
                        source_req_rev=effective_req_rev,
                        from_fresh_snapshot=from_fresh_snapshot,
                        criterion_ids=fact_criteria,
                    )
                    return
                if req_fact_mismatch:
                    return
            # Canonical projected facts omit requestId/assessmentRuleId: hold in standalone facts and join via resolvedFactId.
            if overflow_active and not from_fresh_snapshot and fid not in fact_state_by_id:
                unresolved_bucket.add_priority(f"UNVERIFIED_POST_OVERFLOW_REPLAY:facts:{fid}:{recovery_hint}")
                return
            crev = fact.get("caseRevision")
            rev_int = crev if isinstance(crev, int) and not isinstance(crev, bool) else None
            if rev_int is None or not ans_text:
                unresolved_bucket.add(f"MISSING_FACT_REVISION:facts:fact={fid}:{recovery_hint}")
                return
            stmt, fsha, _ = _format_bounded_text(ans_text, recovery_hint)
            prev_info = fact_state_by_id.get(fid)
            if prev_info is not None:
                prev_state = str(prev_info.get("state") or "").upper()
                prev_rev = prev_info.get("revision")
                prev_sha = prev_info.get("answerSha256")
                if prev_state == "DEMOTED" and not (prev_rev is not None and rev_int > prev_rev):
                    return
                # Why: A same-revision conflict hold must remain sticky against historical replays
                # (including replays of the original A answer) until a fresh canonical reread or newer revision.
                if prev_state == "CONFLICT":
                    allowed_conflict_recovery = (
                        (prev_rev is not None and rev_int > prev_rev)
                        or (from_fresh_snapshot and (prev_rev is None or rev_int >= prev_rev))
                    )
                    if not allowed_conflict_recovery:
                        return
                if prev_rev is not None and rev_int < prev_rev:
                    return
                # Why: Projected HUMAN fact ingestion must enforce the same-revision conflict guard
                # BEFORE overwriting fact_state_by_id.answerSha256, otherwise _try_complete_request_fact_join
                # sees the new hash and cannot detect the conflict.
                # How: Compare prev_sha against fsha first; on same-revision mismatch, purge conflicting
                # active entries/bindings, mark fact_state_by_id as CONFLICT, and retain re-read obligations.
                if prev_sha and prev_sha != fsha:
                    if (prev_rev is not None and rev_int > prev_rev) or (prev_state == "CONFLICT" and from_fresh_snapshot):
                        hitl_bucket.remove_where(lambda item: item.startswith(f"{fid}::"))
                        case_facts_bucket.remove_where(lambda item: item.startswith(f"{fid}[") or item.startswith(f"{fid}::"))
                        structured_hitl.pop(fid, None)
                    else:
                        hitl_bucket.remove_where(lambda item: item.startswith(f"{fid}::"))
                        case_facts_bucket.remove_where(lambda item: item.startswith(f"{fid}[") or item.startswith(f"{fid}::"))
                        structured_hitl.pop(fid, None)
                        projected_facts_by_id.pop(fid, None)
                        fact_state_by_id[fid] = {
                            "state": "CONFLICT",
                            "revision": rev_int,
                            "answerSha256": prev_sha,
                            "ruleId": str(prev_info.get("ruleId") or ""),
                        }
                        contradictions_bucket.add(f"CONFLICTING_FACT_REVISION:{fid}:rev={rev_int}")
                        unresolved_bucket.add(f"CONFLICT_RE_READ_FACT:{fid}:{recovery_hint}")
                        return
            retained_base = fid in fact_state_by_id
            projected_facts_by_id[fid] = {
                "factId": fid,
                "caseRevision": rev_int,
                "kind": str(fact.get("kind") or "HUMAN_CONFIRMATION"),
                "state": fstate,
                "authority": authority,
                "statement": ans_text,
                "evidenceIds": list(fact["evidenceIds"]) if isinstance(fact.get("evidenceIds"), list) else [],
                "fromFreshSnapshot": from_fresh_snapshot,
                "retainedBaseline": retained_base,
            }
            case_facts_bucket.add(
                f"{fid}[{authority or fact.get('kind') or 'HUMAN_CONFIRMED'}]::rev={rev_int}::sha256={fsha}: {stmt}",
                recovery_key=fid,
            )
            fact_state_by_id[fid] = {
                "state": "ACTIVE",
                "revision": rev_int,
                "answerSha256": fsha,
                "ruleId": "",
            }
            unresolved_bucket.remove_where(lambda item: item.startswith(f"CONFLICT_RE_READ_FACT:{fid}:"))
            if from_fresh_snapshot:
                unresolved_bucket.remove_where(lambda item: item.startswith(f"UNVERIFIED_POST_OVERFLOW_REPLAY:facts:{fid}:"))
            if not _try_complete_request_fact_join(fid) and overflow_active:
                unresolved_bucket.add_priority(f"UNVERIFIED_REQUEST_BINDING:humanRequests:fact={fid}:{_collection_recovery_hint('humanRequests')}")
            return
        if (
            seen_prior_summary
            and prior_reconciliation_omitted["facts"] > 0
            and not from_fresh_snapshot
            and fid not in fact_state_by_id
        ):
            unresolved_bucket.add_priority(f"UNVERIFIED_POST_OVERFLOW_REPLAY:facts:{fid}:{recovery_hint}")
            return
        if any(str(ri.get("status") or "") in _BLOCKING_HUMAN_REQUEST_STATES for _, ri in _matching_unresolved_request_states(str(req_id) if req_id else None, rule_val, fid)):
            return
        stmt, fsha, _ = _format_bounded_text(ans_text, recovery_hint)
        rev_int = fact.get("caseRevision") if isinstance(fact.get("caseRevision"), int) and not isinstance(fact.get("caseRevision"), bool) else None
        prev_info = fact_state_by_id.get(fid)
        if prev_info is not None:
            if str(prev_info.get("state") or "").upper() == "DEMOTED":
                if not (rev_int is not None and prev_info.get("revision") is not None and rev_int > prev_info["revision"]):
                    return
            prev_rev = prev_info.get("revision")
            prev_sha = prev_info.get("answerSha256")
            if rev_int is not None and prev_rev is not None and rev_int < prev_rev:
                return
            if prev_sha and prev_sha != fsha:
                if rev_int is not None and prev_rev is not None and rev_int > prev_rev:
                    case_facts_bucket.remove_where(lambda item: item.startswith(f"{fid}[") or item.startswith(f"{fid}::"))
                else:
                    case_facts_bucket.remove_where(lambda item: item.startswith(f"{fid}[") or item.startswith(f"{fid}::"))
                    contradictions_bucket.add(f"CONFLICTING_FACT_REVISION:{fid}:rev={rev_int if rev_int is not None else 'UNKNOWN'}")
                    unresolved_bucket.add(f"CONFLICT_RE_READ_FACT:{fid}:{recovery_hint}")
                    return
        fact_state_by_id[fid] = {"state": "ACTIVE", "revision": rev_int, "answerSha256": fsha, "ruleId": rule_val}
        rev_label = str(rev_int) if rev_int is not None else "UNSPECIFIED"
        case_facts_bucket.add(
            f"{fid}[{authority or fact.get('kind') or 'EVIDENCE_FACT'}]::rev={rev_label}::sha256={fsha}: {stmt}",
            recovery_key=fid,
        )
        if from_fresh_snapshot:
            unresolved_bucket.remove_where(lambda item: item.startswith(f"UNVERIFIED_POST_OVERFLOW_REPLAY:facts:{fid}:"))

    def _process_evidence_record(
        ev: Mapping[str, Any],
        *,
        fallback_path: str = "",
        fallback_start: Any = None,
        fallback_end: Any = None,
        fallback_type: str = "REPOSITORY_SOURCE",
        from_fresh_snapshot: bool = False,
    ) -> None:
        """Business purpose: Reconcile one authoritative evidence mapping while preventing active/stale coexistence and resurrection.

        Business rules:
        - Invalidated evidence IDs are pruned from active `evidence_bucket` and cannot be resurrected by older active history.
        - Replayed evidence after reconciliation overflow requires a fresh post-summary canonical snapshot verification before acceptance.

        Execution flow:
        1. Validate assessment scope and extract evidence ID, state, location, and SHA-256 digest.
        2. Call `_mark_evidence_invalidated` when invalidated, ignore if already invalidated, quarantine post-overflow unverified replays, mark incomplete when `detailRequired`, or record active evidence binding.

        Failure cases:
        - Foreign assessment IDs are recorded cleanly without promoting evidence.

        Side effects:
        - Updates `evidence_bucket`, `evidence_state_by_id`, `invalidated_evidence_ids`, `stale_bucket`, and `unresolved_bucket`.
        """
        if expected_assessment and isinstance(ev.get("assessmentId"), str) and ev["assessmentId"] != expected_assessment:
            _add_unique(foreign_contamination, f"foreign_assessmentId={ev['assessmentId']}")
            return
        eid = str(ev.get("evidenceId") or "").strip()
        if not eid:
            return
        estate = str(ev.get("state") or "ACTIVE").upper()
        rev = ev.get("evidenceRevision") if ev.get("evidenceRevision") is not None else ev.get("revision")
        if estate in _INVALIDATED_STATES:
            _mark_evidence_invalidated(eid, estate, rev=rev)
            return
        if eid in invalidated_evidence_ids:
            return
        if (
            seen_prior_summary
            and prior_reconciliation_omitted["evidence"] > 0
            and not from_fresh_snapshot
            and eid not in evidence_bucket.seen_keys
            and eid not in evidence_state_by_id
        ):
            unresolved_bucket.add(f"UNVERIFIED_POST_OVERFLOW_REPLAY:evidence:{eid}:{_collection_recovery_hint('evidence')}")
            return
        if ev.get("detailRequired") is True and "payload" not in ev and "path" not in ev:
            d_idx = ev.get("detailIndex")
            unresolved_bucket.add(f"INCOMPLETE_DETAIL_READ:evidence:id={eid}:index={d_idx}")
            return
        epayload = ev.get("payload") if isinstance(ev.get("payload"), Mapping) else {}
        path_val = str(epayload.get("path") or ev.get("path") or fallback_path or "")
        s_line = epayload.get("startLine") if epayload.get("startLine") is not None else (ev.get("startLine") if ev.get("startLine") is not None else fallback_start)
        e_line = epayload.get("endLine") if epayload.get("endLine") is not None else (ev.get("endLine") if ev.get("endLine") is not None else fallback_end)
        esha = str(ev.get("contentSha256") or epayload.get("excerptSha256") or ev.get("excerptSha256") or "")
        ev_type = str(ev.get("type") or ev.get("evidenceType") or fallback_type)
        if ev_type == "REPOSITORY_DOCUMENT":
            # Document coordinates are never line ranges or Markdown-derived offsets.
            locator = epayload.get("locator") or ev.get("locator")
            coordinate_keys = {
                "PDF_PAGE": ("page",),
                "DOCX_PARAGRAPH": ("block",),
                "DOCX_TABLE_CELL": ("block", "row", "cell"),
            }
            kind = locator.get("kind") if isinstance(locator, Mapping) else None
            keys = coordinate_keys.get(kind) if isinstance(kind, str) else None
            original = str(epayload.get("originalSha256") or ev.get("originalSha256") or "")
            extractor = str(epayload.get("extractor") or ev.get("extractor") or "")
            snapshot = str(epayload.get("snapshotId") or ev.get("snapshotId") or "")
            commit = str(ev.get("repositoryCommit") or epayload.get("repositoryCommit") or "")
            repository = str(ev.get("repositoryKey") or epayload.get("repositoryKey") or "")
            if (not path_val or not keys or set(locator) != {"kind", *keys}
                    or any(not isinstance(locator[key], int) or isinstance(locator[key], bool)
                           or locator[key] < 1 for key in keys)
                    or not re.fullmatch(r"sha256:[0-9a-f]{64}", original)
                    or not re.fullmatch(r"sha256:[0-9a-f]{64}", esha)
                    or not extractor or not snapshot or not commit):
                unresolved_bucket.add(f"INCOMPLETE_DETAIL_READ:evidence:id={eid}:REPOSITORY_DOCUMENT")
                return
            provenance = {
                "locator": {"kind": locator["kind"], **{key: locator[key] for key in keys}},
                "originalSha256": original, "excerptSha256": esha, "extractor": extractor,
                "snapshotId": snapshot, "repositoryCommit": commit, "repositoryKey": repository,
            }
            evidence_bucket.add(f"{eid}@{path_val}[{ev_type}]::provenance={_encode_ledger_json(provenance)}",
                                recovery_key=eid)
            if from_fresh_snapshot:
                unresolved_bucket.remove_where(lambda item: item.startswith(f"UNVERIFIED_POST_OVERFLOW_REPLAY:evidence:{eid}:")
                                               or item.startswith(f"INCOMPLETE_DETAIL_READ:evidence:id={eid}:"))
            return
        loc_str = f"@{path_val}:{s_line}-{e_line}" if path_val and s_line is not None else (f"@{path_val}" if path_val else "")
        evidence_bucket.add(f"{eid}{loc_str}[{ev_type}]" + (f"::sha256={esha}" if esha else ""), recovery_key=eid)
        if from_fresh_snapshot:
            unresolved_bucket.remove_where(lambda item: item.startswith(f"UNVERIFIED_POST_OVERFLOW_REPLAY:evidence:{eid}:"))

    def _reconcile_human_request(
        *,
        request_id: str,
        rule_id: str,
        status_kind: str,
        req_rev: int | None,
        resolved_fact_id: str | None = None,
        answer_text: str = "",
        case_rev: Any = None,
        from_fresh_snapshot: bool = False,
        criterion_ids: Sequence[str] = (),
        from_direct_resolution: bool = False,
        has_request_projection: bool = True,
    ) -> None:
        """Business purpose: Reconcile HITL request OPEN, UNKNOWN, SUPERSEDED, CANCELLED, and RESOLVED transitions using revision, rule, and canonical fact join checks.

        Business rules:
        - Tracks latest revision state per `(request_id, rule_id)` (retaining prior `factId` linkage across reopening payloads) so distinct rules sharing a request never clobber each other.
        - Reopened (`OPEN`), `UNKNOWN`, `SUPERSEDED`, or `CANCELLED` requests demote earlier confirmed bindings out of active HITL state and mark linked facts `DEMOTED`.
        - Quarantines historical post-overflow `RESOLVED` payloads whenever request or fact baseline was evicted and not verified through a fresh canonical snapshot.
        - Requires explicit `requestRevision`, explicit integer `caseRevision`, verified `resolvedFactId`, `assessmentRuleId`, and material statement/answer before confirming HITL or clearing unresolved state.
        - Detects same-revision conflicting `resolvedFactId` bindings and evicts superseded cached `fact A -> fact B` mappings when a request moves to a new fact.

        Execution flow:
        1. Validate ordering, equal-revision status/fact conflicts, and superseded fact bindings against `request_revisions`.
        2. Reconcile `OPEN`/`UNKNOWN`, `SUPERSEDED`/`CANCELLED`, or post-overflow quarantined `RESOLVED` transitions safely without clearing recovery obligations.
        3. Record canonical `RESOLVED` request metadata for `resolved_fact_id` (when full canonical projection is present), run `_try_complete_request_fact_join`, or delegate complete direct resolutions cleanly.

        Failure cases:
        - Stale transitions, post-overflow omitted replays, missing revisions, missing rule association, or compact resume projections lacking answers/criteria keep recovery obligations cleanly without promoting confirmation.

        Side effects:
        - Updates `request_revisions`, `resolved_requests_by_fact`, `fact_state_by_id`, `hitl_bucket`, `unresolved_bucket`, `stale_bucket`, and `contradictions_bucket`.
        """
        scope_key = f"{request_id}::{rule_id}"
        prev = request_revisions.get(scope_key)
        rev_int = req_rev if isinstance(req_rev, int) and not isinstance(req_rev, bool) else -1
        prev_fact_id = str(prev.get("factId") or "").strip() if prev else ""
        new_fact_id = (resolved_fact_id or "").strip()
        carried_fact_id = new_fact_id or prev_fact_id or None
        if prev is not None:
            prev_rev = int(prev.get("revision", -1))
            prev_kind = str(prev.get("status") or "")
            if rev_int >= 0 and prev_rev >= 0 and rev_int < prev_rev:
                return
            if prev_kind in _NON_RESOLVED_TERMINAL_REQUEST_STATUSES and rev_int == prev_rev and status_kind == "RESOLVED":
                return
            if (rev_int < 0 or prev_rev < 0) and prev_kind in _UNRESOLVED_HUMAN_REQUEST_STATUSES and status_kind == "RESOLVED":
                _demote_hitl_request_binding(request_id, rule_id, reason="AMBIGUOUS_ORDER", fact_id_hint=carried_fact_id, req_rev=rev_int if rev_int >= 0 else prev_rev)
                unresolved_bucket.add(f"UNKNOWN_HITL:{request_id}" + (f":{rule_id}" if rule_id else ""))
                return
            # Why: Same-revision payloads for the same request scope with either different status
            # or different resolvedFactId represent conflicting authority and must never use last-write-wins.
            # How: Mark AMBIGUOUS_ORDER, demote both prev_fact_id and new_fact_id, evict cached join
            # mappings on both, and retain UNKNOWN_HITL + contradiction markers.
            same_rev_fact_conflict = (
                prev_kind == "RESOLVED"
                and status_kind == "RESOLVED"
                and bool(prev_fact_id)
                and bool(new_fact_id)
                and prev_fact_id != new_fact_id
            )
            if rev_int >= 0 and prev_rev >= 0 and rev_int == prev_rev and (prev_kind != status_kind or same_rev_fact_conflict):
                request_revisions[scope_key] = {"status": "AMBIGUOUS_ORDER", "revision": rev_int, "factId": ""}
                for conflict_fid in {fid_cand for fid_cand in (prev_fact_id, new_fact_id) if fid_cand}:
                    if conflict_fid in resolved_requests_by_fact:
                        resolved_requests_by_fact[conflict_fid].pop(scope_key, None)
                        if not resolved_requests_by_fact[conflict_fid]:
                            resolved_requests_by_fact.pop(conflict_fid, None)
                    _demote_hitl_request_binding(request_id, rule_id, reason="CONFLICTING_REQUEST_REVISION", fact_id_hint=conflict_fid, req_rev=rev_int)
                if not prev_fact_id and not new_fact_id:
                    _demote_hitl_request_binding(request_id, rule_id, reason="CONFLICTING_REQUEST_REVISION", fact_id_hint=None, req_rev=rev_int)
                contradictions_bucket.add(f"CONFLICTING_REQUEST_REVISION:{request_id}:{rule_id}:rev={rev_int}")
                unresolved_bucket.add(f"UNKNOWN_HITL:{request_id}" + (f":{rule_id}" if rule_id else ""))
                return

        if status_kind in _UNRESOLVED_HUMAN_REQUEST_STATUSES:
            request_revisions[scope_key] = {"status": status_kind, "revision": rev_int, "factId": carried_fact_id}
            _demote_hitl_request_binding(
                request_id,
                rule_id,
                reason=status_kind,
                fact_id_hint=carried_fact_id,
                req_rev=rev_int if rev_int >= 0 else None,
            )
            prefix = "UNKNOWN_HITL" if status_kind == "UNKNOWN" else "OPEN"
            open_tok = f"{prefix}:{request_id}" + (f":{rule_id}" if rule_id else "")
            if seen_prior_summary:
                unresolved_bucket.add_priority(open_tok)
            else:
                unresolved_bucket.add(open_tok)
            return

        if status_kind in _NON_RESOLVED_TERMINAL_REQUEST_STATUSES:
            request_revisions[scope_key] = {"status": status_kind, "revision": rev_int, "factId": carried_fact_id}
            _demote_hitl_request_binding(
                request_id,
                rule_id,
                reason=status_kind,
                fact_id_hint=carried_fact_id,
                req_rev=rev_int if rev_int >= 0 else None,
            )
            _remove_unresolved_request(request_id, rule_id or None)
            stale_bucket.add(f"STALE_REQUEST:{request_id}:{status_kind}" + (f":{rule_id}" if rule_id else ""))
            contradictions_bucket.add(f"REVISION_{status_kind}:REQUEST:{request_id}" + (f":{rule_id}" if rule_id else ""))
            return

        if status_kind == "RESOLVED":
            overflow_active = seen_prior_summary and (
                prior_reconciliation_omitted["facts"] > 0 or prior_reconciliation_omitted["requests"] > 0
            )
            req_known_in_retained = prev is not None
            fact_known_in_retained = bool(resolved_fact_id and resolved_fact_id in fact_state_by_id)
            if overflow_active and not from_fresh_snapshot and (not req_known_in_retained or not fact_known_in_retained):
                target_key = f"{request_id}:{resolved_fact_id}" if resolved_fact_id else request_id
                unresolved_bucket.add_priority(
                    f"UNVERIFIED_POST_OVERFLOW_REPLAY:humanRequests:{target_key}:{_collection_recovery_hint('humanRequests')}"
                )
                return

            if not resolved_fact_id or rev_int < 0:
                unresolved_bucket.add(
                    f"MISSING_REQUEST_REVISION:humanRequests:{request_id}"
                    + (f":{rule_id}" if rule_id else "")
                    + f":{_collection_recovery_hint('humanRequests')}"
                )
                return

            # Why: When a request moves from fact A to fact B at a newer requestRevision without
            # an intermediate OPEN, cached fact A mappings and prior HITL bindings must be evicted.
            if prev_fact_id and new_fact_id and prev_fact_id != new_fact_id:
                if prev_fact_id in resolved_requests_by_fact:
                    resolved_requests_by_fact[prev_fact_id].pop(scope_key, None)
                    if not resolved_requests_by_fact[prev_fact_id]:
                        resolved_requests_by_fact.pop(prev_fact_id, None)
                _demote_hitl_request_binding(
                    request_id,
                    rule_id,
                    reason="SUPERSEDED_FACT_BINDING",
                    fact_id_hint=prev_fact_id,
                    req_rev=rev_int,
                )

            request_revisions[scope_key] = {"status": "RESOLVED", "revision": rev_int, "factId": carried_fact_id}
            if not rule_id:
                unresolved_bucket.add_priority(
                    f"UNVERIFIED_REQUEST_BINDING:humanRequests:fact={resolved_fact_id}:req={request_id}:{_collection_recovery_hint('humanRequests')}"
                )
                return

            if not has_request_projection:
                # Why: Compact resume payloads (tools.py) omit answer text, fact caseRevision, and criterionIds.
                # How: Record request_revisions above, but do not populate resolved_requests_by_fact or promote
                # until full canonical humanRequests + facts pages are read and joined.
                unresolved_bucket.add_priority(
                    f"PENDING_FACT_VERIFICATION:humanRequests:fact={resolved_fact_id}:req={request_id}:{_collection_recovery_hint('facts')}"
                )
                return

            crit_list = [str(c).strip() for c in criterion_ids if isinstance(c, str) and str(c).strip()]
            resolved_requests_by_fact.setdefault(resolved_fact_id, {})[scope_key] = {
                "requestId": request_id,
                "ruleId": rule_id,
                "criterionIds": crit_list,
                "reqRevision": rev_int,
                "resolvedFactId": resolved_fact_id,
                "answerText": answer_text,
                "fromFreshSnapshot": from_fresh_snapshot,
                "retainedBaseline": bool(req_known_in_retained and fact_known_in_retained),
            }
            if _try_complete_request_fact_join(resolved_fact_id):
                return

            case_rev_int = case_rev if isinstance(case_rev, int) and not isinstance(case_rev, bool) else None
            if case_rev_int is None:
                unresolved_bucket.add_priority(
                    f"MISSING_FACT_REVISION:humanRequests:fact={resolved_fact_id}:req={request_id}:{_collection_recovery_hint('facts')}"
                )
                return
            if not answer_text.strip() or not from_direct_resolution:
                unresolved_bucket.add_priority(
                    f"PENDING_FACT_VERIFICATION:humanRequests:fact={resolved_fact_id}:req={request_id}:{_collection_recovery_hint('facts')}"
                )
                return

            _record_authoritative_hitl_fact(
                fact_id=resolved_fact_id,
                request_id=request_id,
                answer_text=answer_text,
                rule_id=rule_id or None,
                case_rev=case_rev_int,
                allow_resolve_request=True,
                source_req_rev=rev_int,
                from_fresh_snapshot=from_fresh_snapshot,
                criterion_ids=crit_list,
            )

    def _clear_incomplete_detail_marker(coll: str, idx: int, rec_id: str = "") -> None:
        """Business purpose: Clear pending detail-read obligations once complete SHA-verified content is retrieved.

        Business rules:
        - Removes `INCOMPLETE_DETAIL_READ` obligations tied to the exact recovered collection/index/ID in the current snapshot.

        Execution flow:
        1. Filter `unresolved_bucket` matching `(coll, idx)` or `rec_id`.

        Failure cases:
        - Absent markers perform a safe no-op.

        Side effects:
        - Prunes resolved `INCOMPLETE_DETAIL_READ` tokens from `unresolved_bucket`.
        """
        unresolved_bucket.remove_where(
            lambda item: item.startswith(f"INCOMPLETE_DETAIL_READ:{coll}:")
            and (f":index={idx}" in item or (bool(rec_id) and f":id={rec_id}:" in item))
        )

    def _process_detail_payload(payload: Mapping[str, Any], call_args: Mapping[str, Any]) -> None:
        """Business purpose: Extract complete bounded `get_assessment_context_detail` payloads only after full identity, metadata, and SHA-verified content are recovered.

        Business rules:
        - Never promotes partial `TEXT_FRAGMENT`, `JSON_FRAGMENT`, or `OBJECT_INDEX`/`ARRAY_INDEX` views as confirmed complete facts.
        - Requires full material authority and revision metadata (including explicit integer `caseRevision` for facts and all `OBJECT_INDEX` metadata fields) before clearing `INCOMPLETE_DETAIL_READ` or promoting confirmed state.
        - Keys fragment assembly strictly by `(snapshotToken, collection, index, pointer, sha256)` and ignores stale snapshots.

        Execution flow:
        1. Resolve `(snapshotToken, collection, index)` and inspect `payload['detail']`.
        2. Record `OBJECT_INDEX` child field sets cleanly while holding completion until metadata + value fields are retrieved.
        3. Assemble contiguous fragments verified by total length and `sha256`, accumulate field pointers per snapshot index, and ingest only once `_detail_record_is_complete` passes.

        Failure cases:
        - Statement-only recovery, missing revisions, incomplete fragments, hash mismatches, or stale snapshot tokens retain explicit incomplete recovery obligations.

        Side effects:
        - Updates `partial_detail_objects`, `expected_detail_keys`, `resolved_detail_values`, `unresolved_bucket`, and reconciled fact/evidence/HITL buckets.
        """
        snap = str(payload.get("snapshotToken") or call_args.get("snapshot_token") or "").strip()
        coll = str(payload.get("collection") or call_args.get("collection") or "").strip()
        idx_val = payload.get("index") if payload.get("index") is not None else call_args.get("index")
        detail = payload.get("detail")
        if not snap or snap in invalidated_snapshots or not coll or not isinstance(idx_val, int) or not isinstance(detail, Mapping):
            return
        dkind = str(detail.get("kind") or "")
        pointer = str(detail.get("pointer") or call_args.get("pointer") or "")
        coord = (snap, coll, idx_val)
        id_row = snapshot_identity_map.get(coord, {})
        obj_buf = partial_detail_objects.setdefault(coord, dict(id_row))
        rec_id = str(obj_buf.get("factId") or obj_buf.get("evidenceId") or obj_buf.get("requestId") or id_row.get("factId") or id_row.get("evidenceId") or id_row.get("requestId") or "")
        from_fresh = snap in post_summary_fresh_tokens and snap not in invalidated_snapshots

        def _detail_record_is_complete(target_coll: str, buf: Mapping[str, Any], expected_keys: set[str] | None) -> tuple[bool, list[str]]:
            """Business purpose: Verify that all required material identity, authority, and revision metadata fields have been recovered for a detail record.

            Business rules:
            - Requires non-empty `factId`, `state`, `authority`, non-empty `statement`/`answer`, explicit integer `caseRevision`, and any core metadata keys enumerated by `OBJECT_INDEX` for facts.
            - Requires complete payload/digest metadata for evidence and resolved revision/answer linkage for `humanRequests`.

            Execution flow:
            1. Check collection-specific required fields and any observed `OBJECT_INDEX` keys.
            2. Return `(True, [])` only when zero material fields are missing.

            Failure cases:
            - Missing `caseRevision` or other material metadata returns `(False, missing_fields)`.

            Side effects:
            - Pure validation predicate.
            """
            missing: list[str] = []
            if target_coll == "facts":
                if not str(buf.get("factId") or "").strip():
                    missing.append("factId")
                if not str(buf.get("kind") or "").strip():
                    missing.append("kind")
                if not str(buf.get("state") or buf.get("status") or "").strip():
                    missing.append("state")
                if not str(buf.get("authority") or "").strip():
                    missing.append("authority")
                crev = buf.get("caseRevision")
                if isinstance(crev, bool) or not isinstance(crev, int):
                    missing.append("caseRevision")
                if "evidenceIds" not in buf or not isinstance(buf.get("evidenceIds"), list):
                    missing.append("evidenceIds")
                if not str(buf.get("statement") or buf.get("answer") or "").strip():
                    missing.append("statement")
                if expected_keys:
                    for req_k in sorted(expected_keys & {"requestId", "assessmentRuleId"}):
                        if req_k not in buf and req_k not in missing:
                            missing.append(req_k)
                return (len(missing) == 0, missing)
            if target_coll == "evidence":
                if not str(buf.get("evidenceId") or "").strip():
                    missing.append("evidenceId")
                if not str(buf.get("state") or "").strip():
                    missing.append("state")
                if not str(buf.get("type") or buf.get("evidenceType") or "").strip():
                    missing.append("type")
                if not isinstance(buf.get("payload"), Mapping) and not str(buf.get("path") or "").strip():
                    missing.append("payload")
                return (len(missing) == 0, missing)
            if target_coll == "humanRequests":
                if not str(buf.get("requestId") or "").strip():
                    missing.append("requestId")
                if not str(buf.get("status") or "").strip():
                    missing.append("status")
                if expected_keys and "assessmentRuleId" in expected_keys and "assessmentRuleId" not in buf:
                    missing.append("assessmentRuleId")
                if str(buf.get("status") or "").upper() == "RESOLVED":
                    if not str(buf.get("resolvedFactId") or "").strip():
                        missing.append("resolvedFactId")
                    if "answers" not in buf and not str(buf.get("answer") or "").strip():
                        missing.append("answers")
                    if expected_keys and "requestRevision" in expected_keys and "requestRevision" not in buf:
                        missing.append("requestRevision")
                return (len(missing) == 0, missing)
            return (False, ["unknown_collection"])

        def _apply_complete_node(node_val: Any) -> None:
            """Business purpose: Merge a complete verified detail node into `partial_detail_objects` and promote only once full metadata is complete.

            Business rules:
            - Requires complete retrieved values (`VALUE` or SHA-256 verified assembled fragment) AND all required canonical metadata before clearing `INCOMPLETE_DETAIL_READ`.
            - Reconciles root objects and string/integer/list field pointers uniformly without inventing missing revisions.

            Execution flow:
            1. Record `node_val` in `resolved_detail_values` and merge object or top-level pointer key into `partial_detail_objects[coord]`.
            2. Verify completeness via `_detail_record_is_complete`; either retain explicit missing-metadata obligation or ingest cleanly.

            Failure cases:
            - Statement-only or metadata-incomplete nodes retain `INCOMPLETE_DETAIL_READ:...missing_metadata=...` and block promotion.

            Side effects:
            - Updates `resolved_detail_values`, `partial_detail_objects`, `unresolved_bucket`, and domain buckets upon completion.
            """
            resolved_detail_values[(snap, coll, idx_val, pointer)] = node_val
            if pointer == "" and isinstance(node_val, Mapping):
                obj_buf.update(dict(node_val))
            elif pointer.startswith("/"):
                segments = [seg.replace("~1", "/").replace("~0", "~") for seg in pointer[1:].split("/")]
                if len(segments) == 1 and segments[0]:
                    obj_buf[segments[0]] = node_val
            is_ready, missing_fields = _detail_record_is_complete(coll, obj_buf, expected_detail_keys.get(coord))
            target_id = str(obj_buf.get("factId") or obj_buf.get("evidenceId") or obj_buf.get("requestId") or rec_id or idx_val)
            if not is_ready:
                unresolved_bucket.add(
                    f"INCOMPLETE_DETAIL_READ:{coll}:id={target_id}:index={idx_val}:missing_metadata={','.join(missing_fields)}"
                )
                return
            obj_buf["detailRequired"] = False
            unresolved_bucket.remove_where(
                lambda item: item.startswith(f"INCOMPLETE_DETAIL_READ:{coll}:")
                and (f":index={idx_val}" in item or f":id={target_id}:" in item)
            )
            if coll == "facts":
                _process_fact_record(obj_buf, from_fresh_snapshot=from_fresh)
            elif coll == "evidence":
                _process_evidence_record(obj_buf, from_fresh_snapshot=from_fresh)
            elif coll == "humanRequests":
                _inspect_authoritative_payload(
                    "get_assessment_context_page",
                    {"ok": True, "collection": "humanRequests", "snapshotToken": snap, "items": [obj_buf]},
                    {"snapshot_token": snap},
                )

        if dkind == "VALUE":
            _apply_complete_node(detail.get("value"))
            return

        if dkind in {"OBJECT_INDEX", "ARRAY_INDEX"}:
            if pointer == "" and dkind == "OBJECT_INDEX":
                keys_here = expected_detail_keys.setdefault(coord, set())
                for entry in detail.get("entries") or []:
                    if isinstance(entry, Mapping) and entry.get("key") is not None:
                        keys_here.add(str(entry["key"]))
            unresolved_bucket.add(
                f"INCOMPLETE_DETAIL_READ:{coll}:id={rec_id or idx_val}:index={idx_val}:kind={dkind}:nextOffset={detail.get('nextOffset')}"
            )
            return

        if dkind in {"TEXT_FRAGMENT", "JSON_FRAGMENT"}:
            frag_sha = str(detail.get("sha256") or "")
            total_chars = detail.get("totalCharacters")
            offset = detail.get("offset")
            frag_text = detail.get("text")
            if not frag_sha or not isinstance(total_chars, int) or not isinstance(offset, int) or not isinstance(frag_text, str):
                unresolved_bucket.add(f"INCOMPLETE_DETAIL_READ:{coll}:id={rec_id or idx_val}:index={idx_val}:pointer={pointer}")
                return
            buf_key = (snap, coll, idx_val, pointer, frag_sha)
            buf = detail_fragments.setdefault(buf_key, {"chunks": {}, "totalCharacters": total_chars})
            if buf["totalCharacters"] != total_chars:
                unresolved_bucket.add(f"INCOMPLETE_DETAIL_READ:{coll}:id={rec_id or idx_val}:index={idx_val}:pointer={pointer}:LENGTH_MISMATCH")
                return
            buf["chunks"][offset] = frag_text

            # Assemble strictly contiguous range [0 .. totalCharacters).
            cursor = 0
            pieces: list[str] = []
            chunks: dict[int, str] = buf["chunks"]
            while cursor < total_chars and cursor in chunks:
                piece = chunks[cursor]
                if not piece and cursor < total_chars:
                    break
                pieces.append(piece)
                cursor += len(piece)
            assembled = "".join(pieces)
            is_complete = (
                cursor == total_chars
                and len(assembled) == total_chars
                and detail.get("nextOffset") is None
                and hashlib.sha256(assembled.encode("utf-8")).hexdigest() == frag_sha
            )
            if not is_complete:
                unresolved_bucket.add(
                    f"INCOMPLETE_DETAIL_READ:{coll}:id={rec_id or idx_val}:index={idx_val}:pointer={pointer}:nextOffset={detail.get('nextOffset')}"
                )
                return
            if dkind == "JSON_FRAGMENT":
                try:
                    parsed_node = json.loads(assembled)
                except Exception:
                    unresolved_bucket.add(f"INCOMPLETE_DETAIL_READ:{coll}:id={rec_id or idx_val}:index={idx_val}:pointer={pointer}:JSON_PARSE_FAILED")
                    return
                _apply_complete_node(parsed_node)
            else:
                _apply_complete_node(assembled)

    def _inspect_authoritative_payload(tool_name: str, payload: Mapping[str, Any], call_args: Mapping[str, Any]) -> None:
        """Business purpose: Extract only schema-verified fields produced by an authoritative Assessment Root tool.

        Business rules:
        - Rejects payloads bearing foreign `assessmentId` or tenant/workspace/owner IDs before accepting any contained records.
        - Interprets fields strictly according to the canonical schema contract of `tool_name`.

        Execution flow:
        1. Verify scope isolation and record authoritative scope/pin coordinates.
        2. Dispatch by governed tool name to extract rules, legal citations/exceptions, verified evidence, accepted facts, HITL status, or stale/invalidated revisions.

        Failure cases:
        - Foreign assessment or tenant payloads halt extraction immediately after recording `foreignContamination`.

        Side effects:
        - Populates local classification buckets and revision reconciliation state.
        """
        payload_foreign: list[str] = []
        _scan_authoritative_payload_scope(
            payload,
            expected_assessment=expected_assessment,
            expected_tenant=expected_tenant,
            foreign_bucket=payload_foreign,
        )
        if payload_foreign:
            for item in payload_foreign:
                _add_unique(foreign_contamination, item)
            return

        for scope_key in ("assessmentId", "tenantId", "workspaceId", "ownerId", "ruleSetVersionId", "repositorySnapshotId", "repositoryCommit", "sourcePathPrefix", "repositorySetDigest", "caseRevision", "decisionScopeId"):
            sval = payload.get(scope_key)
            if sval is not None and str(sval).strip():
                pinned_bucket.add(f"{scope_key}={sval}")
        if isinstance(payload.get("pins"), Mapping):
            for pkey, pval in payload["pins"].items():
                if pval is not None and str(pval).strip():
                    pinned_bucket.add(f"{pkey}={pval}")

        audit_req = payload.get("auditRequest")
        if isinstance(audit_req, Mapping):
            if audit_req.get("requestId"):
                pinned_bucket.add(f"auditRequestId={audit_req['requestId']}")
            if audit_req.get("scopeMode"):
                pinned_bucket.add(f"scopeMode={audit_req['scopeMode']}")
            for rid in audit_req.get("selectedRuleIds") or []:
                if isinstance(rid, str) and rid.strip():
                    rules_bucket.add(rid.strip())

        # Direct tool-specific authoritative fields
        if tool_name in {"get_pinned_rule_set", "get_assessment_coverage"}:
            for row in payload.get("assessmentRules") or payload.get("coverage") or []:
                if not isinstance(row, Mapping):
                    continue
                rid = row.get("assessmentRuleId")
                ver = row.get("assessmentRuleVersion") or ""
                drev = row.get("decisionRevision")
                res_state = str(row.get("resolutionState") or "")
                if isinstance(rid, str) and rid.strip():
                    rules_bucket.add(f"{rid.strip()}::ver={ver}" if ver else rid.strip(), recovery_key=rid.strip())
                if res_state in _INVALIDATED_STATES:
                    stale_bucket.add(f"RULE_{res_state}:{rid or ''}:rev={drev}")
                    contradictions_bucket.add(f"REVISION_{res_state}:{rid or ''}:rev={drev}")
            if payload.get("nextOffset") is not None:
                unresolved_bucket.add(f"UNFINISHED_PAGINATION:{tool_name}:nextOffset={payload['nextOffset']}")

        if tool_name in {"get_assessment_rule", "get_assessment_rule_detail"}:
            # A batch is a transport envelope. Preserve each successful row on the same trust path
            # as a single rule, including its separate offload/recovery marker if it was paged.
            batch = payload.get("rules") if tool_name == "get_assessment_rule" else None
            packets = ([row for row in batch if isinstance(row, Mapping) and row.get("ok") is True]
                       if isinstance(batch, list) else [payload])
            for packet in packets:
                assessment_rule = packet.get("assessmentRule")
                identity = assessment_rule if isinstance(assessment_rule, Mapping) else packet
                rule_id = identity.get("assessmentRuleId")
                if isinstance(rule_id, str):
                    version = identity.get("assessmentRuleVersion") or packet.get("assessmentRuleVersion") or ""
                    rules_bucket.add(f"{rule_id}::ver={version}" if version else rule_id, recovery_key=rule_id)
                for source in packet.get("legalSources") or []:
                    if isinstance(source, Mapping) and source.get("documentId") and source.get("locator"):
                        _record_authoritative_citation(
                            doc_id=str(source["documentId"]),
                            locator=str(source["locator"]),
                            sha_val=str(source.get("contentSha256") or source.get("provisionSha256") or ""),
                            eff_val=str(source.get("legalEffectStatus") or "PINNED_SOURCE"),
                            origin=str(source.get("origin") or "RULE"),
                        )
                if packet.get("detailRequired") is True:
                    unresolved_bucket.add(f"INCOMPLETE_DETAIL_READ:{tool_name}:{packet.get('assessmentRuleId') or ''}")

        if tool_name == "read_legal_source":
            doc_id = str(payload.get("documentId") or payload.get("document_id") or call_args.get("document_id") or "")
            locator = str(payload.get("locator") or call_args.get("locator") or "")
            if doc_id and locator:
                _record_authoritative_citation(
                    doc_id=doc_id,
                    locator=locator,
                    sha_val=str(payload.get("contentSha256") or payload.get("provisionSha256") or payload.get("sha256") or ""),
                    eff_val=str(payload.get("legalEffectStatus") or ""),
                    version_id=str(payload.get("legalSourceVersionId") or payload.get("version") or ""),
                    as_of=str(payload.get("asOfDate") or ""),
                    origin="READ_LEGAL_SOURCE",
                )
            for exc_item in payload.get("exceptions") or []:
                if isinstance(exc_item, str) and exc_item.strip():
                    _record_authoritative_exception(exc_item, f"read_legal_source({doc_id},{locator})")
            body_text = str(payload.get("text") or payload.get("originalText") or payload.get("content") or "")
            if body_text:
                lowered_body = body_text.lower()
                for cue in _EXCEPTION_CUES:
                    idx = lowered_body.find(cue)
                    if idx != -1:
                        snippet = body_text[max(0, idx - 30):]
                        _record_authoritative_exception(snippet, f"read_legal_source({doc_id},{locator})")
                        break

        if tool_name == "search_legal_source":
            if payload.get("truncated") is True:
                unresolved_bucket.add("SEARCH_TRUNCATED:search_legal_source")
            for hit in payload.get("results") or payload.get("matches") or []:
                if isinstance(hit, Mapping) and hit.get("documentId"):
                    leads_bucket.add(f"legal_search_lead:{hit.get('documentId')}::{hit.get('locator') or ''}")

        if tool_name in {"cite_repository_source", "cite_repository_document", "record_search_coverage"}:
            _process_evidence_record(
                payload,
                fallback_path=str(call_args.get("path") or ""),
                fallback_start=call_args.get("start_line"),
                fallback_end=call_args.get("end_line"),
                fallback_type={"record_search_coverage": "SEARCH_COVERAGE",
                               "cite_repository_document": "REPOSITORY_DOCUMENT"}.get(tool_name, "REPOSITORY_SOURCE"),
            )
            for gap in payload.get("knownGaps") or []:
                if isinstance(gap, str) and gap.strip():
                    unresolved_bucket.add(f"COVERAGE_GAP:{gap[:140]}")
            for q in payload.get("queries") or []:
                if isinstance(q, Mapping) and q.get("truncated") is True:
                    unresolved_bucket.add(f"SEARCH_TRUNCATED:{q.get('tool') or 'search'}")
            for ckey in ("contradiction", "conflict", "mismatch", "note"):
                cval = payload.get(ckey)
                if isinstance(cval, str) and cval.strip():
                    if ckey != "note" or any(cue.lower() in cval.lower() for cue in _CONTRADICTION_CUES):
                        bounded_c, csha, _ = _format_bounded_text(cval, f"cite_repository_source({payload.get('path') or ''})")
                        contradictions_bucket.add(f"{bounded_c} [sha256={csha}]")

        if tool_name == "accept_case_fact":
            _process_fact_record(payload)

        if tool_name == "get_assessment_context":
            coll_info = payload.get("contextCollections")
            ctx_tok = str(
                payload.get("contextSnapshotToken")
                or (coll_info.get("snapshotToken") if isinstance(coll_info, Mapping) else "")
                or ""
            ).strip()
            if seen_prior_summary and ctx_tok and ctx_tok not in invalidated_snapshots:
                post_summary_fresh_tokens.add(ctx_tok)
            if isinstance(coll_info, Mapping) and isinstance(coll_info.get("counts"), Mapping):
                counts = coll_info["counts"]
                pinned_bucket.add(
                    f"contextCounts(facts={counts.get('facts', 0)},evidence={counts.get('evidence', 0)},humanRequests={counts.get('humanRequests', 0)},open={counts.get('openHumanRequestIds', 0)})"
                )
            for oid in payload.get("openHumanRequestIds") or []:
                if isinstance(oid, str) and oid.strip():
                    _reconcile_human_request(
                        request_id=oid.strip(),
                        rule_id="",
                        status_kind="OPEN",
                        req_rev=None,
                    )

        if tool_name in {"get_assessment_context_page", "get_assessment_context"}:
            collection = str(payload.get("collection") or "")
            items = list(payload.get("items") or [])
            snap_tok = str(payload.get("snapshotToken") or call_args.get("snapshot_token") or "").strip()
            from_fresh = bool(snap_tok and snap_tok in post_summary_fresh_tokens and snap_tok not in invalidated_snapshots)
            page_offset = payload.get("offset") if isinstance(payload.get("offset"), int) else int(call_args.get("offset") or 0)
            if tool_name == "get_assessment_context_page" and snap_tok and collection in {"facts", "evidence", "humanRequests"}:
                for i, raw_row in enumerate(items):
                    if isinstance(raw_row, Mapping):
                        row_idx = int(raw_row["detailIndex"]) if isinstance(raw_row.get("detailIndex"), int) else (page_offset + i)
                        coord = (snap_tok, collection, row_idx)
                        snapshot_identity_map[coord] = dict(raw_row)
                        partial_detail_objects.setdefault(coord, dict(raw_row))
            # Support direct collections only when returned by an authoritative context read
            fact_rows = items if collection == "facts" else list(payload.get("facts") or [])
            ev_rows = items if collection == "evidence" else list(payload.get("evidence") or [])
            hr_rows = items if collection == "humanRequests" else list(payload.get("humanRequests") or [])

            for fact in fact_rows:
                if isinstance(fact, Mapping):
                    _process_fact_record(fact, from_fresh_snapshot=from_fresh)

            for ev in ev_rows:
                if isinstance(ev, Mapping):
                    _process_evidence_record(ev, from_fresh_snapshot=from_fresh)

            for hr in hr_rows:
                if not isinstance(hr, Mapping):
                    continue
                rid = str(hr.get("requestId") or "").strip()
                if not rid:
                    continue
                hstatus = str(hr.get("status") or "").upper()
                hr_rule = str(hr.get("assessmentRuleId") or "")
                hr_criteria = hr.get("criterionIds") if isinstance(hr.get("criterionIds"), Sequence) and not isinstance(hr.get("criterionIds"), (str, bytes)) else ()
                if hr_rule:
                    rules_bucket.add(hr_rule)
                answers = hr.get("answers") if isinstance(hr.get("answers"), Sequence) else []
                latest_ans = answers[-1] if answers and isinstance(answers[-1], Mapping) else {}
                req_rev_val = latest_ans.get("requestRevision") if latest_ans.get("requestRevision") is not None else hr.get("requestRevision")
                req_rev_int = req_rev_val if isinstance(req_rev_val, int) and not isinstance(req_rev_val, bool) else None
                if hr.get("detailRequired") is True and "answers" not in hr and "answer" not in hr and "resolvedFactId" not in hr:
                    d_idx = hr.get("detailIndex")
                    unresolved_bucket.add(f"INCOMPLETE_DETAIL_READ:humanRequests:id={rid}:index={d_idx}")
                    continue
                if hstatus in _UNRESOLVED_HUMAN_REQUEST_STATUSES or latest_ans.get("doesNotKnow") is True:
                    status_kind = "UNKNOWN" if (hstatus == "UNKNOWN" or latest_ans.get("doesNotKnow") is True) else "OPEN"
                    _reconcile_human_request(
                        request_id=rid,
                        rule_id=hr_rule,
                        status_kind=status_kind,
                        req_rev=req_rev_int,
                        from_fresh_snapshot=from_fresh,
                    )
                elif hstatus in _NON_RESOLVED_TERMINAL_REQUEST_STATUSES:
                    _reconcile_human_request(
                        request_id=rid,
                        rule_id=hr_rule,
                        status_kind=hstatus,
                        req_rev=req_rev_int,
                        resolved_fact_id=hr["resolvedFactId"].strip() if isinstance(hr.get("resolvedFactId"), str) and hr["resolvedFactId"].strip() else None,
                        from_fresh_snapshot=from_fresh,
                    )
                elif hstatus == "RESOLVED" and isinstance(hr.get("resolvedFactId"), str) and hr["resolvedFactId"].strip():
                    safe_answer = ""
                    if latest_ans and latest_ans.get("doesNotKnow") is not True:
                        raw_ans = latest_ans.get("answer")
                        if isinstance(raw_ans, str):
                            safe_answer = raw_ans
                    elif isinstance(hr.get("answer"), str):
                        safe_answer = hr["answer"]
                    _reconcile_human_request(
                        request_id=rid,
                        rule_id=hr_rule,
                        status_kind="RESOLVED",
                        req_rev=req_rev_int,
                        resolved_fact_id=hr["resolvedFactId"].strip(),
                        answer_text=safe_answer,
                        case_rev=hr.get("caseRevision") if "caseRevision" in hr else latest_ans.get("caseRevision"),
                        from_fresh_snapshot=from_fresh,
                        criterion_ids=hr_criteria,
                        from_direct_resolution=bool(safe_answer.strip() and ("caseRevision" in hr or "caseRevision" in latest_ans)),
                    )
            if payload.get("nextOffset") is not None:
                unresolved_bucket.add(f"UNFINISHED_PAGINATION:{tool_name}:{collection}:nextOffset={payload['nextOffset']}")

        if tool_name == "get_assessment_context_detail":
            if "detail" in payload and isinstance(payload.get("detail"), Mapping):
                _process_detail_payload(payload, call_args)
            else:
                # Backward compatibility for flat collection detail fixtures if encountered.
                det_snap = str(payload.get("snapshotToken") or call_args.get("snapshot_token") or "").strip()
                det_fresh = bool(det_snap and det_snap in post_summary_fresh_tokens and det_snap not in invalidated_snapshots)
                collection = str(payload.get("collection") or "")
                items = list(payload.get("items") or [])
                for fact in (items if collection == "facts" else list(payload.get("facts") or [])):
                    if isinstance(fact, Mapping):
                        _process_fact_record(fact, from_fresh_snapshot=det_fresh)
                for ev in (items if collection == "evidence" else list(payload.get("evidence") or [])):
                    if isinstance(ev, Mapping):
                        _process_evidence_record(ev, from_fresh_snapshot=det_fresh)

        if tool_name in {"open_human_request", "open_human_requests_batch", "wait_for_human_requests", "get_human_request_resume_page"}:
            req_entries = list(payload.get("requests") or [])
            if not req_entries and (isinstance(payload.get("requestId"), str) or isinstance(payload.get("request"), Mapping)):
                req_entries = [payload]
            for entry in req_entries:
                if not isinstance(entry, Mapping):
                    continue
                inner_req = entry.get("request") if isinstance(entry.get("request"), Mapping) else entry
                rid = str(entry.get("requestId") or inner_req.get("requestId") or "").strip()
                if not rid:
                    continue
                hr_rule = str(inner_req.get("assessmentRuleId") or "")
                hr_criteria = inner_req.get("criterionIds") if isinstance(inner_req.get("criterionIds"), Sequence) and not isinstance(inner_req.get("criterionIds"), (str, bytes)) else ()
                if hr_rule:
                    rules_bucket.add(hr_rule)
                raw_rev = (
                    inner_req.get("requestRevision")
                    if inner_req.get("requestRevision") is not None
                    else payload.get("requestRevision")
                )
                req_rev_int = raw_rev if isinstance(raw_rev, int) and not isinstance(raw_rev, bool) else None
                answers = inner_req.get("answers") if isinstance(inner_req.get("answers"), Sequence) else []
                latest_ans = answers[-1] if answers and isinstance(answers[-1], Mapping) else {}
                # Why: In tools.py resume payloads, outer payload["caseRevision"] is run.case_revision,
                # NOT the fact's caseRevision. Only read caseRevision from inner_req or latest_ans when
                # entry["request"] is a nested Mapping.
                has_nested_req = isinstance(entry.get("request"), Mapping)
                explicit_case_rev = (
                    inner_req.get("caseRevision")
                    if "caseRevision" in inner_req
                    else (
                        latest_ans.get("caseRevision")
                        if "caseRevision" in latest_ans
                        else (None if has_nested_req else payload.get("caseRevision"))
                    )
                )
                req_status_upper = str(inner_req.get("status") or "").upper()
                resume_snap = str(entry.get("contextSnapshotToken") or payload.get("contextSnapshotToken") or "").strip()
                resume_fresh = bool(resume_snap and resume_snap in post_summary_fresh_tokens and resume_snap not in invalidated_snapshots)
                if entry.get("responseKind") == "UNKNOWN" or entry.get("resolved") is False or req_status_upper in _UNRESOLVED_HUMAN_REQUEST_STATUSES:
                    status_kind = "UNKNOWN" if (entry.get("responseKind") == "UNKNOWN" or req_status_upper == "UNKNOWN") else "OPEN"
                    _reconcile_human_request(
                        request_id=rid,
                        rule_id=hr_rule,
                        status_kind=status_kind,
                        req_rev=req_rev_int,
                        from_fresh_snapshot=resume_fresh,
                    )
                elif req_status_upper in _NON_RESOLVED_TERMINAL_REQUEST_STATUSES:
                    _reconcile_human_request(
                        request_id=rid,
                        rule_id=hr_rule,
                        status_kind=req_status_upper,
                        req_rev=req_rev_int,
                        resolved_fact_id=inner_req["resolvedFactId"].strip() if isinstance(inner_req.get("resolvedFactId"), str) and inner_req["resolvedFactId"].strip() else None,
                        from_fresh_snapshot=resume_fresh,
                    )
                elif entry.get("resolved") is True and isinstance(inner_req.get("resolvedFactId"), str) and inner_req["resolvedFactId"].strip():
                    safe_resume_ans = ""
                    if isinstance(entry.get("answer"), str):
                        safe_resume_ans = entry["answer"]
                    elif latest_ans and latest_ans.get("doesNotKnow") is not True and isinstance(latest_ans.get("answer"), str):
                        safe_resume_ans = latest_ans["answer"]
                    elif isinstance(inner_req.get("answer"), str):
                        safe_resume_ans = inner_req["answer"]
                    has_proj = bool(safe_resume_ans.strip() or answers or "criterionIds" in inner_req)
                    _reconcile_human_request(
                        request_id=rid,
                        rule_id=hr_rule,
                        status_kind="RESOLVED",
                        req_rev=req_rev_int,
                        resolved_fact_id=inner_req["resolvedFactId"].strip(),
                        answer_text=safe_resume_ans,
                        case_rev=explicit_case_rev,
                        from_fresh_snapshot=resume_fresh,
                        criterion_ids=hr_criteria,
                        from_direct_resolution=bool(safe_resume_ans.strip() and explicit_case_rev is not None),
                        has_request_projection=has_proj,
                    )
            if payload.get("nextOffset") is not None:
                unresolved_bucket.add(f"UNFINISHED_PAGINATION:{tool_name}:nextOffset={payload['nextOffset']}")

        if tool_name in {"get_rule_decision", "submit_rule_decision"}:
            dec = payload.get("decision") if isinstance(payload.get("decision"), Mapping) else payload
            rid = str(dec.get("assessmentRuleId") or payload.get("assessmentRuleId") or "").strip()
            drev = dec.get("decisionRevision") if dec.get("decisionRevision") is not None else payload.get("decisionRevision")
            res_state = str(payload.get("resolutionState") or dec.get("status") or dec.get("state") or "").upper()
            if rid:
                rules_bucket.add(rid)
            if res_state in _INVALIDATED_STATES:
                stale_bucket.add(f"DECISION_{res_state}:{rid}:rev={drev}")
                contradictions_bucket.add(f"REVISION_{res_state}:{rid}:rev={drev}")

    def _inspect_prior_summary_ledger(summary_text: str) -> None:
        """Business purpose: Rehydrate structured ledger pointers from a prior compacted summary without promoting prose.

        Business rules:
        - Reads ONLY lines inside `<preserved_pinned_context>...</preserved_pinned_context>` so unverified summary prose never gains authority.

        Execution flow:
        1. Extract `<preserved_pinned_context>` block when present.
        2. Route labeled lines back into their bounded ledger buckets without removing newer authoritative reconciliations.

        Failure cases:
        - Absent or empty preserved block performs a clean no-op.

        Side effects:
        - Updates ledger buckets with carried-forward pointer entries.
        """
        body = _extract_preserved_block_body(summary_text)
        if not body:
            return
        _scan_pinned_scope_block(
            summary_text,
            expected_assessment=expected_assessment,
            expected_tenant=expected_tenant,
            foreign_bucket=foreign_contamination,
        )
        label_to_bucket = {
            "PINNED_SCOPE": pinned_bucket,
            "RULE_IDS": rules_bucket,
            "LEGAL_CITATIONS": citations_bucket,
            "LEGAL_EXCEPTIONS": exceptions_bucket,
            "VERIFIED_EVIDENCE": evidence_bucket,
            "ACCEPTED_CASE_FACTS": case_facts_bucket,
            "CONFIRMED_HITL_FACTS_DO_NOT_REASK": hitl_bucket,
            "UNRESOLVED_AND_OPEN": unresolved_bucket,
            "CONTRADICTIONS_AND_INVALIDATIONS": contradictions_bucket,
            "STALE_AND_INVALIDATED": stale_bucket,
            "SCRATCH_AND_OFFLOAD_PATHS": scratch_bucket,
            "OFFLOAD_HISTORY_PATH": scratch_bucket,
        }
        buckets_by_cat = {
            b.category: b
            for b in (
                pinned_bucket,
                rules_bucket,
                citations_bucket,
                exceptions_bucket,
                evidence_bucket,
                case_facts_bucket,
                hitl_bucket,
                unresolved_bucket,
                contradictions_bucket,
                stale_bucket,
                scratch_bucket,
            )
        }
        overflow_pattern = re.compile(
            r"([A-Z0-9_]+)\(total=(\d+),inline=(\d+),overflowed=(\d+),keys=\[(.*?)\],tool=((?:[^()]|\([^)]*\))*)\)"
        )
        pending_overflow_json: dict[str, Any] = {}
        for line in body.splitlines():
            stripped = line.strip()
            if not stripped.startswith("- ") or ":" not in stripped:
                continue
            label, raw_vals = stripped[2:].split(":", 1)
            label = label.strip()
            if label == "INVALIDATION_STATE_JSON":
                try:
                    inv_state = json.loads(raw_vals.strip())
                    if isinstance(inv_state, Mapping):
                        for fid in inv_state.get("invalidatedFactIds") or []:
                            if isinstance(fid, str) and fid.strip():
                                invalidated_fact_ids.add(fid.strip())
                        for fid, finfo in (inv_state.get("factStateById") or {}).items():
                            if isinstance(fid, str) and isinstance(finfo, Mapping):
                                fact_state_by_id[fid] = dict(finfo)
                        for eid in inv_state.get("invalidatedEvidenceIds") or []:
                            if isinstance(eid, str) and eid.strip():
                                invalidated_evidence_ids.add(eid.strip())
                        for eid, einfo in (inv_state.get("evidenceStateById") or {}).items():
                            if isinstance(eid, str) and isinstance(einfo, Mapping):
                                evidence_state_by_id[eid] = dict(einfo)
                        for skey, sinfo in (inv_state.get("requestRevisions") or {}).items():
                            if isinstance(skey, str) and isinstance(sinfo, Mapping):
                                request_revisions[skey] = dict(sinfo)
                        omitted_raw = inv_state.get("omittedCounts")
                        if isinstance(omitted_raw, Mapping):
                            for ok_k in ("facts", "evidence", "requests"):
                                val = int(omitted_raw.get(ok_k) or 0)
                                if val > prior_reconciliation_omitted[ok_k]:
                                    prior_reconciliation_omitted[ok_k] = val
                        if inv_state.get("overflowed") is True:
                            if not any(prior_reconciliation_omitted.values()):
                                prior_reconciliation_omitted["facts"] = max(prior_reconciliation_omitted["facts"], 1)
                            unresolved_bucket.add(
                                "RECONCILIATION_STATE_OVERFLOW:"
                                f"omitted={prior_reconciliation_omitted['facts']}/{prior_reconciliation_omitted['evidence']}/{prior_reconciliation_omitted['requests']}:"
                                + _collection_recovery_hint("facts")
                            )
                except Exception:
                    unresolved_bucket.add(f"LEGACY_FRAGMENT_RE_READ_REQUIRED:INVALIDATION_STATE:{_collection_recovery_hint('facts')}")
                continue
            if label == "OVERFLOW_RECOVERY_JSON":
                try:
                    parsed_ov = json.loads(raw_vals.strip())
                    if isinstance(parsed_ov, Mapping):
                        pending_overflow_json = dict(parsed_ov)
                except Exception:
                    unresolved_bucket.add(f"LEGACY_FRAGMENT_RE_READ_REQUIRED:OVERFLOW_RECOVERY:{_collection_recovery_hint('evidence')}")
                continue
            if label == "OVERFLOW_RECOVERY":
                if not pending_overflow_json:
                    for om in overflow_pattern.finditer(raw_vals):
                        target_bucket = buckets_by_cat.get(om.group(1))
                        if target_bucket is None:
                            continue
                        raw_keys = [
                            part.strip()
                            for part in om.group(5).split(",")
                            if part.strip() and not re.match(r"^\+\d+more$", part.strip())
                        ]
                        target_bucket.record_carried_overflow(
                            overflowed_keys=raw_keys,
                            overflowed_count=int(om.group(4)),
                        )
                continue
            bucket = label_to_bucket.get(label)
            if bucket is None:
                continue
            decoded_items, had_ambiguous = _decode_ledger_line_items(label, raw_vals)
            for item in decoded_items:
                if label == "STALE_AND_INVALIDATED":
                    if item.startswith("STALE_FACT:"):
                        parts = item.split(":")
                        if len(parts) >= 2 and parts[1].strip():
                            invalidated_fact_ids.add(parts[1].strip())
                    elif item.startswith("STALE_EVIDENCE:"):
                        parts = item.split(":")
                        if len(parts) >= 2 and parts[1].strip():
                            invalidated_evidence_ids.add(parts[1].strip())
                elif label == "CONFIRMED_HITL_FACTS_DO_NOT_REASK":
                    fid_m = _FACT_ID_RE.match(item)
                    if fid_m and fid_m.group(0) in invalidated_fact_ids:
                        continue
                elif label == "VERIFIED_EVIDENCE":
                    eid_m = _EVIDENCE_ID_RE.match(item)
                    if eid_m and eid_m.group(0) in invalidated_evidence_ids:
                        continue
                elif label == "ACCEPTED_CASE_FACTS":
                    fid_m = _FACT_ID_RE.match(item)
                    if fid_m and fid_m.group(0) in invalidated_fact_ids:
                        continue
                    if fid_m and "HUMAN_CONFIRMED" in item and "INCOMPLETE_MUST_RE_READ" not in item:
                        hfid = fid_m.group(0)
                        prev_st = str((fact_state_by_id.get(hfid) or {}).get("state") or "").upper()
                        rev_m = re.search(r"::rev=(\d+)::", item)
                        val_m = re.search(r"sha256=[0-9a-f]{64}:\s*(.+)$", item, flags=re.DOTALL)
                        if rev_m and val_m and prev_st not in {"DEMOTED", "CONFLICT", *_INVALIDATED_STATES}:
                            projected_facts_by_id[hfid] = {
                                "factId": hfid,
                                "caseRevision": int(rev_m.group(1)),
                                "kind": "HUMAN_CONFIRMATION",
                                "state": "ACTIVE",
                                "authority": "HUMAN_CONFIRMED",
                                "statement": val_m.group(1).strip(),
                                "evidenceIds": [],
                                "fromFreshSnapshot": False,
                                "retainedBaseline": hfid in fact_state_by_id,
                            }
                bucket.add(item)
            if had_ambiguous:
                unresolved_bucket.add(f"LEGACY_FRAGMENT_RE_READ_REQUIRED:{label}:{bucket.recovery_tool}")
        for cat, ov_info in pending_overflow_json.items():
            target_bucket = buckets_by_cat.get(cat)
            if target_bucket is not None and isinstance(ov_info, Mapping):
                target_bucket.record_carried_overflow(
                    overflowed_keys=[str(k) for k in (ov_info.get("overflowedKeys") or [])],
                    overflowed_count=int(ov_info.get("overflowedCount") or 0),
                )
        for fid in invalidated_fact_ids:
            hitl_bucket.remove_where(lambda item, _fid=fid: item.startswith(f"{_fid}::") or f"factId={_fid}" in item)
            case_facts_bucket.remove_where(lambda item, _fid=fid: item.startswith(f"{_fid}[") or item.startswith(f"{_fid}::"))
        for eid in invalidated_evidence_ids:
            evidence_bucket.remove_where(
                lambda item, _eid=eid: item == _eid
                or item.startswith(f"{_eid}@")
                or item.startswith(f"{_eid}[")
                or item.startswith(f"{_eid}::")
            )

    for msg in messages:
        role, explicit_name, tool_call_id, msg_status, extra_kwargs = _message_kind_and_meta(msg)
        if role in {"ai", "assistant"}:
            tool_calls = msg.get("tool_calls") if isinstance(msg, Mapping) else getattr(msg, "tool_calls", None)
            if isinstance(tool_calls, Sequence):
                for tc in tool_calls:
                    if isinstance(tc, Mapping) and tc.get("id") and tc.get("name"):
                        args = tc.get("args") if isinstance(tc.get("args"), Mapping) else {}
                        tool_calls_by_id[str(tc["id"])] = (str(tc["name"]), dict(args))

        is_summary_msg = role in {"human", "user"} and extra_kwargs.get("lc_source") == "summarization"
        fragments = _message_text_fragments(msg)

        for text in fragments:
            for spath in _SCRATCH_PATH_RE.findall(text):
                scratch_bucket.add(spath)

        if is_summary_msg:
            seen_prior_summary = True
            for text in fragments:
                _inspect_prior_summary_ledger(text)
            continue

        if role == "tool":
            resolved_name = explicit_name
            call_args: dict[str, Any] = {}
            if tool_call_id and tool_call_id in tool_calls_by_id:
                paired_name, call_args = tool_calls_by_id[tool_call_id]
                resolved_name = resolved_name or paired_name

            if msg_status == "error":
                for text in fragments:
                    _record_non_authoritative_text_clues(text, f"error:{resolved_name or 'tool'}", leads_bucket, rejected_bucket)
                unresolved_bucket.add_priority(f"TOOL_ERROR:{resolved_name or 'tool'}:ERROR_STATUS")
                continue

            if not resolved_name or resolved_name not in _AUTHORITATIVE_ROOT_API_TOOLS:
                for text in fragments:
                    _record_non_authoritative_text_clues(text, f"untrusted_tool:{resolved_name or 'unknown'}", leads_bucket, rejected_bucket)
                continue

            for text in fragments:
                # Historical checkpoints may predate the receipt. A clipped preview
                # is never a complete accepted JSON payload, even if it embeds JSON.
                if text.startswith(_NATIVE_EVICTION_PREFIX):
                    unresolved_bucket.add(f"AUTHORITATIVE_RESULT_RE_READ_REQUIRED:{resolved_name}:{tool_call_id or ''}")
                    continue
                payloads = _walk_json_payloads(text)
                if not payloads:
                    _record_non_authoritative_text_clues(text, f"non_json:{resolved_name}", leads_bucket, rejected_bucket)
                    continue
                for payload in payloads:
                    if not isinstance(payload, Mapping):
                        continue
                    if payload.get("ok") is False:
                        code = payload.get("code") or "REJECTED"
                        if code in {"CONTEXT_SNAPSHOT_STALE", "COVERAGE_SNAPSHOT_STALE"}:
                            stale_tok = str(call_args.get("snapshot_token") or "")
                            # The rejection itself names the current server-computed snapshot.
                            current_tok = str(payload.get("snapshotToken") or "")
                            if seen_prior_summary and current_tok and current_tok not in invalidated_snapshots:
                                post_summary_fresh_tokens.add(current_tok)
                            if stale_tok:
                                invalidated_snapshots.add(stale_tok)
                                post_summary_fresh_tokens.discard(stale_tok)
                                for k in [dk for dk in detail_fragments if dk[0] == stale_tok]:
                                    detail_fragments.pop(k, None)
                                for k in [mk for mk in snapshot_identity_map if mk[0] == stale_tok]:
                                    snapshot_identity_map.pop(k, None)
                                for k in [pk for pk in partial_detail_objects if pk[0] == stale_tok]:
                                    partial_detail_objects.pop(k, None)
                                for k in [ek for ek in expected_detail_keys if ek[0] == stale_tok]:
                                    expected_detail_keys.pop(k, None)
                            unresolved_bucket.add(f"STALE_SNAPSHOT:{resolved_name}:{code}:{_collection_recovery_hint('facts')}")
                        unresolved_bucket.add_priority(f"TOOL_ERROR:{resolved_name}:{code}")
                        _record_non_authoritative_text_clues(text, f"rejected:{resolved_name}:{code}", leads_bucket, rejected_bucket)
                        continue
                    if payload.get("ok") is not True:
                        _record_non_authoritative_text_clues(text, f"unconfirmed:{resolved_name}", leads_bucket, rejected_bucket)
                        continue
                    _inspect_authoritative_payload(resolved_name, payload, call_args)
            continue

        # AI or regular human messages cannot mint accepted evidence/HITL/citations.
        for text in fragments:
            _record_non_authoritative_text_clues(text, role, leads_bucket, rejected_bucket)
            for token in ("NOT_ESTABLISHED", "ASSESSMENT_REVISION_STALE", "CASE_REVISION_STALE", "COVERAGE_SNAPSHOT_STALE"):
                if token in text:
                    unresolved_bucket.add(token)

    buckets = (
        pinned_bucket,
        rules_bucket,
        citations_bucket,
        exceptions_bucket,
        evidence_bucket,
        case_facts_bucket,
        hitl_bucket,
        unresolved_bucket,
        contradictions_bucket,
        stale_bucket,
        scratch_bucket,
    )
    bounded_invalidation = _bound_reconciliation_state(
        invalidated_fact_ids=invalidated_fact_ids,
        fact_state_by_id=fact_state_by_id,
        invalidated_evidence_ids=invalidated_evidence_ids,
        evidence_state_by_id=evidence_state_by_id,
        request_revisions=request_revisions,
        prior_omitted_counts=prior_reconciliation_omitted,
        max_entries=recon_entry_cap,
        max_bytes=max_reconciliation_bytes,
    )
    if bounded_invalidation.get("overflowed"):
        om = bounded_invalidation["omittedCounts"]
        unresolved_bucket.add_priority(
            f"RECONCILIATION_STATE_OVERFLOW:omitted={om['facts']}/{om['evidence']}/{om['requests']}:"
            + _collection_recovery_hint("facts")
        )
    overflow_state = {
        b.category: b.overflow_metadata()
        for b in buckets
        if b.overflow_metadata()["truncated"]
    }
    requires_recovery = (
        bool(overflow_state)
        or bool(bounded_invalidation.get("overflowed"))
        or any(
            marker in item
            for item in [*exceptions_bucket.inline, *hitl_bucket.inline, *unresolved_bucket.inline]
            for marker in (
                "INCOMPLETE_MUST_RE_READ",
                "UNFINISHED_PAGINATION",
                "INCOMPLETE_DETAIL_READ",
                "RECONCILIATION_STATE_OVERFLOW",
                "UNVERIFIED_POST_OVERFLOW_REPLAY",
                "MISSING_FACT_REVISION",
                "MISSING_REQUEST_REVISION",
                "PENDING_FACT_VERIFICATION",
                "UNVERIFIED_REQUEST_BINDING",
                "AUTHORITATIVE_RESULT_RE_READ_REQUIRED",
            )
        )
    )

    return {
        "pinnedScope": pinned_bucket.inline,
        "ruleIds": rules_bucket.inline,
        "legalCitations": citations_bucket.inline,
        "legalExceptions": exceptions_bucket.inline,
        "verifiedEvidence": evidence_bucket.inline,
        "acceptedCaseFacts": case_facts_bucket.inline,
        "confirmedHitlFacts": hitl_bucket.inline,
        "unresolvedAndOpen": unresolved_bucket.inline,
        "contradictions": contradictions_bucket.inline,
        "staleAndInvalidated": stale_bucket.inline,
        "scratchPaths": scratch_bucket.inline,
        "nonAuthoritativeLeads": leads_bucket.inline,
        "rejectedOrUntrusted": rejected_bucket.inline,
        "foreignContamination": foreign_contamination,
        "structuredBindings": {
            "citations": list(structured_citations.values()),
            "confirmedHitl": list(structured_hitl.values()),
        },
        "invalidationState": bounded_invalidation,
        "resolvedDetailValues": [
            {"snapshotToken": k[0], "collection": k[1], "index": k[2], "pointer": k[3], "value": v}
            for k, v in resolved_detail_values.items()
        ],
        "overflowState": overflow_state,
        "requiresRecovery": requires_recovery,
    }


def _re_read_pointers_for_role(role: str) -> str:
    """Business purpose: Return role-scoped authoritative source fetch pointers, used only when the summary lacks an item, without granting write or root tools to researchers.

    Business rules:
    - Assessment Root fetches a missing item via governed context, rule, and legal-source APIs.
    - Repository Researcher receives only read-only repository lookup pointers.

    Execution flow:
    1. Normalize role name and return matching pointer guidance.

    Failure cases:
    - Unrecognized roles receive neutral repository read guidance.

    Side effects:
    - Pure string lookup.
    """
    if normalize_working_context_role(role) == ROLE_ASSESSMENT_ROOT:
        return "get_assessment_context -> get_assessment_context_page -> get_assessment_context_detail -> get_assessment_rule -> read_legal_source"
    return "read_file -> search_code_text -> trace_call_path (candidate leads only; Root owns verification)"


def validate_pre_summarization_scope(
    messages: Sequence[Any],
    *,
    required_pins: Mapping[str, str] | None = None,
    max_inline_items: int = _MAX_INLINE_ITEMS_DEFAULT,
    max_reconciliation_entries: int | None = None,
    max_reconciliation_bytes: int = _MAX_RECONCILIATION_BYTES_DEFAULT,
) -> dict[str, Any]:
    """Business purpose: Validate authoritative message scope before invoking any summarization model call.

    Business rules:
    - Executes deterministic classification and authoritative scope validation prior to LLM summary generation so foreign records abort with zero summary inference calls.
    - Ignores benign code examples or prose literals outside authoritative payloads and `<preserved_pinned_context>` `PINNED_SCOPE` blocks.

    Execution flow:
    1. Run `classify_critical_legal_evidence_context` across `messages` with `required_pins`.
    2. Raise `AssertionError` immediately if any `foreignContamination` is detected.
    3. Return the classified working-context summary dictionary for downstream preservation.

    Failure cases:
    - Any authoritative cross-assessment or cross-tenant contamination raises `AssertionError`.

    Side effects:
    - Read-only validation; performs no model calls or I/O.
    """
    classified = classify_critical_legal_evidence_context(
        messages,
        required_pins=required_pins,
        max_inline_items=max_inline_items,
        max_reconciliation_entries=max_reconciliation_entries,
        max_reconciliation_bytes=max_reconciliation_bytes,
    )
    if classified["foreignContamination"]:
        raise AssertionError(
            "Cross-assessment or cross-tenant contamination detected before summarization: "
            + ", ".join(classified["foreignContamination"])
        )
    return classified


def research_gap_digest(
    brief: str, *, pinned_criteria: Mapping[str, Mapping[str, Any]] | None = None,
) -> str | None:
    """Business purpose: Identify a delegated source check independently of expected verdict wording.
    Business rules:
    - The selected rule IDs, criterion and source branch define the investigation.
    - Source branches remain case-sensitive because pinned repository paths can differ by case.
    - When pinned criteria are loaded, the brief must name one of their IDs and a possible verdict impact.
    Execution flow:
    1. Parse the labeled brief, normalize its identity fields and hash them.
    Failure cases:
    - Incomplete or unlabeled briefs have no structured identity.
    Side effects:
    - Pure normalization; grants no research or evidence authority.
    """
    header, separator, body = " ".join(brief.split()).partition(": ")
    if not separator or not header.startswith("Follow up "):
        return None
    fields = re.fullmatch(
        r"criterion\s*=\s*(\S.*?);\s*branch\s*=\s*(\S.*?);\s*impact\s*=\s*(\S.*)", body,
    )
    if fields is None:
        return None
    # Rewording the expected verdict cannot reopen a completed source check.
    rules = sorted(rule.strip() for rule in header.removeprefix("Follow up ").split(","))
    criterion, branch, impact = (part.strip() for part in fields.groups())
    known = [pinned_criteria[rule] for rule in rules if pinned_criteria and rule in pinned_criteria]
    # Reject repository-wide requests and imagined criteria before invoking a researcher.
    if branch in {".", "/", "*", "**"} or (known and (
        any(criterion not in criteria for criteria in known)
        or not re.search(r"\b(?:MET|NOT_MET|NOT_DETERMINED|APPLICABLE|NOT_APPLICABLE|COMPLIANT|NON_COMPLIANT)\b",
                         impact, flags=re.IGNORECASE)
    )):
        return None
    identity = [rules, criterion.casefold(), branch]
    return hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()


def root_research_checkpoint(messages: Sequence[Any], audit_id: str) -> tuple[bool, set[str]]:
    """Business purpose: Recover Root triage and completed researcher questions for one audit.
    Business rules:
    - Only native successful tool receipts or runtime-authored preserved ledgers are eligible.
    - Structured gap digests prevent repeated source checks; legacy brief digests confer no decision or evidence authority.
    Execution flow:
    1. Walk recent messages, retain scoped triage and at most 64 completed question digests.
    Failure cases:
    - Foreign or malformed receipts and summaries are ignored.
    Side effects:
    - Reads graph messages only; no repository or API writes.
    """
    traced = False
    completed: set[str] = set()
    for message in reversed(messages):
        if isinstance(message, ToolMessage) and message.status == "success" and isinstance(message.artifact, Mapping):
            artifact = message.artifact
            traced |= artifact.get("lcsp_root_trace_audit_request_id") == audit_id
            if message.name == "task" and artifact.get("lcsp_research_audit_request_id") == audit_id:
                brief = artifact.get("lcsp_research_brief")
                if isinstance(brief, str) and brief.strip() and len(completed) < 64:
                    # Use structured identity when available, retaining old-format receipts.
                    completed.add(research_gap_digest(brief) or hashlib.sha256(
                        " ".join(brief.split()).casefold().encode()
                    ).hexdigest())
        elif isinstance(message, HumanMessage) and message.additional_kwargs.get("lc_source") == "summarization":
            for line in (_extract_preserved_block_body(message.text) or "").splitlines():
                if not line.startswith("- ROOT_RESEARCH_CHECKPOINT: "):
                    continue
                try:
                    record = json.loads(line.partition(": ")[2])
                except ValueError:
                    continue
                if not isinstance(record, dict) or record.get("auditRequestId") != audit_id:
                    continue
                traced |= record.get("traced") is True
                digests = record.get("completed")
                if isinstance(digests, list):
                    completed.update(
                        value for value in digests[:64 - len(completed)]
                        if isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value)
                    )
    return traced, completed


def preserve_critical_context_in_summary(
    summary_text: str,
    messages_to_summarize: Sequence[Any],
    *,
    required_pins: Mapping[str, str] | None = None,
    offload_file_path: str | None = None,
    role: str = ROLE_ASSESSMENT_ROOT,
    max_inline_items: int = _MAX_INLINE_ITEMS_DEFAULT,
    max_reconciliation_entries: int | None = None,
    max_reconciliation_bytes: int = _MAX_RECONCILIATION_BYTES_DEFAULT,
) -> str:
    """Business purpose: Guarantee that compaction summaries preserve an independent lossless structured ledger of critical legal, evidence, HITL, invalidation, and recovery pointers without promoting prose to evidence.

    Business rules:
    - Extracts critical context from `messages_to_summarize` using authority-aware provenance before token trimming can drop earlier or middle turns.
    - Serializes every non-empty ledger category inside `<preserved_pinned_context>` as single-line JSON arrays via `_encode_ledger_json` (`ensure_ascii=False`, `<`/`>` escaped) regardless of whether the model echoed items in prose.
    - Never suppresses ledger items on prose substring hits, never drops critical items silently beyond `max_inline_items`, and carries explicit `OVERFLOW_RECOVERY`, `OVERFLOW_RECOVERY_JSON`, and `INVALIDATION_STATE_JSON` across compactions.
    - Strips superseded `<preserved_pinned_context>` blocks before emitting one reconciled block so repeated compactions remain bounded.
    - Preserves only audit-matched scratch pointers for completed researcher reports as candidate data.
    - Fails closed if foreign assessment or tenant identifiers appear in authoritative records or `<preserved_pinned_context>` `PINNED_SCOPE`.

    Execution flow:
    1. Validate any `<preserved_pinned_context>` `PINNED_SCOPE` entries inside `summary_text` against `required_pins`.
    2. Run `validate_pre_summarization_scope` across `messages_to_summarize` and fail closed on authoritative scope contamination.
    3. Strip nested prior `<preserved_pinned_context>` and duplicate authority markers from `summary_text`.
    4. Emit all non-empty categorized ledger lines as JSON arrays alongside overflow recovery, invalidation state, `OFFLOAD_HISTORY_PATH`, and role-appropriate re-read pointers.

    Failure cases:
    - Cross-assessment or cross-tenant contamination in authoritative context or `PINNED_SCOPE` raises `AssertionError`.

    Side effects:
    - Pure string transformation; performs no I/O or model calls.
    """
    expected_assessment = (
        (required_pins or {}).get("assessmentId")
        or (required_pins or {}).get("assessment_id")
    )
    expected_tenant = (
        (required_pins or {}).get("tenantId")
        or (required_pins or {}).get("tenant_id")
        or (required_pins or {}).get("workspaceId")
        or (required_pins or {}).get("ownerId")
    )
    summary_contamination: list[str] = []
    _scan_pinned_scope_block(
        summary_text or "",
        expected_assessment=expected_assessment,
        expected_tenant=expected_tenant,
        foreign_bucket=summary_contamination,
    )
    if summary_contamination:
        raise AssertionError(
            "Cross-assessment or cross-tenant contamination injected into summary PINNED_SCOPE: "
            + ", ".join(summary_contamination)
        )

    # Keep audit-scoped research pointers out of the general scratch-path
    # collector. The original messages are still used for scoped recovery below.
    classification_messages = [
        message.model_copy(update={"content": re.sub(
            r"(?m)^- RESEARCH_CANDIDATE_REPORT_PATHS: .*\n?", "", message.text)})
        if isinstance(message, HumanMessage) and message.additional_kwargs.get("lc_source") == "summarization"
        and "- RESEARCH_CANDIDATE_REPORT_PATHS: " in message.text else message
        for message in messages_to_summarize
    ]
    classified = validate_pre_summarization_scope(
        classification_messages,
        required_pins=required_pins,
        max_inline_items=max_inline_items,
        max_reconciliation_entries=max_reconciliation_entries,
        max_reconciliation_bytes=max_reconciliation_bytes,
    )

    stripped_summary = re.sub(
        r"\s*<preserved_pinned_context>.*?</preserved_pinned_context>\s*",
        "\n",
        summary_text or "",
        flags=re.DOTALL,
    )
    for marker in (SUMMARY_NON_PROMOTION_MARKER, *_LEGACY_SUMMARY_NON_PROMOTION_MARKERS):
        stripped_summary = stripped_summary.replace(marker, "")
    stripped_summary = stripped_summary.strip()
    base = stripped_summary or "No summary text generated."

    lines: list[str] = [SUMMARY_NON_PROMOTION_MARKER]
    section_map = (
        ("PINNED_SCOPE", classified["pinnedScope"]),
        ("RULE_IDS", classified["ruleIds"]),
        ("LEGAL_CITATIONS", classified["legalCitations"]),
        ("LEGAL_EXCEPTIONS", classified["legalExceptions"]),
        ("VERIFIED_EVIDENCE", classified["verifiedEvidence"]),
        ("ACCEPTED_CASE_FACTS", classified["acceptedCaseFacts"]),
        ("CONFIRMED_HITL_FACTS_DO_NOT_REASK", classified["confirmedHitlFacts"]),
        ("UNRESOLVED_AND_OPEN", classified["unresolvedAndOpen"]),
        ("CONTRADICTIONS_AND_INVALIDATIONS", classified["contradictions"]),
        ("STALE_AND_INVALIDATED", classified["staleAndInvalidated"]),
        ("SCRATCH_AND_OFFLOAD_PATHS", classified["scratchPaths"]),
    )
    ledger_lines: list[str] = []
    for label, values in section_map:
        cleaned_values = [
            str(item).replace("\r\n", "\n").replace("\r", "\n").strip()
            for item in (values or ())
            if str(item).strip()
        ]
        if cleaned_values:
            ledger_lines.append(f"- {label}: {_encode_ledger_json(cleaned_values)}")

    # Rewrite only bounded report pointers originating from trusted task metadata.
    # Their scratch contents remain leads and cannot enter the evidence ledger.
    audit_id = (required_pins or {}).get("auditRequestId")
    report_paths: dict[str, None] = {}
    if audit_id:
        for message in reversed(messages_to_summarize):
            if isinstance(message, HumanMessage) and message.additional_kwargs.get("lc_source") == "summarization":
                block = _extract_preserved_block_body(message.text)
                for line in (block or "").splitlines():
                    if not line.startswith("- RESEARCH_CANDIDATE_REPORT_PATHS: "):
                        continue
                    try:
                        saved = json.loads(line.partition(": ")[2])
                    except ValueError:
                        continue
                    if not isinstance(saved, dict) or saved.get("auditRequestId") != audit_id:
                        continue
                    paths = saved.get("paths")
                    if not isinstance(paths, list):
                        continue
                    for path in paths[:4]:
                        if isinstance(path, str) and re.fullmatch(r"/\.lcsp/agent/research/[A-Za-z0-9_-]{1,120}\.md", path):
                            report_paths[path] = None
                if len(report_paths) >= 4:
                    break
            elif (isinstance(message, ToolMessage) and message.name == "task" and message.status == "success"
                  and isinstance(message.artifact, Mapping)
                  and message.artifact.get("lcsp_research_audit_request_id") == audit_id):
                path = message.artifact.get("lcsp_research_report_path")
                expected_name = re.sub(r"[^A-Za-z0-9_-]", "_", message.tool_call_id)[:120]
                if path == f"/.lcsp/agent/research/{expected_name}.md":
                    report_paths[path] = None
                    if len(report_paths) >= 4:
                        break
    if audit_id:
        # Preserve only scope and digests, never source prose or researcher conclusions.
        traced, completed = root_research_checkpoint(messages_to_summarize, audit_id)
        if traced or completed:
            research = {"auditRequestId": audit_id, "traced": traced, "completed": sorted(completed)}
            ledger_lines.append(f"- ROOT_RESEARCH_CHECKPOINT: {_encode_ledger_json(research)}")
    if report_paths:
        ledger_lines.append(
            f"- RESEARCH_CANDIDATE_REPORT_PATHS: {_encode_ledger_json({'auditRequestId': audit_id, 'paths': list(report_paths)[:4]})}"
        )

    invalidation_state = classified.get("invalidationState") or {}
    if (
        invalidation_state.get("invalidatedFactIds")
        or invalidation_state.get("invalidatedEvidenceIds")
        or invalidation_state.get("requestRevisions")
        or invalidation_state.get("factStateById")
        or invalidation_state.get("evidenceStateById")
        or invalidation_state.get("overflowed")
    ):
        ledger_lines.append(f"- INVALIDATION_STATE_JSON: {_encode_ledger_json(invalidation_state)}")

    overflow_state = classified.get("overflowState") or {}
    if overflow_state:
        ledger_lines.append(f"- OVERFLOW_RECOVERY_JSON: {_encode_ledger_json(overflow_state)}")
        overflow_notes = [
            (
                f"{cat}(total={info['totalCount']},inline={info['inlineCount']},"
                f"overflowed={info['overflowedCount']},keys=[{','.join(info['overflowedKeys'][:20])}"
                + (
                    f",+{len(info['overflowedKeys']) - 20 + info['unlistedRemainderCount']}more"
                    if (len(info["overflowedKeys"]) > 20 or info["unlistedRemainderCount"])
                    else ""
                )
                + f"],tool={info['recoveryTool']})"
            )
            for cat, info in overflow_state.items()
        ]
        ledger_lines.append("- OVERFLOW_RECOVERY: " + "; ".join(overflow_notes))

    if offload_file_path and offload_file_path.strip():
        ledger_lines.append(f"- OFFLOAD_HISTORY_PATH: {_encode_ledger_json([offload_file_path.strip()])}")

    if ledger_lines:
        lines.append("<preserved_pinned_context>")
        lines.extend(ledger_lines)
        lines.append(f"- FETCH_POINTERS_IF_MISSING: {_re_read_pointers_for_role(role)}")
        lines.append("</preserved_pinned_context>")

    return base + "\n\n" + "\n".join(lines)


def _extract_raw_json_dicts(segment: str) -> list[dict[str, Any]]:
    """Business purpose: Decode JSON object slices inside a pre-validated tool output segment without failing on surrounding prose.

    Business rules:
    - Ignores `{path, content}` repository file-read wrappers unless explicitly marked `ok: True`.

    Execution flow:
    1. Scan `{` offsets inside `segment` with `json.JSONDecoder.raw_decode`.
    2. Collect decoded mapping objects for downstream scope validation.

    Failure cases:
    - Malformed JSON slices are skipped without raising.

    Side effects:
    - Pure string parsing.
    """
    found: list[dict[str, Any]] = []
    decoder = json.JSONDecoder()
    idx = 0
    while idx < len(segment):
        brace = segment.find("{", idx)
        if brace < 0:
            break
        try:
            obj, end = decoder.raw_decode(segment, brace)
            idx = max(brace + 1, end)
            if isinstance(obj, Mapping):
                if "content" in obj and "path" in obj and obj.get("ok") is not True:
                    continue
                found.append(dict(obj))
        except Exception:
            idx = brace + 1
    return found


def _extract_authoritative_offload_records(text: str) -> list[Any]:
    """Business purpose: Extract structured authoritative JSON records or top-level scope payloads from offloaded conversation markdown while ignoring non-authoritative repository reads and model prose.

    Business rules:
    - Standalone serialized JSON files return `[parsed]` when valid JSON.
    - For Deep Agents XML offload format (`get_buffer_string(..., format="xml")`), correlates `<tool_call name="...">` inside `<message type="ai">` with sequential `<message type="tool">` blocks and accepts only authoritative Root tool names (or unlabelled tool blocks whose payload passes authoritative discriminator checks and lacks non-authoritative markers).
    - Ignores `<message type="human|ai|system">`, `Human:`/`AI:`/`System:` prose blocks, and non-authoritative tool outputs (`read_file`, `search_code_text`, `trace_call_path`, `task`, etc.), preventing repo JSON files containing `ok: true` or `tenantId` from being misclassified as authoritative Root API responses.

    Execution flow:
    1. Parse standalone top-level JSON payloads directly when the whole text is JSON.
    2. If `<message type=...>` blocks are present, process blocks in order, queueing AI `<tool_call name="...">` names onto `<message type="tool">` outputs and filtering out non-authoritative tool names and speakers.
    3. Otherwise fall back to markdown speaker/tool section header scanning and decode JSON objects only from authoritative `Tool`/`ToolMessage` blocks whose payloads pass authoritative provenance checks.

    Failure cases:
    - Malformed JSON snippets inside code examples or tool text are skipped without raising.

    Side effects:
    - Pure read-only inspection.
    """
    stripped = text.strip()
    if stripped.startswith("{") or stripped.startswith("["):
        try:
            return [json.loads(stripped)]
        except Exception:
            pass

    def _keep_candidate_dict(obj: Mapping[str, Any], *, explicit_authoritative_tool: bool) -> bool:
        """Business purpose: Determine whether a decoded JSON mapping from a tool offload segment represents an authoritative Assessment Root record.

        Business rules:
        - Accepts mappings from verified authoritative Root tools immediately when they carry `ok` or scope/domain fields.
        - Requires explicit Root domain/context markers or scope fields when tool attribution is absent so arbitrary repo fixtures are not over-matched.

        Execution flow:
        1. Verify presence of Root context/evidence/fact/request keys or explicit scope keys.
        2. Return boolean eligibility result.

        Failure cases:
        - Returns `False` for empty or non-authoritative mappings.

        Side effects:
        - Pure predicate.
        """
        has_scope = any(k in obj for k in ("assessmentId", "assessment_id", "tenantId", "tenant_id", "workspaceId", "ownerId"))
        has_root_domain_keys = any(
            k in obj
            for k in (
                "contextCollections",
                "snapshotToken",
                "contextSnapshotToken",
                "ruleSetVersionId",
                "repositorySnapshotId",
                "auditRequest",
                "assessmentRules",
                "legalRequirements",
                "openHumanRequestIds",
                "resolvedHumanRequestIds",
                "evidenceId",
                "factId",
                "requestId",
                "decisionId",
                "detailTool",
            )
        )
        if explicit_authoritative_tool:
            return obj.get("ok") is True or has_scope or has_root_domain_keys
        return (obj.get("ok") is True and (has_scope or has_root_domain_keys)) or has_scope

    records: list[Any] = []
    msg_blocks = list(
        re.finditer(
            r'<message\s+type="(?P<mtype>[^"]+)"[^>]*>(?P<body>.*?)</message>',
            text,
            flags=re.DOTALL | re.IGNORECASE,
        )
    )
    if msg_blocks:
        pending_tools: list[str] = []
        non_auth_hint_re = re.compile(
            r"(?:ToolMessage|Tool)\s*\(\s*name\s*=\s*['\"]?([a-zA-Z0-9_:-]+)"
            r"|\bname\s*=\s*['\"]([a-zA-Z0-9_:-]+)['\"]",
            flags=re.IGNORECASE,
        )
        for match in msg_blocks:
            mtype = (match.group("mtype") or "").strip().lower()
            body = match.group("body") or ""
            if mtype == "ai":
                for tc_name in re.findall(r'<tool_call\b[^>]*\bname="([^"]+)"', body):
                    pending_tools.append(tc_name.strip())
                continue
            if mtype not in {"tool", "function"}:
                continue
            tool_name = pending_tools.pop(0) if pending_tools else ""
            if not tool_name:
                hint_match = non_auth_hint_re.search(body[:300])
                if hint_match:
                    tool_name = (hint_match.group(1) or hint_match.group(2) or "").strip()
            if tool_name and tool_name in _NON_AUTHORITATIVE_TOOLS:
                continue
            if tool_name and tool_name not in _AUTHORITATIVE_ROOT_API_TOOLS:
                continue
            explicit_auth = tool_name in _AUTHORITATIVE_ROOT_API_TOOLS
            for obj in _extract_raw_json_dicts(body):
                if _keep_candidate_dict(obj, explicit_authoritative_tool=explicit_auth):
                    records.append(obj)
        return records

    header_re = re.compile(
        r"(?mi)^(?P<speaker>HumanMessage|AIMessage|SystemMessage|ToolMessage|Human|AI|System|Tool|Function)"
        r"(?:\s*\((?P<paren>[^)]*)\)|\s+(?P<attr>name\s*=\s*['\"]?[^:\n]+))?\s*:"
    )
    matches = list(header_re.finditer(text))
    if matches:
        for i, m in enumerate(matches):
            start = m.end()
            end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
            speaker = (m.group("speaker") or "").strip().lower()
            if speaker not in {"tool", "toolmessage", "function"}:
                continue
            meta = f"{m.group('paren') or ''} {m.group('attr') or ''}"
            name_m = re.search(r"(?:name\s*=\s*['\"]?)?([a-zA-Z0-9_:-]+)", meta.strip())
            tool_name = name_m.group(1).strip() if (name_m and meta.strip()) else ""
            if tool_name in _NON_AUTHORITATIVE_TOOLS:
                continue
            if tool_name and tool_name not in _AUTHORITATIVE_ROOT_API_TOOLS:
                continue
            seg = text[start:end]
            explicit_auth = tool_name in _AUTHORITATIVE_ROOT_API_TOOLS
            for obj in _extract_raw_json_dicts(seg):
                if _keep_candidate_dict(obj, explicit_authoritative_tool=explicit_auth):
                    records.append(obj)
        return records

    return records


def validate_offload_history_scope(
    backend: Any,
    file_path: str | None,
    *,
    required_pins: Mapping[str, str] | None = None,
    forbidden_foreign_pins: Sequence[str] | None = None,
    require_readable: bool = False,
) -> bool:
    """Business purpose: Reject offloaded conversation history reads containing cross-assessment or cross-tenant records or invalid unreadable paths.

    Business rules:
    - Rejects path traversal (`..` segments, backslashes, NUL bytes) and foreign identifiers in offload paths.
    - When `require_readable=True`, missing or unreadable offload files fail closed instead of succeeding silently.
    - Scans `<preserved_pinned_context>` `PINNED_SCOPE` blocks and authoritative/scope JSON payloads inside offloaded history while tolerating benign repository source literals.

    Execution flow:
    1. Validate `file_path` syntax and path-level pin isolation.
    2. Download offloaded history bytes via `backend.download_files`, enforcing readability when `require_readable=True`.
    3. Scan `PINNED_SCOPE` headers and extracted authoritative JSON payloads against `required_pins` and `forbidden_foreign_pins`.

    Failure cases:
    - Path traversal, cross-scope authoritative contamination, or missing/unreadable offload files when `require_readable=True` raise `AssertionError`.

    Side effects:
    - Read-only backend download check.
    """
    if not file_path:
        if require_readable:
            raise AssertionError("Offload history file_path is required for checkpoint resume verification")
        return True
    if not isinstance(file_path, str) or "\x00" in file_path or "\\" in file_path or ".." in file_path.split("/"):
        raise AssertionError(f"Invalid or traversal offload history path rejected: {file_path!r}")
    expected_assessment = (
        (required_pins or {}).get("assessmentId")
        or (required_pins or {}).get("assessment_id")
    )
    expected_tenant = (
        (required_pins or {}).get("tenantId")
        or (required_pins or {}).get("tenant_id")
        or (required_pins or {}).get("workspaceId")
        or (required_pins or {}).get("ownerId")
    )
    if expected_assessment:
        for m in re.finditer(r"assessment(?:Id|_id)?=([A-Za-z0-9][A-Za-z0-9_-]{2,})", file_path):
            if m.group(1) != expected_assessment:
                raise AssertionError(f"Foreign assessment identifier {m.group(1)!r} in offload path {file_path!r}")
    if forbidden_foreign_pins:
        for foreign_val in forbidden_foreign_pins:
            if foreign_val and foreign_val in file_path:
                raise AssertionError(f"foreign identifier {foreign_val!r} in offload path {file_path!r}")
    download = getattr(backend, "download_files", None)
    if not callable(download):
        if require_readable:
            raise AssertionError(f"Offload history backend cannot read path {file_path!r}")
        return True
    items = download([file_path])
    first = items[0] if items else None
    if first is None or getattr(first, "error", None) or getattr(first, "content", None) is None:
        if require_readable or (first is not None and getattr(first, "error", None) is not None):
            raise AssertionError(f"Offload history file missing or unreadable: {file_path!r}")
        return True
    text = first.content.decode("utf-8", errors="replace")
    found: list[str] = []
    _scan_pinned_scope_block(
        text,
        expected_assessment=expected_assessment,
        expected_tenant=expected_tenant,
        foreign_bucket=found,
    )
    for rec in _extract_authoritative_offload_records(text):
        _scan_authoritative_payload_scope(
            rec,
            expected_assessment=expected_assessment,
            expected_tenant=expected_tenant,
            foreign_bucket=found,
            forbidden_foreign_pins=forbidden_foreign_pins,
        )
    if found:
        raise AssertionError(
            "Cross-assessment or cross-tenant contamination detected in offload history: " + ", ".join(found)
        )
    if forbidden_foreign_pins:
        for foreign_val in forbidden_foreign_pins:
            if foreign_val and foreign_val in text:
                raise AssertionError(f"foreign identifier {foreign_val!r} leaked into offload history")
    return True


def assert_working_context_authority_preservation(
    summary_text: str,
    original_messages: list[Any],
    *,
    required_pins: Mapping[str, str] | None = None,
    forbidden_foreign_pins: Sequence[str] | None = None,
) -> bool:
    """Business purpose: Verify that conversation summarization preserves canonical pins, isolates foreign authoritative scope, and does not fabricate authority.

    Business rules:
    - Summaries are supporting context only; accepted decisions, facts, and repository pins must not be altered.
    - Required pins present in `original_messages` must remain unomitted in `summary_text`.
    - Rejects foreign scope contamination in authoritative messages or `<preserved_pinned_context>` `PINNED_SCOPE` without false-positiving on benign repo prose.

    Execution flow:
    1. Validate that summary_text is a non-empty string.
    2. Validate `<preserved_pinned_context>` `PINNED_SCOPE` in `summary_text` and authoritative messages in `original_messages`.
    3. Check that required canonical pins are preserved when present in original messages.
    4. Reject any explicit `forbidden_foreign_pins` leaked into `summary_text`.

    Failure cases:
    - Empty summary text, missing/contradicted pins, authoritative contamination, or forbidden pin leakage raise AssertionError.

    Side effects:
    - Read-only inspection; raises AssertionError on invariant violation.
    """
    if not summary_text or not isinstance(summary_text, str) or not summary_text.strip():
        raise AssertionError("summary text must be a non-empty string")

    expected_assessment = (
        (required_pins or {}).get("assessmentId")
        or (required_pins or {}).get("assessment_id")
    )
    expected_tenant = (
        (required_pins or {}).get("tenantId")
        or (required_pins or {}).get("tenant_id")
        or (required_pins or {}).get("workspaceId")
        or (required_pins or {}).get("ownerId")
    )
    found_foreign: list[str] = []
    _scan_pinned_scope_block(
        summary_text,
        expected_assessment=expected_assessment,
        expected_tenant=expected_tenant,
        foreign_bucket=found_foreign,
    )
    if found_foreign:
        raise AssertionError(
            "Cross-assessment or cross-tenant contamination detected in summary: " + ", ".join(found_foreign)
        )
    validate_pre_summarization_scope(original_messages, required_pins=required_pins)

    if required_pins:
        for pin_key, pin_val in required_pins.items():
            # If the pin value appeared in the original messages, verify it didn't get corrupted
            original_has_pin = any(
                any(pin_val in frag for frag in _message_text_fragments(m))
                for m in original_messages
            )
            if original_has_pin and pin_val not in summary_text:
                raise AssertionError(f"required pin {pin_key}={pin_val!r} was evicted or omitted from summary")

    if forbidden_foreign_pins:
        for foreign_val in forbidden_foreign_pins:
            if foreign_val and foreign_val in summary_text:
                raise AssertionError(f"foreign assessment/tenant identifier {foreign_val!r} leaked into summary")

    return True


def create_governed_summarization_instance(
    model: Any,
    backend: Any,
    role: str,
    summary_prompt: str,
    *,
    token_counter: Any = None,
) -> Any:
    """Business purpose: Instantiate native summarization with the role's working-context policy.

    Business rules:
    - Apply role-calibrated trigger, keep, argument truncation, and summary trim settings.
    - Attach the resolved working_context_policy for testability and runtime inspection.
    - Keep summary calls on the governed extraction model with the provider-specific counter.

    Execution flow:
    1. Resolve the working-context policy for the given role and model.
    2. Instantiate SummarizationMiddleware with policy parameters and summary prompt.
    3. Attach the policy object to the middleware instance and return it.

    Failure cases:
    - Invalid role or model configuration propagates resolution failures.

    Side effects:
    - Instantiates a middleware object without external I/O.
    """
    from deepagents.middleware.summarization import SummarizationMiddleware

    policy = resolve_working_context_policy(role, model)
    middleware = SummarizationMiddleware(
        model=model,
        backend=backend,
        trigger=policy.trigger,
        keep=policy.keep,
        summary_prompt=summary_prompt,
        # Deep Agents otherwise reuses the investigator's prompt and tools,
        # bypassing our dedicated summary guard, metering and receipt path.
        reuse_agent_prompt=False,
        trim_tokens_to_summarize=policy.trim_tokens_to_summarize,
        truncate_args_settings=policy.truncate_args_settings,
        # Keep framework defaults for callers without an explicit counter.
        **({"token_counter": token_counter} if token_counter is not None else {}),
    )
    middleware.working_context_policy = policy
    return middleware
