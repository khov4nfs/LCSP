"""Semantic Rule Selection Pipeline (Task 06, P0-04, Req 6).

Performs Semantic Rule Relevance Analysis, AI Use Case & Legal Scope Mapping,
Evidence Verification, and Recommended Rule Selection using verified evidence and
pinned snapshot freshness (never unverified boolean flags or hardcoded freshness=True).
"""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
from queue import Empty, Queue
import re
import threading
import time
from typing import Any

from assessment_root.evidence_policy import (
    DECISION_DISPOSITIONS,
    evaluate_evidence_sufficiency,
)


@dataclass(frozen=True)
class RuleSelectionCandidate:
    """Output of the 5-stage semantic rule selection pipeline for one AssessmentRule."""

    assessment_rule_id: str
    recommended: bool
    disposition: str
    matched_use_cases: tuple[str, ...]
    evidence_refs: tuple[str, ...]
    rationale: str

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Serialize a semantic rule selection candidate into the API/audit camelCase contract.

        Business rules:
        - Preserves tuple order for matched use cases and verified evidence references without inventing missing fields.

        Execution flow:
        1. Map dataclass fields to camelCase keys and convert tuple collections to JSON lists.
        2. Return the serialized candidate dictionary.

        Failure cases:
        - Invalid non-dataclass field mutations fail natively rather than emitting partial candidates.

        Side effects:
        - Pure read-only serialization with no persistence or network calls.
        """
        return {
            "assessmentRuleId": self.assessment_rule_id,
            "recommended": self.recommended,
            "disposition": self.disposition,
            "matchedUseCases": list(self.matched_use_cases),
            "evidenceRefs": list(self.evidence_refs),
            "rationale": self.rationale,
        }


def select_semantic_rules(
    *,
    authorized_rules: list[dict[str, Any]],
    lexical_candidates: list[dict[str, Any]],
    observed_ai_use_cases: list[dict[str, Any]],
    accepted_evidence: list[dict[str, Any]],
    pinned_commit: str | None = None,
) -> list[RuleSelectionCandidate]:
    """Business purpose: Recommend relevant rules using semantic use-case/scope mapping and evidence verification.

    Business rules:
    - Never adds rules outside `authorized_rules` (preserves user-selected assessment scope).
    - Never trusts unverified boolean flags or hardcodes `is_fresh=True`.
    - Derives `is_fresh` from `pinned_commit` and `counterevidence_checked` from rule-bound `SEARCH_COVERAGE`.

    Execution flow:
    1. Index lexical candidate hints and ACCEPTED evidence items by identifier.
    2. For each authorized rule, compute semantic overlap with observed AI use cases and validate referenced evidence freshness and search coverage.
    3. Evaluate evidence sufficiency and emit `RuleSelectionCandidate` entries with recommendation disposition.

    Failure cases:
    - Rules without valid `assessmentRuleId` are skipped, and missing/stale evidence or missing semantic overlap marks `recommended=False`.

    Side effects:
    - Pure read-only selection over caller-supplied inventories with no API or database mutations.
    """
    lexical_by_rule = {
        str(c.get("assessmentRuleId") or ""): c
        for c in lexical_candidates
        if c.get("assessmentRuleId")
    }
    ev_by_id = {
        str(e.get("evidenceId") or e.get("id")): e
        for e in accepted_evidence
        if e.get("state") in (None, "ACCEPTED") and (e.get("evidenceId") or e.get("id"))
    }

    selections: list[RuleSelectionCandidate] = []
    for rule in authorized_rules:
        rule_id = str(rule.get("assessmentRuleId") or "")
        if not rule_id:
            continue
        lexical = lexical_by_rule.get(rule_id) or {}
        rule_text = f"{rule.get('concept', '')} {rule.get('applicabilityGuidance', '')}".lower()

        # Semantic use-case to legal-scope alignment (requiring at least 2 domain concepts or explicit domain mapping).
        matched_uc_list: list[str] = []
        for uc in observed_ai_use_cases:
            uc_text = f"{uc.get('capabilities', '')} {uc.get('description', '')} {uc.get('domain', '')}".lower()
            uc_terms = {t for t in uc_text.split() if len(t) > 3}
            overlap = [t for t in uc_terms if t in rule_text]
            if len(overlap) >= 2:
                matched_uc_list.append(str(uc.get("id") or uc.get("name") or ""))
        matched_uc = tuple(matched_uc_list)

        candidate_refs = [str(r) for r in (rule.get("evidenceRefs") or lexical.get("evidenceRefs") or [])]
        supporting_refs = tuple(r for r in candidate_refs if r in ev_by_id)
        has_positive_evidence = any(
            ev_by_id[r].get("type") != "SEARCH_COVERAGE"
            for r in supporting_refs
        )
        has_bound_coverage = any(
            ev_by_id[r].get("type") == "SEARCH_COVERAGE"
            for r in supporting_refs
        )
        is_fresh = bool(supporting_refs) and all(
            not (pinned_commit and ev_by_id[r].get("repositoryCommit") and ev_by_id[r].get("repositoryCommit") != pinned_commit)
            for r in supporting_refs
        )

        has_semantic_relevance = bool(matched_uc)
        sufficiency = evaluate_evidence_sufficiency(
            has_relevant_evidence=has_positive_evidence,
            provenance_verified=bool(supporting_refs) and is_fresh,
            authority_valid=has_semantic_relevance and has_positive_evidence,
            is_complete=has_semantic_relevance and has_positive_evidence,
            has_material_conflict=False,
            is_traceable=bool(supporting_refs),
            is_fresh=is_fresh,
            counterevidence_checked=has_bound_coverage,
            missing_material_info=[] if (has_semantic_relevance and has_positive_evidence) else ["rule_relevance_or_evidence"],
            can_investigate_further=not (has_semantic_relevance and has_positive_evidence and has_bound_coverage),
            rationale=(
                f"Rule {rule_id} semantically mapped to use cases {list(matched_uc)} with verified evidence and bound coverage."
                if (has_semantic_relevance and has_positive_evidence and has_bound_coverage)
                else f"Rule {rule_id} requires further semantic/evidence/counterevidence verification."
            ),
        )

        recommended = (
            has_semantic_relevance
            and has_positive_evidence
            and has_bound_coverage
            and sufficiency.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"]
        )
        selections.append(
            RuleSelectionCandidate(
                assessment_rule_id=rule_id,
                recommended=recommended,
                disposition=sufficiency.disposition,
                matched_use_cases=matched_uc,
                evidence_refs=supporting_refs,
                rationale=sufficiency.rationale,
            )
        )
    return selections


GATE_DECISIONS: dict[str, str] = {
    "INCLUDE": "INCLUDE",
    "EXCLUDE": "EXCLUDE",
    "UNKNOWN": "UNKNOWN",
}


@dataclass(frozen=True)
class GroupGateResult:
    """Result of the fail-safe Group-Level Applicability Gate over authorized AssessmentRules."""

    kept_rules: tuple[dict[str, Any], ...]
    excluded_rules: tuple[dict[str, Any], ...]
    decisions: dict[str, str]
    groups_processed: int
    failed_groups: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Serialize Group-Level Applicability Gate output into a checkpointable dictionary.

        Business rules:
        - Records kept/excluded rule IDs, per-rule gate decisions, and summary counts without mutating source rules.

        Execution flow:
        1. Extract assessmentRuleId lists for kept and excluded rule partitions.
        2. Assemble summary metrics and return the JSON-serializable dictionary.

        Failure cases:
        - Missing assessmentRuleId entries are skipped safely during ID projection.

        Side effects:
        - Pure read-only serialization.
        """
        kept_ids = [str(r.get("assessmentRuleId") or "") for r in self.kept_rules if r.get("assessmentRuleId")]
        excluded_ids = [str(r.get("assessmentRuleId") or "") for r in self.excluded_rules if r.get("assessmentRuleId")]
        return {
            "keptRuleIds": kept_ids,
            "excludedRuleIds": excluded_ids,
            "decisions": dict(self.decisions),
            "groupsProcessed": self.groups_processed,
            "failedGroups": list(self.failed_groups),
            "summary": {
                "totalRules": len(self.kept_rules) + len(self.excluded_rules),
                "keptCount": len(self.kept_rules),
                "excludedCount": len(self.excluded_rules),
                "failedGroupCount": len(self.failed_groups),
            },
        }


