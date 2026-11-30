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
    "RE-READ_PINNED_SOURCES_BEFORE_DECISION"
)

_MAX_INLINE_ITEMS_DEFAULT = 32
_MAX_OVERFLOW_KEYS = 256
_MAX_INLINE_TEXT_CHARS = 240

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
        "get_repository_discovery_ranges",
        "get_repository_discovery_details",
        "record_repository_discovery_expansion",
        "task",
        "list_assessment_skills",
        "load_assessment_skill",
        "retrieve_shared_heuristics",
        "write_todos",
    }
)

_INVALIDATED_STATES = frozenset({"INVALIDATED", "SUPERSEDED", "RETRACTED", "REVOKED", "REJECTED", "STALE"})
_NON_EFFECTIVE_LEGAL_STATUSES = frozenset({"REPEALED", "FUTURE", "UNKNOWN", "NOT_YET_EFFECTIVE", "SUPERSEDED"})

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
    - If a model profile exposes max_input_tokens, fraction-based compaction is calibrated against that capacity.
    - If a model lacks profile metadata, safe fixed-token thresholds bound the working context.
    - Dynamic max_output_tokens in model options expands headroom to prevent truncated responses.

    Execution flow:
    1. Normalize role to its canonical representation.
    2. Inspect model profile and options for context window and max output tokens.
    3. Determine role-specific base defaults for trigger, keep, argument truncation, and headroom.
    4. Apply environment overrides where configured.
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
    opts = options or getattr(model, "options", None) or {}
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
        if has_profile:
            base_trigger = (TRIGGER_MODE_FRACTION, 0.80)
        else:
            base_trigger = (TRIGGER_MODE_TOKENS, 140000)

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
    if base_trigger[0] == TRIGGER_MODE_FRACTION:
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
    - Uses UTF-8 normalized whitespace so exception and answer hashes bind exact semantic strings across line-ending variations.

    Execution flow:
    1. Collapse surrounding and repeated whitespace to single spaces.
    2. Return full 64-character lowercase SHA-256 hex digest.

    Failure cases:
    - Coerces non-string inputs cleanly via str().

    Side effects:
    - Pure digest computation with no I/O.
    """
    normalized = " ".join(str(text).split()).strip()
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _format_bounded_text(
    value: str,
    recovery_hint: str,
    *,
    max_chars: int = _MAX_INLINE_TEXT_CHARS,
) -> tuple[str, str, bool]:
    """Business purpose: Format bounded legal exception or HITL text without silently hiding late qualifiers or negations.

    Business rules:
    - Preserves full text untouched whenever length fits within `max_chars`.
    - When longer than `max_chars`, preserves both leading text and trailing text alongside full SHA-256 and an explicit incomplete-reread marker.
    - Never treats a clipped string as semantically complete.

    Execution flow:
    1. Normalize whitespace and compute full SHA-256 digest.
    2. Return full string when within budget, or head+tail+digest+incomplete marker when clipped.

    Failure cases:
    - Empty text returns an empty string, its SHA-256, and False.

    Side effects:
    - Pure string formatting with no I/O.
    """
    cleaned = " ".join(str(value).split()).strip()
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
        cleaned = " ".join(str(value).split()).strip()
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
    - Validates only `- PINNED_SCOPE:` lines inside `<preserved_pinned_context>` markers so summary prose remains distinct from structured ledger pins.

    Execution flow:
    1. Locate any `<preserved_pinned_context>...</preserved_pinned_context>` block in `text`.
    2. Inspect `- PINNED_SCOPE:` key=value entries against `expected_assessment` and `expected_tenant`.

    Failure cases:
    - Summaries without `<preserved_pinned_context>` or without `PINNED_SCOPE` perform a safe no-op.

    Side effects:
    - Appends unique contamination findings into `foreign_bucket`.
    """
    for block in re.finditer(r"<preserved_pinned_context>\s*(.*?)\s*</preserved_pinned_context>", text or "", re.DOTALL):
        for line in block.group(1).splitlines():
            stripped = line.strip()
            if not stripped.startswith("- PINNED_SCOPE:"):
                continue
            raw_vals = stripped.split(":", 1)[1]
            for entry in [part.strip() for part in raw_vals.split(";") if "=" in part]:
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
    evidence_bucket = _BoundedLedgerBucket("VERIFIED_EVIDENCE", max_inline=max_inline_items, recovery_tool="get_assessment_context_page(collection='evidence',offset=0)")
    case_facts_bucket = _BoundedLedgerBucket("ACCEPTED_CASE_FACTS", max_inline=max_inline_items, recovery_tool="get_assessment_context_page(collection='facts',offset=0)")
    hitl_bucket = _BoundedLedgerBucket("CONFIRMED_HITL_FACTS", max_inline=max_inline_items, recovery_tool="get_assessment_context_page(collection='humanRequests',offset=0)")
    unresolved_bucket = _BoundedLedgerBucket("UNRESOLVED_AND_OPEN_REQUESTS", max_inline=max_inline_items, recovery_tool="get_assessment_context_page(collection='humanRequests',offset=0)")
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
    latest_case_revision: int | None = None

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

    def _mark_fact_invalidated(fact_id: str, state: str, rule_id: str = "") -> None:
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
        invalidated_fact_ids.add(fact_id)
        hitl_bucket.remove_where(lambda item: item.startswith(f"{fact_id}::") or f"factId={fact_id}" in item)
        case_facts_bucket.remove_where(lambda item: item.startswith(f"{fact_id}[") or item.startswith(f"{fact_id}::"))
        structured_hitl.pop(fact_id, None)
        stale_bucket.add(f"STALE_FACT:{fact_id}:{state}" + (f":{rule_id}" if rule_id else ""))
        contradictions_bucket.add(f"REVISION_{state}:{fact_id}" + (f":{rule_id}" if rule_id else ""))

    def _record_authoritative_hitl_fact(
        *,
        fact_id: str,
        request_id: str | None,
        answer_text: str,
        rule_id: str | None = None,
        case_rev: Any = None,
    ) -> None:
        """Business purpose: Record an accepted, non-invalidated HITL fact with complete answer hash and recovery coordinates.

        Business rules:
        - Refuses to promote invalidated facts back into active HITL authority.
        - Reconciles previously open HITL requests out of `unresolvedAndOpen` once validly resolved.
        - Preserves answer digest and explicit incomplete-reread marker whenever answer text exceeds inline bounds.

        Execution flow:
        1. Skip facts already invalidated and clear resolved request IDs from `unresolved_bucket`.
        2. Format bounded answer text with SHA-256 and record structured HITL binding.

        Failure cases:
        - Previously invalidated fact IDs return without promoting stale authority.

        Side effects:
        - Updates local HITL, unresolved, and structured-binding containers.
        """
        if fact_id in invalidated_fact_ids:
            return
        if request_id:
            unresolved_bucket.remove_where(
                lambda item: item in {f"OPEN:{request_id}", f"UNKNOWN_HITL:{request_id}", f"OPEN_REQUEST:{request_id}"}
                or item.startswith(f"OPEN:{request_id}:")
            )
        recovery_hint = "get_assessment_context_page(collection='facts',offset=0) -> get_assessment_context_detail(collection='facts',index=0)"
        bounded_ans, ans_sha, is_incomplete = _format_bounded_text(answer_text, recovery_hint)
        rev_str = str(case_rev) if case_rev is not None else str(latest_case_revision or "")
        entry = (
            f"{fact_id}::req={request_id or 'resolved'}::rev={rev_str}"
            + (f"::rule={rule_id}" if rule_id else "")
            + f"::sha256={ans_sha}"
            + (f": {bounded_ans}" if bounded_ans else "")
        )
        hitl_bucket.add(entry, recovery_key=f"{fact_id}::req={request_id or ''}::sha256={ans_sha}")
        structured_hitl[fact_id] = {
            "factId": fact_id,
            "requestId": request_id,
            "assessmentRuleId": rule_id,
            "caseRevision": rev_str,
            "answerSha256": ans_sha,
            "isComplete": not is_incomplete,
            "bindingToken": f"{fact_id}::req={request_id or 'resolved'}::rev={rev_str}" + (f"::rule={rule_id}" if rule_id else "") + f"::sha256={ans_sha}",
        }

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
        nonlocal latest_case_revision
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
        if isinstance(payload.get("caseRevision"), int):
            latest_case_revision = payload["caseRevision"]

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
            ar = payload.get("assessmentRule")
            if isinstance(ar, Mapping) and isinstance(ar.get("assessmentRuleId"), str):
                ver = ar.get("assessmentRuleVersion") or payload.get("assessmentRuleVersion") or ""
                rules_bucket.add(f"{ar['assessmentRuleId']}::ver={ver}" if ver else ar["assessmentRuleId"], recovery_key=ar["assessmentRuleId"])
            elif isinstance(payload.get("assessmentRuleId"), str):
                ver = payload.get("assessmentRuleVersion") or ""
                rules_bucket.add(f"{payload['assessmentRuleId']}::ver={ver}" if ver else payload["assessmentRuleId"], recovery_key=payload["assessmentRuleId"])
            for ls in payload.get("legalSources") or []:
                if isinstance(ls, Mapping) and ls.get("documentId") and ls.get("locator"):
                    _record_authoritative_citation(
                        doc_id=str(ls["documentId"]),
                        locator=str(ls["locator"]),
                        sha_val=str(ls.get("contentSha256") or ls.get("provisionSha256") or ""),
                        eff_val=str(ls.get("legalEffectStatus") or "PINNED_SOURCE"),
                        origin=str(ls.get("origin") or "RULE"),
                    )
            if payload.get("detailRequired") is True:
                unresolved_bucket.add(f"INCOMPLETE_DETAIL_READ:{tool_name}:{payload.get('assessmentRuleId') or ''}")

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
            body_text = str(payload.get("text") or payload.get("originalText") or "")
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

        if tool_name in {"cite_repository_source", "record_search_coverage"}:
            ev_id = payload.get("evidenceId")
            ev_state = str(payload.get("state") or "ACTIVE").upper()
            if isinstance(ev_id, str) and ev_id.strip():
                if ev_state in _INVALIDATED_STATES:
                    invalidated_evidence_ids.add(ev_id.strip())
                    stale_bucket.add(f"STALE_EVIDENCE:{ev_id.strip()}:{ev_state}")
                elif ev_id.strip() not in invalidated_evidence_ids:
                    ev_type = str(payload.get("evidenceType") or payload.get("type") or ("SEARCH_COVERAGE" if tool_name == "record_search_coverage" else "REPOSITORY_SOURCE"))
                    path_val = str(payload.get("path") or call_args.get("path") or "")
                    s_line = payload.get("startLine") if payload.get("startLine") is not None else call_args.get("start_line")
                    e_line = payload.get("endLine") if payload.get("endLine") is not None else call_args.get("end_line")
                    ev_sha = str(payload.get("contentSha256") or payload.get("excerptSha256") or "")
                    loc_str = f"@{path_val}:{s_line}-{e_line}" if path_val and s_line is not None else (f"@{path_val}" if path_val else "")
                    binding = f"{ev_id.strip()}{loc_str}[{ev_type}]" + (f"::sha256={ev_sha}" if ev_sha else "")
                    evidence_bucket.add(binding, recovery_key=ev_id.strip())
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
            fid = payload.get("factId")
            fstate = str(payload.get("state") or "ACTIVE").upper()
            if isinstance(fid, str) and fid.strip():
                if fstate in _INVALIDATED_STATES:
                    _mark_fact_invalidated(fid.strip(), fstate)
                else:
                    stmt, sha, _ = _format_bounded_text(str(payload.get("statement") or ""), f"accept_case_fact({fid.strip()})")
                    case_facts_bucket.add(f"{fid.strip()}[{payload.get('kind') or 'CASE_FACT'}]::rev={payload.get('caseRevision') or latest_case_revision or ''}::sha256={sha}: {stmt}", recovery_key=fid.strip())

        if tool_name == "get_assessment_context":
            coll_info = payload.get("contextCollections")
            if isinstance(coll_info, Mapping) and isinstance(coll_info.get("counts"), Mapping):
                counts = coll_info["counts"]
                pinned_bucket.add(
                    f"contextCounts(facts={counts.get('facts', 0)},evidence={counts.get('evidence', 0)},humanRequests={counts.get('humanRequests', 0)},open={counts.get('openHumanRequestIds', 0)})"
                )
            for oid in payload.get("openHumanRequestIds") or []:
                if isinstance(oid, str) and oid.strip():
                    unresolved_bucket.add(f"OPEN:{oid.strip()}")

        if tool_name in {"get_assessment_context_page", "get_assessment_context", "get_assessment_context_detail"}:
            collection = str(payload.get("collection") or "")
            items = list(payload.get("items") or [])
            # Support direct collections only when returned by an authoritative context read
            fact_rows = items if collection == "facts" else list(payload.get("facts") or [])
            ev_rows = items if collection == "evidence" else list(payload.get("evidence") or [])
            hr_rows = items if collection == "humanRequests" else list(payload.get("humanRequests") or [])

            for fact in fact_rows:
                if not isinstance(fact, Mapping):
                    continue
                if expected_assessment and isinstance(fact.get("assessmentId"), str) and fact["assessmentId"] != expected_assessment:
                    _add_unique(foreign_contamination, f"foreign_assessmentId={fact['assessmentId']}")
                    continue
                fid = str(fact.get("factId") or "").strip()
                if not fid:
                    continue
                fstate = str(fact.get("state") or fact.get("status") or "ACTIVE").upper()
                if fstate in _INVALIDATED_STATES:
                    _mark_fact_invalidated(fid, fstate, str(fact.get("assessmentRuleId") or ""))
                    continue
                authority = str(fact.get("authority") or "").upper()
                ans_text = str(fact.get("answer") or fact.get("statement") or "")
                req_id = fact.get("requestId")
                if "HUMAN" in authority or fact.get("kind") == "HUMAN_CONFIRMATION":
                    _record_authoritative_hitl_fact(
                        fact_id=fid,
                        request_id=str(req_id) if req_id else None,
                        answer_text=ans_text,
                        rule_id=str(fact.get("assessmentRuleId")) if fact.get("assessmentRuleId") else None,
                        case_rev=fact.get("caseRevision"),
                    )
                else:
                    stmt, fsha, _ = _format_bounded_text(ans_text, "get_assessment_context_page(collection='facts',offset=0) -> get_assessment_context_detail(collection='facts',index=0)")
                    case_facts_bucket.add(
                        f"{fid}[{authority or fact.get('kind') or 'EVIDENCE_FACT'}]::rev={fact.get('caseRevision') or ''}::sha256={fsha}: {stmt}",
                        recovery_key=fid,
                    )

            for ev in ev_rows:
                if not isinstance(ev, Mapping):
                    continue
                if expected_assessment and isinstance(ev.get("assessmentId"), str) and ev["assessmentId"] != expected_assessment:
                    _add_unique(foreign_contamination, f"foreign_assessmentId={ev['assessmentId']}")
                    continue
                eid = str(ev.get("evidenceId") or "").strip()
                if not eid:
                    continue
                estate = str(ev.get("state") or "ACTIVE").upper()
                if estate in _INVALIDATED_STATES:
                    invalidated_evidence_ids.add(eid)
                    stale_bucket.add(f"STALE_EVIDENCE:{eid}:{estate}")
                    continue
                if eid in invalidated_evidence_ids:
                    continue
                epayload = ev.get("payload") if isinstance(ev.get("payload"), Mapping) else {}
                path_val = str(epayload.get("path") or ev.get("path") or "")
                s_line = epayload.get("startLine") if epayload.get("startLine") is not None else ev.get("startLine")
                e_line = epayload.get("endLine") if epayload.get("endLine") is not None else ev.get("endLine")
                esha = str(ev.get("contentSha256") or epayload.get("excerptSha256") or "")
                ev_type = str(ev.get("type") or ev.get("evidenceType") or "REPOSITORY_SOURCE")
                loc_str = f"@{path_val}:{s_line}-{e_line}" if path_val and s_line is not None else (f"@{path_val}" if path_val else "")
                evidence_bucket.add(f"{eid}{loc_str}[{ev_type}]" + (f"::sha256={esha}" if esha else ""), recovery_key=eid)

            for hr in hr_rows:
                if not isinstance(hr, Mapping):
                    continue
                rid = str(hr.get("requestId") or "").strip()
                if not rid:
                    continue
                hstatus = str(hr.get("status") or "").upper()
                hr_rule = str(hr.get("assessmentRuleId") or "")
                if hr_rule:
                    rules_bucket.add(hr_rule)
                answers = hr.get("answers") if isinstance(hr.get("answers"), Sequence) else []
                latest_ans = answers[-1] if answers and isinstance(answers[-1], Mapping) else {}
                if hstatus == "OPEN" or latest_ans.get("doesNotKnow") is True:
                    unresolved_bucket.add(f"OPEN:{rid}" + (f":{hr_rule}" if hr_rule else ""))
                elif hstatus == "RESOLVED" and isinstance(hr.get("resolvedFactId"), str) and hr["resolvedFactId"].strip():
                    rfid = hr["resolvedFactId"].strip()
                    ans_text = str(latest_ans.get("answer") or hr.get("answer") or "")
                    _record_authoritative_hitl_fact(
                        fact_id=rfid,
                        request_id=rid,
                        answer_text=ans_text,
                        rule_id=hr_rule or None,
                        case_rev=latest_ans.get("requestRevision") or hr.get("requestRevision"),
                    )
            if payload.get("nextOffset") is not None:
                unresolved_bucket.add(f"UNFINISHED_PAGINATION:{tool_name}:{collection}:nextOffset={payload['nextOffset']}")

        if tool_name in {"open_human_request", "open_human_requests_batch", "wait_for_human_requests", "get_human_request_resume_page"}:
            req_entries = list(payload.get("requests") or [])
            if not req_entries and isinstance(payload.get("requestId"), str):
                req_entries = [payload]
            for entry in req_entries:
                if not isinstance(entry, Mapping):
                    continue
                inner_req = entry.get("request") if isinstance(entry.get("request"), Mapping) else entry
                rid = str(entry.get("requestId") or inner_req.get("requestId") or "").strip()
                if not rid:
                    continue
                hr_rule = str(inner_req.get("assessmentRuleId") or "")
                if hr_rule:
                    rules_bucket.add(hr_rule)
                if entry.get("responseKind") == "UNKNOWN" or entry.get("resolved") is False or str(inner_req.get("status") or "") == "OPEN":
                    unresolved_bucket.add(f"UNKNOWN_HITL:{rid}" + (f":{hr_rule}" if hr_rule else ""))
                elif entry.get("resolved") is True and isinstance(inner_req.get("resolvedFactId"), str) and inner_req["resolvedFactId"].strip():
                    ans_text = str(entry.get("answer") or inner_req.get("answer") or "")
                    _record_authoritative_hitl_fact(
                        fact_id=inner_req["resolvedFactId"].strip(),
                        request_id=rid,
                        answer_text=ans_text,
                        rule_id=hr_rule or None,
                        case_rev=payload.get("caseRevision") or inner_req.get("requestRevision"),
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
        m = re.search(r"<preserved_pinned_context>\s*(.*?)\s*</preserved_pinned_context>", summary_text, re.DOTALL)
        if not m:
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
        for line in m.group(1).splitlines():
            stripped = line.strip()
            if not stripped.startswith("- ") or ":" not in stripped:
                continue
            label, raw_vals = stripped[2:].split(":", 1)
            label = label.strip()
            if label == "OVERFLOW_RECOVERY":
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
            for item in [v.strip() for v in raw_vals.split(";") if v.strip()]:
                bucket.add(item)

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
                unresolved_bucket.add(f"TOOL_ERROR:{resolved_name or 'tool'}:ERROR_STATUS")
                continue

            if not resolved_name or resolved_name not in _AUTHORITATIVE_ROOT_API_TOOLS:
                for text in fragments:
                    _record_non_authoritative_text_clues(text, f"untrusted_tool:{resolved_name or 'unknown'}", leads_bucket, rejected_bucket)
                continue

            for text in fragments:
                payloads = _walk_json_payloads(text)
                if not payloads:
                    _record_non_authoritative_text_clues(text, f"non_json:{resolved_name}", leads_bucket, rejected_bucket)
                    continue
                for payload in payloads:
                    if not isinstance(payload, Mapping):
                        continue
                    if payload.get("ok") is False:
                        code = payload.get("code") or "REJECTED"
                        unresolved_bucket.add(f"TOOL_ERROR:{resolved_name}:{code}")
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
    overflow_state = {
        b.category: b.overflow_metadata()
        for b in buckets
        if b.overflow_metadata()["truncated"]
    }
    requires_recovery = bool(overflow_state) or any(
        marker in item
        for item in [*exceptions_bucket.inline, *hitl_bucket.inline, *unresolved_bucket.inline]
        for marker in ("INCOMPLETE_MUST_RE_READ", "UNFINISHED_PAGINATION", "INCOMPLETE_DETAIL_READ")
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
        "overflowState": overflow_state,
        "requiresRecovery": requires_recovery,
    }


def _re_read_pointers_for_role(role: str) -> str:
    """Business purpose: Return role-scoped authoritative source re-read instructions without granting write or root tools to researchers.

    Business rules:
    - Assessment Root reloads via governed context, rule, and legal-source APIs.
    - Repository Researcher receives only read-only repository lookup pointers.

    Execution flow:
    1. Normalize role name and return matching pointer guidance.

    Failure cases:
    - Unrecognized roles receive neutral repository read guidance.

    Side effects:
    - Pure string lookup.
    """
    if normalize_working_context_role(role) == ROLE_ASSESSMENT_ROOT:
        return "get_assessment_context -> get_assessment_context_page -> get_assessment_rule -> read_legal_source"
    return "read_file -> search_code_text -> trace_call_path (candidate leads only; Root owns verification)"


def validate_pre_summarization_scope(
    messages: Sequence[Any],
    *,
    required_pins: Mapping[str, str] | None = None,
    max_inline_items: int = _MAX_INLINE_ITEMS_DEFAULT,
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
    )
    if classified["foreignContamination"]:
        raise AssertionError(
            "Cross-assessment or cross-tenant contamination detected before summarization: "
            + ", ".join(classified["foreignContamination"])
        )
    return classified


def preserve_critical_context_in_summary(
    summary_text: str,
    messages_to_summarize: Sequence[Any],
    *,
    required_pins: Mapping[str, str] | None = None,
    offload_file_path: str | None = None,
    role: str = ROLE_ASSESSMENT_ROOT,
    max_inline_items: int = _MAX_INLINE_ITEMS_DEFAULT,
) -> str:
    """Business purpose: Guarantee that compaction summaries preserve critical pinned legal, evidence, HITL, and contradiction pointers without unbounded growth or authority promotion.

    Business rules:
    - Extracts critical context from the complete `messages_to_summarize` using authority-aware provenance before token trimming can drop earlier or middle turns.
    - Never drops critical items silently beyond `max_inline_items`; records explicit `OVERFLOW_RECOVERY` metadata and requires recovery.
    - Validates complete bound items including answer/statement content and digests in `_missing()` rather than prefix-only checks.
    - Strips superseded `<preserved_pinned_context>` blocks before emitting one reconciled block so repeated compactions remain bounded.
    - Fails closed if foreign assessment or tenant identifiers appear in authoritative records or `<preserved_pinned_context>` `PINNED_SCOPE`.

    Execution flow:
    1. Validate any `<preserved_pinned_context>` `PINNED_SCOPE` entries inside `summary_text` against `required_pins`.
    2. Run `validate_pre_summarization_scope` across `messages_to_summarize` and fail closed on authoritative scope contamination.
    3. Strip nested prior `<preserved_pinned_context>` / duplicate authority markers from `summary_text`.
    4. Append missing exact bound items, explicit overflow recovery rows, `OFFLOAD_HISTORY_PATH`, and role-appropriate re-read pointers.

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

    classified = validate_pre_summarization_scope(
        messages_to_summarize,
        required_pins=required_pins,
        max_inline_items=max_inline_items,
    )

    stripped_summary = re.sub(
        r"\s*<preserved_pinned_context>.*?</preserved_pinned_context>\s*",
        "\n",
        summary_text or "",
        flags=re.DOTALL,
    )
    stripped_summary = stripped_summary.replace(SUMMARY_NON_PROMOTION_MARKER, "").strip()
    base = stripped_summary or "No summary text generated."
    normalized_base = " ".join(base.split()).lower()

    def _missing(items: Sequence[str], *, require_exact_binding: bool = False) -> list[str]:
        """Business purpose: Identify critical items missing complete exact content and binding in the model-authored summary text.

        Business rules:
        - Requires full normalized item presence (canonical binding plus answer/statement/tail) rather than prefix-only matching so altered answers or differing tails are never skipped.
        - Never skips truncated items flagged with `INCOMPLETE_MUST_RE_READ`.

        Execution flow:
        1. Normalize whitespace on each required item and compare against `normalized_base`.
        2. Collect every missing or altered item for preserved ledger re-emission.

        Failure cases:
        - Empty sequences return cleanly.

        Side effects:
        - Pure string inspection.
        """
        del require_exact_binding
        missing_items: list[str] = []
        for item in items:
            normalized_item = " ".join(item.split()).strip().lower()
            if normalized_item and normalized_item in normalized_base:
                continue
            missing_items.append(item)
        return missing_items

    lines: list[str] = [SUMMARY_NON_PROMOTION_MARKER]
    section_map = (
        ("PINNED_SCOPE", classified["pinnedScope"], True),
        ("RULE_IDS", classified["ruleIds"], False),
        ("LEGAL_CITATIONS", classified["legalCitations"], True),
        ("LEGAL_EXCEPTIONS", classified["legalExceptions"], True),
        ("VERIFIED_EVIDENCE", classified["verifiedEvidence"], True),
        ("ACCEPTED_CASE_FACTS", classified["acceptedCaseFacts"], True),
        ("CONFIRMED_HITL_FACTS_DO_NOT_REASK", classified["confirmedHitlFacts"], True),
        ("UNRESOLVED_AND_OPEN", classified["unresolvedAndOpen"], False),
        ("CONTRADICTIONS_AND_INVALIDATIONS", classified["contradictions"], False),
        ("STALE_AND_INVALIDATED", classified["staleAndInvalidated"], True),
        ("SCRATCH_AND_OFFLOAD_PATHS", classified["scratchPaths"], False),
    )
    missing_sections: list[str] = []
    for label, values, exact in section_map:
        missing_vals = _missing(values, require_exact_binding=exact)
        if missing_vals:
            missing_sections.append(f"- {label}: " + "; ".join(missing_vals))

    overflow_state = classified.get("overflowState") or {}
    if overflow_state:
        overflow_notes = [
            (
                f"{cat}(total={info['totalCount']},inline={info['inlineCount']},"
                f"overflowed={info['overflowedCount']},keys=[{','.join(info['overflowedKeys'][:20])}"
                + (f",+{len(info['overflowedKeys']) - 20 + info['unlistedRemainderCount']}more" if (len(info['overflowedKeys']) > 20 or info['unlistedRemainderCount']) else "")
                + f"],tool={info['recoveryTool']})"
            )
            for cat, info in overflow_state.items()
        ]
        missing_sections.append("- OVERFLOW_RECOVERY: " + "; ".join(overflow_notes))

    if offload_file_path and offload_file_path not in base:
        missing_sections.append(f"- OFFLOAD_HISTORY_PATH: {offload_file_path}")

    if missing_sections:
        lines.append("<preserved_pinned_context>")
        lines.extend(missing_sections)
        lines.append(f"- RE_READ_POINTERS: {_re_read_pointers_for_role(role)}")
        lines.append("</preserved_pinned_context>")

    return base + "\n\n" + "\n".join(lines)


def _extract_authoritative_offload_records(text: str) -> list[Any]:
    """Business purpose: Extract structured authoritative JSON records or top-level scope payloads from offloaded conversation markdown.

    Business rules:
    - Parses whole-file JSON scope objects and embedded JSON payloads containing `ok: true` or scope identifiers, ignoring plain source-code examples in repository reads.

    Execution flow:
    1. Attempt top-level JSON decode when the offload file is serialized JSON.
    2. Otherwise scan JSON object slices using `JSONDecoder.raw_decode`, keeping mappings that look like authoritative tool payloads or scope metadata without `read_file` non-authoritative code markers.

    Failure cases:
    - Malformed JSON snippets inside source prose are skipped without raising.

    Side effects:
    - Pure read-only JSON inspection.
    """
    stripped = text.strip()
    if stripped.startswith("{") or stripped.startswith("["):
        try:
            return [json.loads(stripped)]
        except Exception:
            pass
    records: list[Any] = []
    decoder = json.JSONDecoder()
    idx = 0
    while idx < len(text):
        brace = text.find("{", idx)
        if brace < 0:
            break
        try:
            obj, end = decoder.raw_decode(text, brace)
            idx = max(brace + 1, end)
            if isinstance(obj, Mapping):
                if obj.get("ok") is True or (
                    ("assessmentId" in obj or "assessment_id" in obj or "tenantId" in obj)
                    and not ("content" in obj and "path" in obj and obj.get("ok") is not True)
                ):
                    records.append(obj)
        except Exception:
            idx = brace + 1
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
) -> Any:
    """Business purpose: Instantiate summarization middleware configured with the role's working-context policy.

    Business rules:
    - Apply role-calibrated trigger, keep, argument truncation, and summary trim settings.
    - Attach the resolved working_context_policy for testability and runtime inspection.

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
        trim_tokens_to_summarize=policy.trim_tokens_to_summarize,
        truncate_args_settings=policy.truncate_args_settings,
    )
    middleware.working_context_policy = policy
    return middleware


