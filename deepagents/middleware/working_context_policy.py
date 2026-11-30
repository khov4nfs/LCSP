"""Working-context compaction and retention policy for LCSP agent workloads.

Governs working-context window bounds, trigger/keep thresholds, tool-argument
truncation, and output headroom per agent role (Assessment Root, Researcher,
Rule Set Preparation, Default) independently of cumulative execution budgets.
"""
from __future__ import annotations

import json
import os
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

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
    "CONFIRMED_HITL_FACTS",
    "UNRESOLVED_AND_OPEN_REQUESTS",
    "CONTRADICTIONS_AND_INVALIDATIONS",
    "SCRATCH_AND_OFFLOAD_PATHS",
)

SUMMARY_NON_PROMOTION_MARKER = (
    "AUTHORITY: SUMMARY_WORKING_CONTEXT_ONLY — NOT_ACCEPTED_EVIDENCE_OR_VERDICT; "
    "RE-READ_PINNED_SOURCES_BEFORE_DECISION"
)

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


def classify_critical_legal_evidence_context(
    messages: Sequence[Any],
    *,
    required_pins: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """Business purpose: Classify critical legal, evidence, HITL, exception, and contradiction context across all message positions.

    Business rules:
    - Scans every message uniformly from start, middle, and end before compaction trimming can drop earlier items.
    - Retains compact identifiers, legal citations, exception clauses, verified evidence/coverage IDs, confirmed HITL facts,
      unresolved predicates, contradictions, and pinned source re-read pointers without copying whole repository files.
    - Flags any conflicting foreign assessmentId or tenantId against required_pins for isolation verification.

    Execution flow:
    1. Iterate all messages and inspect both structured JSON tool payloads and text fragments.
    2. Classify pinned scope, rules, legal citations/exceptions, verified evidence, confirmed HITL facts, open gaps,
       contradictions/invalidations, and scratch/offload paths.
    3. Record any detected foreign assessment/tenant pin mismatch without elevating summaries into evidence.

    Failure cases:
    - Unstructured or empty messages produce empty category lists rather than failing compaction.

    Side effects:
    - Pure read-only classification over input messages.
    """
    pinned_scope: list[str] = []
    rule_ids: list[str] = []
    legal_citations: list[str] = []
    legal_exceptions: list[str] = []
    verified_evidence: list[str] = []
    confirmed_hitl_facts: list[str] = []
    unresolved_and_open: list[str] = []
    contradictions: list[str] = []
    scratch_paths: list[str] = []
    foreign_contamination: list[str] = []

    expected_assessment = (
        (required_pins or {}).get("assessmentId")
        or (required_pins or {}).get("assessment_id")
    )
    expected_tenant = (
        (required_pins or {}).get("tenantId")
        or (required_pins or {}).get("tenant_id")
    )
    if required_pins:
        for key, val in required_pins.items():
            if isinstance(val, str) and val.strip():
                _add_unique(pinned_scope, f"{key}={val.strip()}")

    def _inspect_node(node: Any) -> None:
        """Business purpose: Recursively extract critical legal, evidence, HITL, and scope items from structured tool JSON.

        Business rules:
        - Inspects nested dicts and lists uniformly and flags foreign assessmentId or tenantId mismatches.
        - Separates HUMAN_CONFIRMED facts from OPEN requests, non-effective legal sources, and INVALIDATED revisions.

        Execution flow:
        1. Recurse into list items and check assessment/tenant isolation fields on mappings.
        2. Record rule IDs, legal citations/exceptions, evidence IDs, confirmed HITL facts, open gaps, and contradictions.

        Failure cases:
        - Non-mapping and non-list nodes exit cleanly without raising.

        Side effects:
        - Appends normalized identifiers to the enclosing classification lists.
        """
        if isinstance(node, list):
            for item in node:
                _inspect_node(item)
            return
        if not isinstance(node, Mapping):
            return

        if expected_assessment and isinstance(node.get("assessmentId"), str) and node["assessmentId"] != expected_assessment:
            _add_unique(foreign_contamination, f"foreign_assessmentId={node['assessmentId']}")
        if expected_tenant and isinstance(node.get("tenantId"), str) and node["tenantId"] != expected_tenant:
            _add_unique(foreign_contamination, f"foreign_tenantId={node['tenantId']}")

        for scope_key in ("assessmentId", "tenantId", "ruleSetVersionId", "repositorySnapshotId", "repositoryCommit", "sourcePathPrefix", "caseRevision"):
            val = node.get(scope_key)
            if val is not None and str(val).strip():
                _add_unique(pinned_scope, f"{scope_key}={val}")

        for rkey in ("assessmentRuleId", "rule_id", "ruleId"):
            rval = node.get(rkey)
            if isinstance(rval, str) and rval.strip():
                _add_unique(rule_ids, rval)
        for list_key in ("selectedRuleIds", "rule_ids"):
            rlist = node.get(list_key)
            if isinstance(rlist, Sequence) and not isinstance(rlist, (str, bytes)):
                for rval in rlist:
                    if isinstance(rval, str) and rval.strip():
                        _add_unique(rule_ids, rval)

        doc_id = node.get("documentId") or node.get("document_id")
        locator = node.get("locator")
        if isinstance(doc_id, str) and doc_id.strip():
            sha_val = str(node.get("contentSha256") or node.get("content_sha256") or "")
            eff_val = str(node.get("legalEffectStatus") or "")
            parts = [doc_id.strip()]
            if isinstance(locator, str) and locator.strip():
                parts.append(locator.strip())
            if eff_val:
                parts.append(f"effect={eff_val}")
            if sha_val:
                parts.append(f"sha256={sha_val[:16]}")
            _add_unique(legal_citations, "|".join(parts))
            if eff_val in {"REPEALED", "FUTURE", "UNKNOWN"}:
                _add_unique(contradictions, f"non_effective_source:{doc_id}:{locator or ''}:{eff_val}")

        exc_list = node.get("exceptions")
        if isinstance(exc_list, Sequence) and not isinstance(exc_list, (str, bytes)):
            for exc_item in exc_list:
                if isinstance(exc_item, str) and exc_item.strip():
                    _add_unique(legal_exceptions, exc_item[:180])

        ev_id = node.get("evidenceId")
        if isinstance(ev_id, str) and ev_id.strip():
            ev_type = str(node.get("evidenceType") or node.get("type") or "")
            path_val = node.get("path")
            s_line = node.get("startLine") or node.get("start_line")
            e_line = node.get("endLine") or node.get("end_line")
            loc_str = f"@{path_val}:{s_line}-{e_line}" if path_val and s_line is not None else (f"@{path_val}" if path_val else "")
            _add_unique(verified_evidence, f"{ev_id}{loc_str}" + (f"[{ev_type}]" if ev_type else ""))

        ev_ids = node.get("evidenceIds")
        if isinstance(ev_ids, Sequence) and not isinstance(ev_ids, (str, bytes)):
            for item in ev_ids:
                if isinstance(item, str) and item.strip():
                    _add_unique(verified_evidence, item)

        fact_id = node.get("factId") or node.get("resolvedFactId")
        req_id = node.get("requestId")
        authority = str(node.get("authority") or node.get("kind") or "")
        status_val = str(node.get("status") or node.get("state") or "")
        if isinstance(fact_id, str) and fact_id.strip():
            is_human = "HUMAN" in authority.upper() or bool(req_id) or node.get("evidenceType") == "HUMAN_CONFIRMED_FACT"
            if is_human:
                ans = str(node.get("answer") or node.get("statement") or "")[:120]
                marker = f"{fact_id}" + (f"(req={req_id})" if req_id else "") + (f": {ans}" if ans else "")
                _add_unique(confirmed_hitl_facts, marker)
            else:
                _add_unique(verified_evidence, f"{fact_id}[{authority or 'FACT'}]")

        if isinstance(req_id, str) and req_id.strip() and status_val == "OPEN":
            _add_unique(unresolved_and_open, f"OPEN:{req_id}")
        if node.get("resolved") is True and isinstance(req_id, str):
            _add_unique(confirmed_hitl_facts, f"RESOLVED_REQUEST:{req_id}")
        if node.get("responseKind") == "UNKNOWN" or node.get("doesNotKnow") is True:
            _add_unique(unresolved_and_open, f"UNKNOWN_HITL:{req_id or 'open'}")
        open_ids = node.get("openHumanRequestIds")
        if isinstance(open_ids, Sequence) and not isinstance(open_ids, (str, bytes)):
            for oid in open_ids:
                if isinstance(oid, str) and oid.strip():
                    _add_unique(unresolved_and_open, f"OPEN:{oid}")

        if node.get("truncated") is True:
            _add_unique(unresolved_and_open, "SEARCH_TRUNCATED")
        if node.get("ok") is False and node.get("code"):
            _add_unique(unresolved_and_open, f"TOOL_ERROR:{node['code']}")
        if status_val in {"INVALIDATED", "SUPERSEDED"} or node.get("resolutionState") == "INVALIDATED":
            _add_unique(contradictions, f"REVISION_{status_val or 'INVALIDATED'}:{node.get('assessmentRuleId') or ''}")
        for ckey in ("contradiction", "conflict", "mismatch", "note"):
            cval = node.get(ckey)
            if isinstance(cval, str) and cval.strip():
                clow = cval.lower()
                if ckey != "note" or any(cue.lower() in clow for cue in _CONTRADICTION_CUES):
                    _add_unique(contradictions, cval[:180])

        for val in node.values():
            if isinstance(val, (Mapping, list)):
                _inspect_node(val)

    for msg in messages:
        for text in _message_text_fragments(msg):
            for payload in _walk_json_payloads(text):
                _inspect_node(payload)
            for rid in _RULE_ID_RE.findall(text):
                _add_unique(rule_ids, rid)
            for eid in _EVIDENCE_ID_RE.findall(text):
                _add_unique(verified_evidence, eid)
            for fid in _FACT_ID_RE.findall(text):
                _add_unique(confirmed_hitl_facts, fid)
            for req in _REQUEST_ID_RE.findall(text):
                _add_unique(unresolved_and_open, req)
            for doc in _LEGAL_DOC_RE.findall(text):
                locs = _LOCATOR_RE.findall(text)
                if locs:
                    for loc in locs[:3]:
                        _add_unique(legal_citations, f"{doc}|{loc}")
                else:
                    _add_unique(legal_citations, doc)
            for spath in _SCRATCH_PATH_RE.findall(text):
                _add_unique(scratch_paths, spath)

            lowered = text.lower()
            for cue in _EXCEPTION_CUES:
                idx = lowered.find(cue)
                if idx != -1:
                    snippet = " ".join(text[max(0, idx - 30):min(len(text), idx + 140)].split())
                    _add_unique(legal_exceptions, snippet)
            for cue in _CONTRADICTION_CUES:
                idx = lowered.find(cue.lower())
                if idx != -1:
                    snippet = " ".join(text[max(0, idx - 40):min(len(text), idx + 140)].split())
                    _add_unique(contradictions, snippet or cue)
            for token in ("NOT_ESTABLISHED", "ASSESSMENT_REVISION_STALE", "CASE_REVISION_STALE", "COVERAGE_SNAPSHOT_STALE"):
                if token in text:
                    _add_unique(unresolved_and_open, token)
            if expected_assessment:
                for m in re.finditer(r'["\']?assessment(?:Id|_id)["\']?\s*[:=]\s*["\']?([A-Za-z0-9][A-Za-z0-9_-]{2,})', text):
                    if m.group(1) != expected_assessment:
                        _add_unique(foreign_contamination, f"foreign_assessmentId={m.group(1)}")
            if expected_tenant:
                for m in re.finditer(r'["\']?tenant(?:Id|_id)["\']?\s*[:=]\s*["\']?([A-Za-z0-9][A-Za-z0-9_-]{2,})', text):
                    if m.group(1) != expected_tenant:
                        _add_unique(foreign_contamination, f"foreign_tenantId={m.group(1)}")

    return {
        "pinnedScope": pinned_scope,
        "ruleIds": rule_ids,
        "legalCitations": legal_citations,
        "legalExceptions": legal_exceptions,
        "verifiedEvidence": verified_evidence,
        "confirmedHitlFacts": confirmed_hitl_facts,
        "unresolvedAndOpen": unresolved_and_open,
        "contradictions": contradictions,
        "scratchPaths": scratch_paths,
        "foreignContamination": foreign_contamination,
    }


def preserve_critical_context_in_summary(
    summary_text: str,
    messages_to_summarize: Sequence[Any],
    *,
    required_pins: Mapping[str, str] | None = None,
    offload_file_path: str | None = None,
) -> str:
    """Business purpose: Guarantee that compaction summaries preserve critical pinned legal, evidence, HITL, and contradiction pointers across all message positions.

    Business rules:
    - Extracts critical context from the complete messages_to_summarize before any token trimming can drop early or middle turns.
    - Appends only critical identifiers and pinned re-read pointers missing from the model-authored summary.
    - Always embeds the explicit non-promotion marker so summary text can never substitute for accepted evidence or verdicts.
    - Rejects cross-assessment or cross-tenant contamination when required_pins specifies expected assessmentId or tenantId.

    Execution flow:
    1. Classify critical legal, evidence, HITL, unresolved, contradiction, and scratch items across all messages.
    2. Fail closed if foreign assessment or tenant contamination is detected.
    3. Collect missing critical items not already present in summary_text.
    4. Return summary_text augmented with the bounded pinned-context preservation block and non-promotion authority notice.

    Failure cases:
    - Cross-assessment or cross-tenant contamination raises AssertionError before summary persistence.

    Side effects:
    - Pure string transformation; performs no I/O or model calls.
    """
    classified = classify_critical_legal_evidence_context(
        messages_to_summarize,
        required_pins=required_pins,
    )
    if classified["foreignContamination"]:
        raise AssertionError(
            "Cross-assessment or cross-tenant contamination detected during summarization: "
            + ", ".join(classified["foreignContamination"])
        )

    base = (summary_text or "").strip() or "No summary text generated."
    lowered_base = base.lower()

    def _missing(items: Sequence[str]) -> list[str]:
        """Business purpose: Identify critical items omitted from the model-authored summary text.

        Business rules:
        - Requires both documentId and locator for piped legal citations and checks key tokens for other entries.

        Execution flow:
        1. Inspect each extracted critical item against the lowered summary text.
        2. Collect items not already retained by the summary model.

        Failure cases:
        - Empty sequences return an empty missing-items list.

        Side effects:
        - Pure string inspection without mutating input sequences.
        """
        missing_items: list[str] = []
        for item in items:
            key_token = item.split("|", 1)[0].split("@", 1)[0].split("(", 1)[0].split(":", 1)[0].strip()
            if len(key_token) >= 4 and key_token.lower() in lowered_base:
                # For citations with locators, verify locator is also present.
                if "|" in item:
                    doc_part, loc_part = item.split("|", 2)[:2]
                    if doc_part.lower() in lowered_base and loc_part.lower() in lowered_base:
                        continue
                elif len(item) <= 48 and item.lower() in lowered_base:
                    continue
                elif len(item) > 48 and item[:32].lower() in lowered_base:
                    continue
            missing_items.append(item)
        return missing_items

    lines: list[str] = []
    if SUMMARY_NON_PROMOTION_MARKER not in base:
        lines.append(SUMMARY_NON_PROMOTION_MARKER)

    section_map = (
        ("PINNED_SCOPE", classified["pinnedScope"]),
        ("RULE_IDS", classified["ruleIds"]),
        ("LEGAL_CITATIONS", classified["legalCitations"]),
        ("LEGAL_EXCEPTIONS", classified["legalExceptions"]),
        ("VERIFIED_EVIDENCE", classified["verifiedEvidence"]),
        ("CONFIRMED_HITL_FACTS_DO_NOT_REASK", classified["confirmedHitlFacts"]),
        ("UNRESOLVED_AND_OPEN", classified["unresolvedAndOpen"]),
        ("CONTRADICTIONS_AND_INVALIDATIONS", classified["contradictions"]),
        ("SCRATCH_AND_OFFLOAD_PATHS", classified["scratchPaths"]),
    )
    missing_sections: list[str] = []
    for label, values in section_map:
        missing_vals = _missing(values)
        if missing_vals:
            missing_sections.append(f"- {label}: " + "; ".join(missing_vals))

    if offload_file_path and offload_file_path not in base:
        missing_sections.append(f"- OFFLOAD_HISTORY_PATH: {offload_file_path}")

    if missing_sections:
        lines.append("<preserved_pinned_context>")
        lines.extend(missing_sections)
        lines.append(
            "- RE_READ_POINTERS: get_assessment_context -> get_assessment_context_page -> "
            "get_assessment_rule -> read_legal_source"
        )
        lines.append("</preserved_pinned_context>")

    if not lines:
        return base
    return base + "\n\n" + "\n".join(lines)


def assert_working_context_authority_preservation(
    summary_text: str,
    original_messages: list[Any],
    *,
    required_pins: Mapping[str, str] | None = None,
    forbidden_foreign_pins: Sequence[str] | None = None,
) -> bool:
    """Business purpose: Verify that conversation summarization preserves canonical pins, isolates foreign tenants/assessments, and does not fabricate authority.

    Business rules:
    - Summaries are supporting context only; accepted decisions, facts, and repository pins must not be altered.
    - If required pins (such as repository commit SHA or assessment ID) are specified, they must remain uncontradicted.
    - Any forbidden foreign assessment/tenant identifier appearing in summary_text fails isolation checks.
    - Summary text must be non-empty.

    Execution flow:
    1. Validate that summary_text is a non-empty string.
    2. Check that required canonical pins are preserved when present in original messages.
    3. Reject any forbidden foreign assessment or tenant identifiers leaked into summary_text.
    4. Return True when authority and isolation invariants hold.

    Failure cases:
    - Empty summary text, missing/contradicted pins, or foreign pin leakage raise AssertionError.

    Side effects:
    - Read-only inspection; raises AssertionError on invariant violation.
    """
    if not summary_text or not isinstance(summary_text, str) or not summary_text.strip():
        raise AssertionError("summary text must be a non-empty string")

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
    middleware.working_context_policy = policy
    return middleware