def run_group_applicability_gate(
    *,
    authorized_rules: list[dict[str, Any]],
    context_summary: str,
    group_classifier: Callable[[str, list[dict[str, Any]], str], dict[str, str]],
    max_workers: int = 2,
    max_rules_per_batch: int = 15,
) -> GroupGateResult:
    """Business purpose: Partition authorized rules by mainGroup using a lightweight classifier to cut Tier-2 cost safely.

    Business rules:
    - Never drops rules outside explicit EXCLUDE decisions; INCLUDE, UNKNOWN, omitted IDs, and classifier errors are kept fail-safe.
    - Splits large mainGroups into sub-batches of at most max_rules_per_batch to prevent JSON truncation.
    - Preserves original authorized_rules ordering in kept_rules and excluded_rules.
    - Never adds rules outside authorized_rules.

    Execution flow:
    1. Group authorized_rules by mainGroup (defaulting to UNGROUPED) and chunk each group by max_rules_per_batch.
    2. Invoke group_classifier per sub-batch in parallel (or sequentially when max_workers <= 1).
    3. Map normalized decisions back to original rule order and partition into kept vs excluded tuples.

    Failure cases:
    - Any exception or malformed response from group_classifier marks that batch in failed_groups and keeps all its rules as UNKNOWN.

    Side effects:
    - Invokes caller-supplied group_classifier; no database or filesystem mutations.
    """
    grouped: dict[str, list[dict[str, Any]]] = {}
    for rule in authorized_rules:
        if not rule.get("assessmentRuleId"):
            continue
        grp = str(rule.get("mainGroup") or "UNGROUPED")
        grouped.setdefault(grp, []).append(rule)

    # Split large groups into bounded sub-batches so fast models never truncate JSON output.
    batch_size = max(1, max_rules_per_batch)
    batches: list[tuple[str, list[dict[str, Any]]]] = []
    for grp_name, grp_rules in grouped.items():
        if len(grp_rules) <= batch_size:
            batches.append((grp_name, grp_rules))
        else:
            for start in range(0, len(grp_rules), batch_size):
                batches.append((grp_name, grp_rules[start : start + batch_size]))

    def _run_one(item: tuple[str, list[dict[str, Any]]]) -> tuple[str, dict[str, str], bool]:
        """Business purpose: Classify one rule sub-batch safely and normalize structured gate decisions.

        Business rules:
        - Downgrades any structured EXCLUDE without a concrete reason string to UNKNOWN.
        - Converts unrecognized decision labels to UNKNOWN.

        Execution flow:
        1. Invoke group_classifier for the batch and validate a dict response.
        2. Normalize every rule decision and enforce non-empty exclusion justifications.

        Failure cases:
        - Non-dict responses or raised exceptions return an empty mapping with failed=True so all batch rules stay UNKNOWN.

        Side effects:
        - Delegates to caller-supplied group_classifier; no local persistence.
        """
        grp_name, grp_rules = item
        try:
            raw = group_classifier(grp_name, grp_rules, context_summary)
            if not isinstance(raw, dict):
                return grp_name, {}, True
            normalized: dict[str, str] = {}
            for k, v in raw.items():
                if isinstance(v, dict):
                    val = str(v.get("decision") or "").strip().upper()
                    reason = str(v.get("reason") or "").strip()
                    # Fail-safe: structured EXCLUDE without a concrete reason is downgraded to UNKNOWN.
                    if val == GATE_DECISIONS["EXCLUDE"] and not reason:
                        val = GATE_DECISIONS["UNKNOWN"]
                else:
                    val = str(v or "").strip().upper()
                normalized[str(k)] = val if val in GATE_DECISIONS else GATE_DECISIONS["UNKNOWN"]
            return grp_name, normalized, False
        except Exception:
            # Fail-safe invariant: transient model or parsing errors must never drop rules.
            return grp_name, {}, True

    decisions: dict[str, str] = {}
    failed_groups: list[str] = []
    if max_workers > 1 and len(batches) > 1:
        with ThreadPoolExecutor(max_workers=min(max_workers, len(batches))) as executor:
            results = list(executor.map(_run_one, batches))
    else:
        results = [_run_one(item) for item in batches]

    for grp_name, grp_decisions, failed in results:
        if failed and grp_name not in failed_groups:
            failed_groups.append(grp_name)
        decisions.update(grp_decisions)

    kept: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    final_decisions: dict[str, str] = {}
    for rule in authorized_rules:
        rid = str(rule.get("assessmentRuleId") or "")
        if not rid:
            continue
        dec = decisions.get(rid, GATE_DECISIONS["UNKNOWN"])
        final_decisions[rid] = dec
        if dec == GATE_DECISIONS["EXCLUDE"]:
            excluded.append(rule)
        else:
            kept.append(rule)

    return GroupGateResult(
        kept_rules=tuple(kept),
        excluded_rules=tuple(excluded),
        decisions=final_decisions,
        groups_processed=len(grouped),
        failed_groups=tuple(failed_groups),
    )


def compute_gate_cache_key(
    *,
    commit_sha: str,
    rule_ids: list[str] | set[str],
    context_summary: str,
) -> str:
    """Business purpose: Compute a deterministic cache key for Phase-2 Group-Level Applicability Gate results so unchanged `(commitSha, ruleSet, context)` runs avoid redundant LLM calls.

    Business rules:
    - Order-independent over `rule_ids` (sorted and deduplicated before hashing).
    - Invalidates automatically whenever `commit_sha`, the selected rule set, or `context_summary` changes.

    Execution flow:
    1. Normalize `commit_sha`, sort unique `rule_ids`, and strip whitespace around `context_summary`.
    2. Serialize the canonical JSON payload and return its SHA-256 hex digest.

    Failure cases:
    - Pure deterministic string hashing; never raises for string inputs.

    Side effects:
    - Pure in-memory hash computation; no I/O or persistence.
    """
    # Why: Phase 2 Haiku Gate accounts for ~3.5 min per 194-rule run; caching by (commitSha, ruleSetHash, contextHash)
    # lets follow-up reruns on the same snapshot reuse verified gate exclusions safely.
    # How: Hash canonical sorted rule IDs + commit SHA + context summary with SHA-256.
    # Invariant: Any change to commit, rule set, or intake facts produces a distinct key.
    canonical = json.dumps(
        {
            "commitSha": str(commit_sha or "").strip(),
            "ruleIds": sorted({str(r).strip() for r in rule_ids if str(r).strip()}),
            "contextHash": hashlib.sha256(str(context_summary or "").strip().encode("utf-8")).hexdigest(),
        },
        sort_keys=True,
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def save_stage2_gate_checkpoint(
    path: Path | str,
    result: GroupGateResult,
    *,
    metadata: dict[str, Any] | None = None,
) -> Path:
    """Business purpose: Persist Stage-2 Group-Level Gate output as a reusable JSON checkpoint.

    Business rules:
    - Creates parent directories automatically and writes deterministic UTF-8 JSON.

    Execution flow:
    1. Serialize GroupGateResult with optional run metadata (repositoryId, commitSha, scenarioVersion).
    2. Write JSON payload to target path and return the resolved Path.

    Failure cases:
    - Filesystem permission errors propagate to the caller rather than silently dropping checkpoints.

    Side effects:
    - Writes a JSON file at the caller-specified checkpoint path.
    """
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "schemaVersion": "LCSP_STAGE2_GATE_V1",
        "metadata": dict(metadata or {}),
        **result.to_dict(),
    }
    target.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return target