def apply_working_context_policy(
    middleware: Any,
    role: str,
    model: Any | None = None,
    options: Mapping[str, Any] | None = None,
) -> Any:
    """Business purpose: Apply role-calibrated working-context compaction and retention policy to summarization middleware.

    Business rules:
    - Sets trigger and keep thresholds matching the role's policy.
    - Preserves output headroom so generation does not fail context limits.
    - Attaches working_context_policy to the middleware for runtime inspection.

    Execution flow:
    1. Resolve the working-context policy for the specified role and model.
    2. Retrieve the underlying LangChain helper from the middleware.
    3. Update trigger, keep, trim_tokens, and truncate_args settings.
    4. Attach working_context_policy attribute and return middleware.

    Failure cases:
    - Missing helper or invalid policy parameters propagate errors.

    Side effects:
    - Mutates middleware configuration in-memory; no external side effects.
    """
    policy = resolve_working_context_policy(role, model, options)
    helper = getattr(middleware, "_lc_helper", None)
    if helper is not None:
        helper.trigger = policy.trigger
        helper._trigger_clauses = helper._normalize_trigger(helper.trigger)
        helper.keep = helper._validate_context_size(policy.keep, "keep")
        helper.trim_tokens_to_summarize = policy.trim_tokens_to_summarize
        if hasattr(middleware, "truncate_args_settings"):
            middleware.truncate_args_settings = policy.truncate_args_settings
        if isinstance(policy.truncate_args_settings, Mapping):
            if hasattr(middleware, "_truncate_args_trigger"):
                middleware._truncate_args_trigger = policy.truncate_args_settings.get("trigger")
            if hasattr(middleware, "_truncate_args_keep") and "keep" in policy.truncate_args_settings:
                middleware._truncate_args_keep = policy.truncate_args_settings["keep"]
    middleware.working_context_policy = policy
    return middleware