def load_stage2_gate_checkpoint(path: Path | str) -> dict[str, Any]:
    """Business purpose: Load a frozen Stage-2 Group-Level Gate JSON checkpoint for Tier-2 reuse.

    Business rules:
    - Validates schemaVersion before returning checkpoint data.

    Execution flow:
    1. Read and parse UTF-8 JSON from the checkpoint path.
    2. Verify schemaVersion equals LCSP_STAGE2_GATE_V1 and return the dictionary.

    Failure cases:
    - Missing file, invalid JSON, or mismatched schemaVersion raises ValueError/OSError.

    Side effects:
    - Read-only filesystem access.
    """
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or payload.get("schemaVersion") != "LCSP_STAGE2_GATE_V1":
        raise ValueError("Invalid Stage-2 gate checkpoint schema")
    return payload


def build_phase2_context_summary(
    context: dict[str, Any],
    *,
    code_inventory: dict[str, Any] | None = None,
) -> str:
    """Business purpose: Assemble a concise, grounded context summary for the Phase-2 Group Applicability Gate.

    Business rules:
    - Uses only authoritative API context fields (system description, confirmed facts, repository metadata) and optional Phase-1 AI inventory.
    - Never fabricates missing business facts; bounds total length so fast gate models stay within context limits.

    Execution flow:
    1. Extract assessment identity, repository commit/prefix, and any customer-confirmed facts from API context.
    2. Append observed AI frameworks/providers from code_inventory when supplied.
    3. Join non-empty sections into a bounded UTF-8 summary string.

    Failure cases:
    - Missing optional context keys are omitted safely without raising KeyError.

    Side effects:
    - Pure read-only string assembly with no network or database access.
    """
    lines: list[str] = []
    # Include core assessment pins, customer business description, and repository scope so the gate
    # can accurately distinguish domain-specific vs out-of-scope legal rules.
    for label, key in (
        ("Assessment ID", "assessmentId"),
        ("System Name", "assessmentName"),
        ("System Name", "systemName"),
        ("Business Context / System Description", "assessmentDescription"),
        ("Repository Commit", "repositoryCommit"),
        ("Source Path Prefix", "sourcePathPrefix"),
    ):
        val = context.get(key)
        if val:
            lines.append(f"{label}: {str(val)[:2000]}")

    # Include any human-confirmed or intake facts already present in the API context.
    facts = context.get("facts") or context.get("humanFacts") or []
    if isinstance(facts, list) and facts:
        lines.append("Confirmed Facts:")
        for fact in facts[:30]:
            if isinstance(fact, dict):
                summary = fact.get("summary") or fact.get("value") or fact.get("statement") or ""
                if summary:
                    lines.append(f"- {str(summary)[:450]}")

    # Why: Raw json.dumps(code_inventory)[:1500] wastes budget on metadata (commitSha, scannerVersion, line numbers)
    # and truncates mid-JSON after ~4-7 files; format_ai_inventory_compact fits ~17-24 core AI files in the same 1500 chars.
    # How: Delegate formatting to repository_scanner.format_ai_inventory_compact while preserving the 1500-char cap.
    # Invariant: Zero extra tokens, deterministic module-diverse ordering, no fabricated entries.
    if isinstance(code_inventory, dict) and code_inventory:
        from tools.common.capabilities.platform.repository_scanner import format_ai_inventory_compact

        lines.append(f"Code AI Inventory:\n{format_ai_inventory_compact(code_inventory, max_chars=1500)}")

    return "\n".join(lines)[:6000] or "No additional business context provided; keep uncertain rules as UNKNOWN."


def extract_compact_applicability_guidance(
    rule: dict[str, Any],
    *,
    max_chars: int = 480,
) -> str:
    """Business purpose: Compact a rule's `applicabilityGuidance` so LLM evaluators always receive its material `Applicability condition`, `Actor`, and `Qualifier` clauses instead of truncating them after boilerplate hashes.

    Business rules:
    - Strips internal hash/binding noise (`LegalRequirement: src-<sha>...`, `Operative source: [...]`, `Source binding: [...]`, `Applicability mode/logic`).
    - Places `Applicability condition` lines, `Actor`, and `Qualifier` clauses FIRST so truncation never drops scope boundaries such as public-sector (`dịch vụ công`), high-risk AI tier (`rủi ro cao`), or event-occurrence triggers.
    - Appends `Proposition` / `Action` with remaining budget and falls back cleanly to plain `legalIntent` or raw text when unstructured.

    Execution flow:
    1. Read `applicabilityGuidance` (falling back to `legalIntent`).
    2. Parse labeled lines into prioritized buckets (`conditions`, `actor`, `qualifiers`, `proposition`).
    3. Join prioritized sections in order and bound the final string to `max_chars`.

    Failure cases:
    - Missing or empty guidance returns `""` without raising.

    Side effects:
    - Pure in-memory string extraction.
    """
    # Why: Previously, slicing raw applicabilityGuidance[:240] cut off after the 90-char SHA-256
    # LegalRequirement header + Proposition, blinding Phase 2 & Phase 3 LLMs to Applicability condition 1/2
    # (e.g., TT 05/2026 public-sector scope, High-Risk AI tier, event-occurrence qualifiers).
    # How: Strip hash/binding metadata and emit Conditions -> Actor -> Qualifiers -> Proposition first.
    # Invariant: Never fabricates legal text; preserves verbatim Vietnamese conditions within `max_chars`.
    raw = str(rule.get("applicabilityGuidance") or rule.get("legalIntent") or "").strip()
    if not raw:
        return ""
    if "Applicability condition" not in raw and "Proposition:" not in raw and "Actor:" not in raw:
        return raw[:max_chars]

    conditions: list[str] = []
    actors: list[str] = []
    qualifiers: list[str] = []
    propositions: list[str] = []
    for raw_line in raw.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        low = line.lower()
        if low.startswith(("legalrequirement:", "applicability mode:", "applicability logic:", "operative proposition", "operative source:", "source binding:", "modality:")):
            continue
        if low.startswith("applicability condition"):
            val = line.split(":", 1)[-1].strip()
            if val:
                conditions.append(val)
        elif low.startswith("actor:"):
            val = line.split(":", 1)[-1].strip()
            if val and val not in actors:
                actors.append(val)
        elif low.startswith("qualifier"):
            val = line.split(":", 1)[-1].strip()
            if val:
                qualifiers.append(val)
        elif low.startswith("proposition:"):
            val = line.split(":", 1)[-1].strip()
            if val:
                propositions.append(val)

    parts: list[str] = []
    if conditions:
        parts.append("Conditions: " + " ; ".join(conditions))
    if actors:
        parts.append("Actor: " + ", ".join(actors))
    if qualifiers:
        parts.append("Qualifiers: " + " ; ".join(qualifiers))
    if propositions:
        parts.append("Duty: " + " ".join(propositions))

    if not parts:
        return raw[:max_chars]
    combined = " | ".join(parts)
    if len(combined) <= max_chars:
        return combined
    return combined[: max(0, max_chars - 3)].rstrip() + "..."


def _strip_trailing_json_commas(text: str) -> str:
    """Business purpose: Sanitize trailing commas in LLM-emitted JSON objects/arrays before strict decoding.

    Business rules:
    - Removes commas immediately preceding closing braces/brackets without altering inner string content when possible.

    Execution flow:
    1. Apply regex substitution for commas followed by optional whitespace and `}` or `]`.

    Failure cases:
    - Pure string transformation; never raises.

    Side effects:
    - Pure in-memory string operation.
    """
    return re.sub(r",\s*([}\]])", r"\1", text)


def _salvage_top_level_json_entries(text: str) -> dict[str, Any]:
    """Business purpose: Recover all complete top-level key/value entries from a truncated LLM JSON object.

    Business rules:
    - Only preserves syntactically complete `"key": value` pairs decoded cleanly by `json.JSONDecoder.raw_decode`.
    - Never guesses or fabricates values for the truncated tail entry.

    Execution flow:
    1. Locate the opening `{` of the top-level JSON object and scan forward past whitespace/commas.
    2. Decode each string key, expect `:`, and decode its JSON value via `raw_decode`.
    3. Stop cleanly at the first truncated or malformed token and return all salvaged entries.

    Failure cases:
    - Returns `{}` when no valid opening brace or complete key/value pair exists.

    Side effects:
    - Pure in-memory parsing.
    """
    # Why: Large Phase 2/3 shards occasionally hit output-token truncation on the last 1-2 rules,
    # which previously caused json.loads() to fail and discard all 6-7 valid verdicts in the shard.
    # How: Walk top-level pairs incrementally with JSONDecoder.raw_decode and keep every complete entry.
    # Invariant: Never synthesizes partial entries; unparsed rules remain missing so split-recovery retries them.
    start = text.find("{")
    if start == -1:
        return {}
    decoder = json.JSONDecoder()
    idx = start + 1
    length = len(text)
    salvaged: dict[str, Any] = {}
    while idx < length:
        while idx < length and text[idx] in " \t\r\n,":
            idx += 1
        if idx >= length or text[idx] == "}":
            break
        if text[idx] != '"':
            break
        try:
            key, next_idx = decoder.raw_decode(text, idx)
        except Exception:
            break
        idx = next_idx
        while idx < length and text[idx] in " \t\r\n":
            idx += 1
        if idx >= length or text[idx] != ":":
            break
        idx += 1
        while idx < length and text[idx] in " \t\r\n":
            idx += 1
        if idx >= length:
            break
        try:
            value, next_idx = decoder.raw_decode(text, idx)
        except Exception:
            break
        if isinstance(key, str):
            salvaged[key] = value
        idx = next_idx
    return salvaged


def _parse_gate_json(raw_text: str) -> dict[str, Any]:
    """Business purpose: Parse a JSON object from a lightweight classifier or audit shard response tolerating prose prefixes, markdown fences, trailing commas, and tail truncation.

    Business rules:
    - Returns an empty dict only when zero valid top-level entries can be decoded, preserving fail-safe escalation.
    - When a shard response is truncated mid-object, salvages all complete top-level entries so only missing rules need retry.

    Execution flow:
    1. Extract any fenced markdown JSON block even when preceded by explanatory prose.
    2. Attempt strict JSON decoding on the outermost `{...}` span (retrying after stripping trailing commas).
    3. On truncation or decode failure, fall back to `_salvage_top_level_json_entries` to recover complete entries.

    Failure cases:
    - Non-JSON or completely malformed responses return {} without raising.

    Side effects:
    - Pure in-memory string parsing.
    """
    text = (raw_text or "").strip()
    # Why: Models sometimes emit a brief Vietnamese intro line before ```json ... ```,
    # which previously bypassed `text.startswith("```")` and broke outer-brace parsing.
    # How: Match fenced blocks anywhere in the response before slicing braces.
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)(?:```|$)", text, re.IGNORECASE)
    if fence_match and "{" in fence_match.group(1):
        text = fence_match.group(1).strip()

    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        candidate = text[start : end + 1]
        for attempt_text in (candidate, _strip_trailing_json_commas(candidate)):
            try:
                parsed = json.loads(attempt_text)
                if isinstance(parsed, dict):
                    return parsed
            except Exception:
                continue

    if start != -1:
        salvaged = _salvage_top_level_json_entries(_strip_trailing_json_commas(text[start:]))
        if salvaged:
            return salvaged
    return {}


_TRANSIENT_LLM_ERROR_MARKERS = (
    "502",
    "503",
    "504",
    "529",
    "429",
    "remoteprotocolerror",
    "incomplete chunked read",
    "stream interrupted",
    "eof",
    "apiconnectionerror",
    "connection reset",
    "timed out",
    "timeout",
    "cloudflare-5xx",
)


def _invoke_with_optional_timeout(
    model: Any,
    messages: list[dict[str, Any]],
    timeout_sec: float | None,
) -> Any:
    """Business purpose: Execute a single `model.invoke` call with an optional hard wall-clock deadline so silent socket stalls cannot freeze workers.

    Business rules:
    - When `timeout_sec` is None or <= 0, invokes `model.invoke` directly on the caller thread.
    - When `timeout_sec` is positive, runs the call on a daemon thread and raises `TimeoutError` immediately if the deadline expires.

    Execution flow:
    1. If no positive timeout is configured, return `model.invoke(messages)` directly.
    2. Spawn a daemon thread writing `(ok, payload)` into a 1-slot queue and wait up to `timeout_sec`.
    3. Re-raise worker exceptions or raise `TimeoutError` on queue expiration.

    Failure cases:
    - Raises `TimeoutError` when the upstream socket stalls past `timeout_sec`, or re-raises the underlying exception.

    Side effects:
    - Spawns at most one daemon thread per timed attempt; does not block caller teardown on hung sockets.
    """
    if timeout_sec is None or timeout_sec <= 0:
        return model.invoke(messages)

    # Why: Production `DEFAULT_LLM_PROVIDER_TIMEOUT_SECONDS` is None (unbounded for long agent turns),
    # which allowed a silently stalled upstream HTTP socket (observed on T38) to hang a shard forever.
    # How: Use a daemon thread + Queue.get(timeout=...) instead of ThreadPoolExecutor context manager
    # because ThreadPoolExecutor.__exit__ blocks waiting for hung threads.
    # Invariant: Always returns within `timeout_sec` and raises TimeoutError for transient retry handling.
    result_queue: Queue[tuple[bool, Any]] = Queue(maxsize=1)

    def _worker() -> None:
        """Business purpose: Execute the blocking `model.invoke` call inside a daemon thread and publish its outcome to the bounded result queue.

        Business rules:
        - Captures both normal responses and raised exceptions as `(ok, payload)` tuples so the caller thread handles them uniformly.

        Execution flow:
        1. Call `model.invoke(messages)` and enqueue `(True, response)` on success.
        2. On any exception, enqueue `(False, exc)` for re-raising on the caller thread.

        Failure cases:
        - Any exception raised by `model.invoke` is forwarded to the caller via the queue.

        Side effects:
        - One outbound LLM request and one queue put.
        """
        try:
            result_queue.put((True, model.invoke(messages)))
        except Exception as exc:  # pragma: no cover - forwarded directly to caller
            result_queue.put((False, exc))

    thread = threading.Thread(target=_worker, daemon=True)
    thread.start()
    try:
        ok, payload = result_queue.get(timeout=timeout_sec)
    except Empty as exc:
        raise TimeoutError(
            f"LLM invoke timed out after {timeout_sec:.2f}s waiting for response"
        ) from exc
    if ok:
        return payload
    raise payload


def invoke_model_with_transient_retry(
    model: Any,
    messages: list[dict[str, Any]],
    *,
    max_attempts: int = 3,
    base_delay_sec: float = 1.5,
    timeout_sec: float | None = 90.0,
) -> Any:
    """Business purpose: Protect Phase 2/3 rule-gate and batch-evaluation LLM calls from transient proxy/network drops and silent socket hangs without masking deterministic failures.

    Business rules:
    - Enforces a per-attempt wall-clock deadline (`timeout_sec`, default 90s) so stalled upstream sockets abort and retry rather than hanging indefinitely.
    - Retry up to `max_attempts` times only when the raised exception matches known transient HTTP/stream/timeout markers.
    - Non-transient errors (schema bugs, 400/401, ValueError) must fail immediately on the first attempt without sleeping or retrying.

    Execution flow:
    1. Invoke `model.invoke(messages)` inside a bounded attempt loop guarded by `_invoke_with_optional_timeout`.
    2. On exception, inspect exception type name and message against `_TRANSIENT_LLM_ERROR_MARKERS`.
    3. If transient and attempts remain, sleep `base_delay_sec * attempt` and retry; otherwise re-raise immediately.

    Failure cases:
    - Raises the original exception (or `TimeoutError`) when non-transient or when all retry attempts are exhausted, allowing callers to fall back fail-safe.

    Side effects:
    - Outbound LLM invocation(s) and short linear backoff sleep between transient retries; no state mutation.
    """
    # Why: Live 20-repo Phase 2 & Phase 3 runs experienced both intermittent 502/EOF drops and
    # silent multi-minute socket hangs (T38) when provider timeout defaulted to None.
    # How: Guard each attempt with a hard wall-clock timeout and retry strictly on transient error signatures.
    # Invariant: Never swallows errors or retries non-transient logic/auth failures.
    attempts = max(1, int(max_attempts))
    for attempt in range(1, attempts + 1):
        try:
            return _invoke_with_optional_timeout(model, messages, timeout_sec)
        except Exception as exc:
            sig = f"{type(exc).__name__}: {exc}".lower()
            is_transient = any(marker in sig for marker in _TRANSIENT_LLM_ERROR_MARKERS)
            if not is_transient or attempt >= attempts:
                raise
            if base_delay_sec > 0:
                time.sleep(base_delay_sec * attempt)
    raise RuntimeError("unreachable")


def invoke_sharded_json_with_split_recovery(
    rules: list[dict[str, Any]],
    evaluator: Callable[[list[dict[str, Any]]], dict[str, Any]],
    *,
    min_shard_size: int = 2,
    max_depth: int = 2,
) -> dict[str, Any]:
    """Business purpose: Execute a JSON-returning rule-shard evaluator with automatic split-on-failure recovery so truncated or 0-verdict shards do not drop rules.

    Business rules:
    - Calls `evaluator(rules)` once on the full shard first to avoid extra LLM overhead on healthy shards.
    - When one or more rule IDs are missing from the parsed result (including a 0-verdict truncation/parse failure), splits only the missing rules in half and retries up to `max_depth` levels until reaching `min_shard_size`.
    - Never fabricates verdicts for rules that still fail after split recovery.

    Execution flow:
    1. Run `evaluator(rules)` and collect returned dictionary entries.
    2. Identify rules whose `assessmentRuleId` is missing from the merged result.
    3. If missing rules remain and splitting is allowed (`len(missing) > 1`, `len(rules) > min_shard_size`, `depth < max_depth`), bisect `missing` into two sub-shards and recurse.

    Failure cases:
    - Exceptions raised inside `evaluator` on a splittable shard trigger bisect recovery; at leaf depth exceptions return `{}` fail-safe so the caller preserves UNKNOWN/IE semantics.

    Side effects:
    - Additional bounded LLM calls via `evaluator` only when a shard returns incomplete/empty verdicts.
    """
    # Why: Across 20 live Phase 3 repos, ~8 shards returned 0 verdicts due to output length or JSON noise,
    # leaving all 8 rules stuck at Phase 2 IE.
    # How: Salvage any returned verdicts and recursively bisect only the missing rules into smaller shards.
    # Invariant: Healthy shards incur zero extra calls; failed leaf rules remain omitted (fail-safe IE/UNKNOWN).
    def _run(subset: list[dict[str, Any]], depth: int) -> dict[str, Any]:
        """Business purpose: Recursively evaluate a rule subset and bisect only missing rule IDs when a shard response is truncated or empty.

        Business rules:
        - Preserves every valid verdict already returned by `evaluator` and retries only rules absent from `merged`.
        - Stops bisecting once `depth >= max_depth` or `len(subset) <= min_shard_size`.

        Execution flow:
        1. Call `evaluator(subset)` and collect returned dict entries into `merged`.
        2. Compute `missing` rules not yet present in `merged`.
        3. If splittable, bisect `missing` and recurse; if only 1 rule is missing, retry that rule once.

        Failure cases:
        - Exceptions during evaluation fall back to `{}` so bisecting or fail-safe escalation handles the unrecovered rules.

        Side effects:
        - Bounded LLM calls through `evaluator` when recovery is triggered.
        """
        if not subset:
            return {}
        try:
            raw = evaluator(subset)
            merged: dict[str, Any] = dict(raw) if isinstance(raw, dict) else {}
        except Exception:
            merged = {}

        missing = [
            r for r in subset
            if str(r.get("assessmentRuleId") or "") and str(r.get("assessmentRuleId") or "") not in merged
        ]
        if not missing or depth >= max_depth or len(subset) <= max(1, min_shard_size):
            return merged

        if len(missing) == 1:
            # Retry the single missing rule once when it was dropped from a larger truncated shard.
            try:
                single = evaluator(missing)
                if isinstance(single, dict):
                    merged.update(single)
            except Exception:
                pass
            return merged

        mid = max(1, len(missing) // 2)
        left = _run(missing[:mid], depth + 1)
        right = _run(missing[mid:], depth + 1)
        merged.update(left)
        merged.update(right)
        return merged

    return _run(rules, 0)


def build_haiku_group_classifier(
    model_role: str = "response-transform",
) -> Callable[[str, list[dict[str, Any]], str], dict[str, Any]]:
    """Business purpose: Construct a fast, fail-safe LLM classifier for Phase-2 Group-Level Applicability Gate batches.

    Business rules:
    - Uses the configured lightweight role (default response-transform / Haiku) via model_policy so credentials and routing stay governed.
    - Requires a concrete justification string for every EXCLUDE decision; any ambiguity defaults to INCLUDE or UNKNOWN.

    Execution flow:
    1. Resolve the configured lightweight chat model once per gate invocation.
    2. For each rule sub-batch, format rule IDs, concepts, and applicability guidance into a compact JSON classification request.
    3. Invoke the model and parse the structured JSON response.

    Failure cases:
    - Model resolution or invocation errors propagate to run_group_applicability_gate, which fails safe by keeping the batch as UNKNOWN.

    Side effects:
    - Performs bounded LLM inference calls per rule sub-batch; no database or filesystem mutations.
    """
    from model_policy import resolve_agent_model

    model = resolve_agent_model(model_role)

    def _classify(group_name: str, rules: list[dict[str, Any]], context_summary: str) -> dict[str, Any]:
        """Business purpose: Invoke the lightweight model on one rule sub-batch and parse structured applicability decisions.

        Business rules:
        - Sends only bounded rule descriptors (id, concept, guidance) and caller-provided context.
        - Instructs the model to return UNKNOWN whenever applicability is uncertain.

        Execution flow:
        1. Format compact JSON rule items and construct the classification prompt.
        2. Invoke the resolved lightweight model and extract text content.
        3. Parse and return the JSON decision map via _parse_gate_json.

        Failure cases:
        - Model transport errors propagate to run_group_applicability_gate for fail-safe UNKNOWN fallback.
        - Malformed JSON returns an empty dict so every rule in the batch stays UNKNOWN.

        Side effects:
        - Performs one bounded LLM inference call per sub-batch; no database mutations.
        """
        # Build compact per-rule descriptors preserving material Applicability Conditions & Qualifiers.
        rule_items = [
            {
                "id": str(r.get("assessmentRuleId") or ""),
                "concept": str(r.get("concept") or "")[:180],
                "guidance": extract_compact_applicability_guidance(r, max_chars=480),
            }
            for r in rules
            if r.get("assessmentRuleId")
        ]
        user_msg = (
            "You are a strict, fail-safe legal applicability pre-triage filter for an AI compliance assessment.\n"
            "Classify each rule below as INCLUDE, EXCLUDE, or UNKNOWN based ONLY on the provided context.\n"
            "Rules:\n"
            "- Check EVERY `Conditions` / `Actor` / `Qualifiers` clause in `guidance`. Use EXCLUDE when a material applicability condition is clearly contradicted by context (e.g., rule requires state-management/public-service `quản lý nhà nước / dịch vụ công` on a private system, requires `rủi ro cao` High-Risk AI on a confirmed non-high-risk STANDARD/LOW system, requires a social-network/public-profile platform on a private/internal app, requires public synthetic-media labeling on an internal classifier, or applies strictly to a refusal-notice `khi không thể chỉnh sửa/xóa vì lý do chính đáng` when no refusal occurred) -> EXCLUDE with a concrete 'reason'.\n"
            # Why: Live T02/T18 runs showed Haiku over-excluding standing Data Subject Rights (DSR) rules
            # (erasure, access, correction, withdrawal) when treating "khi chủ thể dữ liệu yêu cầu" as a non-occurring event.
            # How: Explicitly protect standing DSR, consent, and security readiness duties from event-based exclusion.
            "- NEVER EXCLUDE standing Data Subject Rights (DSR) duties (access, correction, erasure, consent withdrawal, restriction, objection), consent duties, or standing security/safety/logging/incident-readiness duties (including incident containment, handling, suspension, and recall capabilities) merely because no user request or security incident has occurred yet — those are standing capabilities.\n"
            # Why: 20-repo FN audit showed universal AI/Cybersecurity prohibitions (harmful fake content,
            # deceptive impersonation, illegal/child-harm content) being excluded on non-generative/adult apps.
            # How: Explicitly protect universal statutory prohibitions that apply to all AI deployers/system owners.
            "- NEVER EXCLUDE universal AI Law / Cybersecurity Law prohibitions (e.g., prohibitions on harmful fake content, deceptive impersonation, or illegal/child-harm content whose condition applies generally to AI deployers or information-system owners in Vietnam) solely because the system is non-generative, internal, or currently serves adult users.\n"
            "- If unsure or context is missing, MUST return UNKNOWN (never guess EXCLUDE).\n"
            "- Reply ONLY with valid JSON mapping each rule id to {\"decision\": \"INCLUDE\"|\"EXCLUDE\"|\"UNKNOWN\", \"reason\": \"short reason\"}.\n\n"
            f"Group: {group_name}\n"
            f"Context:\n{context_summary}\n\n"
            f"Rules:\n{json.dumps(rule_items, ensure_ascii=False)}"
        )
        response = invoke_model_with_transient_retry(model, [{"role": "user", "content": user_msg}])
        content = getattr(response, "content", "")
        if isinstance(content, list):
            content = "".join(
                str(block.get("text", "")) if isinstance(block, dict) else str(block)
                for block in content
            )
        return _parse_gate_json(str(content))

    return _classify


def evaluate_rule_set_gate(
    *,
    rule_set: dict[str, Any],
    selected_rule_ids: set[str] | None,
    context_summary: str,
    group_classifier: Callable[[str, list[dict[str, Any]], str], dict[str, Any]] | None = None,
    max_workers: int = 6,
    max_rules_per_batch: int = 15,
) -> GroupGateResult:
    """Business purpose: Run the Phase-2 Group-Level Applicability Gate over an API-pinned Assessment rule set.

    Business rules:
    - Scopes strictly to selected_rule_ids when present; never expands beyond API-authorized rules.
    - Groups rules by mainGroup if available, otherwise by source prefix of assessmentRuleId, and chunks to max_rules_per_batch.
    - Preserves fail-safe semantics: excluded rules are tagged as hints only and never silently dropped from API coverage.

    Execution flow:
    1. Filter rule_set['assessmentRules'] to authorized rules and derive deterministic group keys.
    2. Resolve the default lightweight classifier when none is injected.
    3. Delegate parallel sub-batch classification to run_group_applicability_gate and return GroupGateResult.

    Failure cases:
    - Any classifier error for a batch leaves its rules in kept_rules as UNKNOWN and records the group in failed_groups.

    Side effects:
    - Invokes group_classifier (LLM calls in live mode); no API or database mutations.
    """
    raw_rules = rule_set.get("assessmentRules") or []
    authorized: list[dict[str, Any]] = []
    for rule in raw_rules:
        if not isinstance(rule, dict):
            continue
        rid = str(rule.get("assessmentRuleId") or "")
        if not rid:
            continue
        if selected_rule_ids is not None and rid not in selected_rule_ids:
            continue
        # Use mainGroup when supplied by the catalog; otherwise pool into one shared bucket
        # so chunking yields ~13 bounded batches instead of 194 single-rule LLM calls.
        grp = rule.get("mainGroup") or "CATALOG"
        authorized.append({**rule, "mainGroup": str(grp)})

    classifier = group_classifier or build_haiku_group_classifier()
    return run_group_applicability_gate(
        authorized_rules=authorized,
        context_summary=context_summary,
        group_classifier=classifier,
        max_workers=max_workers,
        max_rules_per_batch=max_rules_per_batch,
    )


def build_intake_scope_questions(
    gate_result: GroupGateResult,
    *,
    context_summary: str = "",
    cluster_fn: Callable[[list[dict[str, Any]], str, int], list[dict[str, Any]]] | None = None,
    max_questions: int = 8,
) -> list[dict[str, Any]]:
    """Business purpose: Dynamically cluster UNKNOWN gate rules into high-leverage factual Intake questions.

    Business rules:
    - Domain-agnostic: contains no hardcoded sector keywords, repo assumptions, or legal templates.
    - Inspects only rules classified as UNKNOWN by the Phase-2 Group-Level Gate for the current assessment.
    - Every generated question must cite at least one UNKNOWN assessmentRuleId it helps resolve and never ask for a legal verdict.

    Execution flow:
    1. Filter gate_result.kept_rules to rules currently marked UNKNOWN.
    2. If a cluster_fn is provided (or when live clustering is enabled), cluster those UNKNOWN rules by shared missing factual prerequisites.
    3. Validate, deduplicate, sort by matchedUnknownRuleCount descending, and cap at max_questions.

    Failure cases:
    - Any clustering error or malformed output returns [] fail-safe so the existing assessment-root HITL flow proceeds normally.

    Side effects:
    - Pure computation when cluster_fn is omitted; performs one bounded lightweight LLM call when live clustering runs.
    """
    unknown_rules = [
        rule
        for rule in gate_result.kept_rules
        if gate_result.decisions.get(str(rule.get("assessmentRuleId") or "")) == GATE_DECISIONS["UNKNOWN"]
    ]
    if not unknown_rules:
        return []

    if cluster_fn is None:
        return []

    valid_ids = {str(r.get("assessmentRuleId") or "") for r in unknown_rules if r.get("assessmentRuleId")}
    limit = max(1, max_questions)
    try:
        raw_clusters = cluster_fn(unknown_rules, context_summary, limit)
    except Exception:
        return []
    if not isinstance(raw_clusters, list):
        return []

    normalized: list[dict[str, Any]] = []
    seen_questions: set[str] = set()
    for item in raw_clusters:
        if not isinstance(item, dict):
            continue
        question = str(item.get("question") or "").strip()
        if not question or question.lower() in seen_questions:
            continue
        raw_ids = item.get("ruleIds") or item.get("assessmentRuleIds") or []
        matched_ids = sorted({str(rid) for rid in raw_ids if str(rid) in valid_ids})
        if not matched_ids:
            continue
        seen_questions.add(question.lower())
        normalized.append(
            {
                "clusterId": str(item.get("clusterId") or f"cluster-{len(normalized) + 1}"),
                "matchedUnknownRuleCount": len(matched_ids),
                "ruleIds": matched_ids,
                "question": question,
            }
        )

    normalized.sort(key=lambda row: (-row["matchedUnknownRuleCount"], row["clusterId"]))
    return normalized[:limit]


def build_dynamic_intake_clusterer(
    model_role: str = "response-transform",
) -> Callable[[list[dict[str, Any]], str, int], list[dict[str, Any]]]:
    """Business purpose: Construct a lightweight, domain-agnostic LLM clusterer for UNKNOWN Phase-2 rules.

    Business rules:
    - Uses governed model_policy routing (default response-transform / Haiku) with zero hardcoded legal templates.
    - Generates strictly factual, customer-safe questions in Vietnamese grouped by shared unresolved prerequisites.
    - Caps input rule summaries so the clustering call stays bounded and fast regardless of catalog size.

    Execution flow:
    1. Resolve the configured lightweight chat model once.
    2. Serialize compact descriptors (id, concept, guidance) of the UNKNOWN rules alongside context_summary.
    3. Invoke the model and parse the JSON array of question clusters.

    Failure cases:
    - Malformed JSON or transport errors return [] (or propagate to fail-safe handler) without dropping any rule.

    Side effects:
    - Performs one bounded LLM inference call per invocation; no database or API writes.
    """
    from model_policy import resolve_agent_model

    model = resolve_agent_model(model_role)

    def _cluster(
        unknown_rules: list[dict[str, Any]],
        context_summary: str,
        max_questions: int,
    ) -> list[dict[str, Any]]:
        """Business purpose: Cluster UNKNOWN rules into a small set of factual questions for the current assessment.

        Business rules:
        - Each question must unlock multiple UNKNOWN rules when possible and ask for facts rather than legal conclusions.

        Execution flow:
        1. Format bounded rule items and construct the domain-agnostic clustering prompt.
        2. Invoke the model and extract the JSON clusters array.

        Failure cases:
        - Non-list or invalid JSON returns [] safely.

        Side effects:
        - One bounded LLM call; no persistence.
        """
        # Why: Full assessmentRuleId values are ~100-char SHA-256 strings; echoing 160 of them in JSON output
        # risks max_output_tokens truncation and slows clustering from ~6s to >120s.
        # How: Assign compact 1-based integer indices in the prompt and map returned ruleIndices back to exact assessmentRuleIds.
        # Invariant: Every returned ruleId is strictly resolved from the authorized unknown_rules slice; unknown indices are ignored.
        indexed_rules = [r for r in unknown_rules[:160] if r.get("assessmentRuleId")]
        index_to_rule_id = {
            idx: str(r.get("assessmentRuleId"))
            for idx, r in enumerate(indexed_rules, start=1)
        }
        rule_items = [
            {
                "idx": idx,
                "concept": str(r.get("concept") or "")[:120],
                "guidance": extract_compact_applicability_guidance(r, max_chars=240),
            }
            for idx, r in enumerate(indexed_rules, start=1)
        ]
        prompt = (
            "You are analyzing legal compliance rules whose applicability is currently UNKNOWN for a software system.\n"
            f"Group these UNKNOWN rules by their shared missing business/deployment facts and synthesize at most {max_questions} high-leverage, customer-safe factual questions in Vietnamese.\n"
            "Rules:\n"
            "- Derive every question strictly from the UNKNOWN rules below (do NOT use canned templates unrelated to the rules).\n"
            "- Ask strictly factual questions about how the system is actually deployed/used (never ask for a legal verdict).\n"
            "- Keep wording 100% customer-safe: NEVER mention source filenames (e.g. .py/.ts/.json), file paths, commit hashes, or internal rule IDs inside 'question'.\n"
            "- Combine rules that depend on the same fact into one question and list their integer 'idx' numbers in 'ruleIndices'.\n"
            "- Reply ONLY with valid compact JSON: {\"clusters\": [{\"clusterId\": \"c1\", \"question\": \"...\", \"ruleIndices\": [1, 2, 3]}]}.\n\n"
            f"Current Context:\n{context_summary[:2500]}\n\n"
            f"UNKNOWN Rules:\n{json.dumps(rule_items, ensure_ascii=False)}"
        )
        response = invoke_model_with_transient_retry(model, [{"role": "user", "content": prompt}])
        content = getattr(response, "content", "")
        if isinstance(content, list):
            content = "".join(
                str(block.get("text", "")) if isinstance(block, dict) else str(block)
                for block in content
            )
        parsed = _parse_gate_json(str(content))
        raw_clusters = parsed.get("clusters") if isinstance(parsed, dict) else None
        if not isinstance(raw_clusters, list):
            return []
        resolved: list[dict[str, Any]] = []
        for item in raw_clusters:
            if not isinstance(item, dict):
                continue
            indices = item.get("ruleIndices") or []
            mapped_ids = [
                index_to_rule_id[int(i)]
                for i in indices
                if isinstance(i, (int, str)) and str(i).isdigit() and int(i) in index_to_rule_id
            ]
            # Also tolerate direct ruleIds if a model returns them.
            direct_ids = [str(rid) for rid in (item.get("ruleIds") or []) if rid]
            resolved.append(
                {
                    "clusterId": item.get("clusterId"),
                    "question": item.get("question"),
                    "ruleIds": mapped_ids or direct_ids,
                }
            )
        return resolved

    return _cluster


# Patterns mirrored from apps/api/src/modules/assessment/domain/customer-safe-text.ts
# so dynamic intake questions never violate the API's mechanical customer-safety guard.
_UNSAFE_FILE_PATH_RE = re.compile(
    r"(?:^|[\s\"'`(])(?:\.{0,2}/)?[\w.-]+(?:/[\w.-]+)+\.[a-z0-9]{1,6}\b",
    re.IGNORECASE,
)
_UNSAFE_FILENAME_RE = re.compile(
    r"\b[\w-]+\.(?:ts|tsx|js|jsx|py|java|go|rb|cs|rs|php|kt|swift|yaml|yml|json|toml)\b",
    re.IGNORECASE,
)
_UNSAFE_HASH_RE = re.compile(r"\b(?:sha256:[a-f0-9]{16,}|[a-f0-9]{40})\b", re.IGNORECASE)


def _sanitize_customer_safe_text(text: str, forbidden_ids: set[str] | None = None) -> str:
    """Business purpose: Strip internal filenames, paths, hashes, and rule identifiers from customer-facing Intake questions.

    Business rules:
    - Customer-facing HITL text must never expose repository file paths, source filenames, commit hashes, or internal rule IDs.
    - Preserves the human-readable factual wording of the question after redaction.

    Execution flow:
    1. Replace any matched file paths, source filenames, and hex hashes with neutral domain phrasing.
    2. Remove any known internal rule identifiers of length >= 4.
    3. Collapse redundant whitespace and return the sanitized string.

    Failure cases:
    - Empty input returns an empty string cleanly without raising.

    Side effects:
    - Pure in-memory string transformation.
    """
    cleaned = str(text or "")
    cleaned = _UNSAFE_HASH_RE.sub("", cleaned)
    cleaned = _UNSAFE_FILE_PATH_RE.sub(" trong mã nguồn", cleaned)
    cleaned = _UNSAFE_FILENAME_RE.sub("tệp cấu hình hệ thống", cleaned)
    if forbidden_ids:
        for fid in forbidden_ids:
            if len(fid) >= 4 and fid in cleaned:
                cleaned = cleaned.replace(fid, "")
    return re.sub(r"\s+", " ", cleaned).strip()


def build_dynamic_intake_human_request_batch(
    *,
    intake_questions: list[dict[str, Any]],
    thread_id: str,
    case_revision: int,
    authorized_rule_ids: set[str] | None = None,
    max_requests: int = 20,
) -> list[dict[str, Any]]:
    """Business purpose: Convert dynamically clustered Phase-2 Intake questions into governed POST /human-requests/batch payloads.

    Business rules:
    - Every request must anchor to an authorized assessmentRuleId and attach remaining clustered rules as dependencies (max 99 extra).
    - Uses FREE_TEXT controlType with empty choices, empty criterionIds, and deterministic idempotencyKey scoped to thread_id.
    - Every customer-facing field (question, unresolvedFact) is sanitized to pass API customer-safe text validation.

    Execution flow:
    1. Filter each cluster's ruleIds to authorized rules and cap total batch items at max_requests (API limit 20).
    2. Sanitize question and unresolvedFact against source paths, filenames, hashes, and rule IDs.
    3. Assemble canonical request objects with expectedCaseRevision and deterministic SHA-256 idempotencyKey.

    Failure cases:
    - Clusters with no valid authorized ruleIds or empty sanitized questions are skipped safely.

    Side effects:
    - Pure payload construction; performs no network or database calls.
    """
    # Why: Connect dynamic Phase-2 Intake clustering directly to the governed UI Information requests tab.
    # How: Map each cluster to the exact OpenAssessmentHumanRequestsBatch wire schema (FREE_TEXT, dependencies, idempotencyKey).
    # Invariant: Never fabricates rule IDs, respects API batch limit (<=20) and dependency limit (<=100), and guarantees customer-safe wording.
    limit = max(1, min(max_requests, 20))
    all_forbidden_ids = set(authorized_rule_ids or set())
    for item in intake_questions:
        if isinstance(item, dict):
            for rid in item.get("ruleIds") or []:
                if rid:
                    all_forbidden_ids.add(str(rid))

    payloads: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    for item in intake_questions:
        if len(payloads) >= limit or not isinstance(item, dict):
            break
        raw_ids = [str(rid) for rid in (item.get("ruleIds") or []) if rid]
        if authorized_rule_ids is not None:
            raw_ids = [rid for rid in raw_ids if rid in authorized_rule_ids]
        unique_ids = list(dict.fromkeys(raw_ids))
        if not unique_ids:
            continue

        question = _sanitize_customer_safe_text(str(item.get("question") or ""), all_forbidden_ids)
        if not question:
            continue

        primary_rule_id = unique_ids[0]
        extra_deps = [
            {"assessmentRuleId": rid, "criterionIds": []}
            for rid in unique_ids[1:100]
        ]
        unresolved_fact = _sanitize_customer_safe_text(
            f"Thông tin thực tế về phạm vi triển khai và vận hành liên quan đến: {question[:220]}",
            all_forbidden_ids,
        )
        content: dict[str, Any] = {
            "assessmentRuleId": primary_rule_id,
            "criterionIds": [],
            "question": question[:1000],
            "unresolvedFact": unresolved_fact[:1000],
            "decisionImpact": [
                f"Xác định phạm vi áp dụng pháp lý cho {len(unique_ids)} quy tắc liên quan ở bước sàng lọc sơ bộ."
            ],
            "resolutionAttempts": [
                "Đã quét kho mã nguồn và danh mục thành phần AI, nhưng thông tin vận hành/triển khai thực tế này không thể suy luận chắc chắn chỉ từ mã nguồn."
            ],
            "controlType": "FREE_TEXT",
            "choices": [],
            **({"dependencies": extra_deps} if extra_deps else {}),
        }
        digest = hashlib.sha256(json.dumps(content, sort_keys=True).encode("utf-8")).hexdigest()[:32]
        idem_key = f"human:{thread_id}:{digest}"
        if idem_key in seen_keys:
            continue
        seen_keys.add(idem_key)
        payloads.append(
            {
                **content,
                "expectedCaseRevision": case_revision,
                "idempotencyKey": idem_key,
            }
        )
    return payloads


def publish_dynamic_intake_requests(
    *,
    client: Any,
    run: Any,
    intake_questions: list[dict[str, Any]],
    authorized_rule_ids: set[str] | None = None,
) -> list[str]:
    """Business purpose: Persist dynamically clustered Phase-2 Intake questions via the governed batch HITL API so they appear on the UI.

    Business rules:
    - Publishes only when the assessment currently has no open human requests and no accepted facts yet (first-pass intake).
    - Uses client.post_human_requests_batch so the API atomically persists requests, updates rule coverage to WAITING_FOR_INPUT, and transitions lifecycle to WAITING_FOR_HUMAN.
    - Reloads authoritative context after posting and returns only verified openHumanRequestIds.

    Execution flow:
    1. Reload current API context and adopt case_revision; abort early if open human requests or accepted facts already exist.
    2. Build validated batch payloads via build_dynamic_intake_human_request_batch.
    3. Submit via client.post_human_requests_batch, reload context, and return sorted open requestIds.

    Failure cases:
    - Any API rejection or empty payload returns [] fail-safe without crashing the run.

    Side effects:
    - Calls POST /human-requests/batch and GET /context on the governed assessment runtime API; updates run.case_revision.
    """
    # Why: Ensure dynamic Intake questions are visible and answerable in the Web UI Information requests tab instead of staying in worker logs.
    # How: Guard against duplicate publication on resume, build strict contract payloads, and publish atomically via post_human_requests_batch.
    # Invariant: Never re-opens Intake requests once the customer has answered (facts non-empty) or while requests are already open.
    if not intake_questions:
        return []
    pre_context = client.context()
    run.adopt_context(pre_context)
    if pre_context.get("openHumanRequestIds") or pre_context.get("facts"):
        return []

    payloads = build_dynamic_intake_human_request_batch(
        intake_questions=intake_questions,
        thread_id=run.thread_id,
        case_revision=run.case_revision,
        authorized_rule_ids=authorized_rule_ids,
    )
    if not payloads:
        return []

    batch_result = client.post_human_requests_batch({"requests": payloads})
    results = batch_result.get("requests", []) if isinstance(batch_result, dict) else []
    post_context = client.context()
    run.adopt_context(post_context)
    open_set = set(post_context.get("openHumanRequestIds") or [])
    return sorted({r["requestId"] for r in results if isinstance(r, dict) and r.get("requestId") in open_set})
