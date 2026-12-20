"""Unified Evidence Sufficiency Policy, Applicability Logic, and Decision Traceability.

Mirrors the canonical `@lcsp/contracts/assessment-domain` evidence-sufficiency contract
so DeepAgents and the server-owned decision gate share identical semantics.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
import re
from typing import Any, Literal

EVIDENCE_SUFFICIENCY_POLICY_VERSION = "LCSP_EVIDENCE_SUFFICIENCY_V1"

EVIDENCE_SUFFICIENCY_STATUSES = {
    "SUFFICIENT": "SUFFICIENT",
    "INSUFFICIENT": "INSUFFICIENT",
    "CONFLICTING": "CONFLICTING",
    "UNVERIFIABLE": "UNVERIFIABLE",
}

DECISION_DISPOSITIONS = {
    "AUTO_ACCEPT": "AUTO_ACCEPT",
    "INVESTIGATE_FURTHER": "INVESTIGATE_FURTHER",
    "REQUEST_HUMAN_INPUT": "REQUEST_HUMAN_INPUT",
    "DEFER_AS_UNKNOWN": "DEFER_AS_UNKNOWN",
}

EVIDENCE_SUFFICIENCY_CRITERIA = (
    "RELEVANCE",
    "PROVENANCE",
    "AUTHORITY",
    "COMPLETENESS",
    "CONSISTENCY",
    "TRACEABILITY",
    "FRESHNESS",
    "COUNTEREVIDENCE",
    "MATERIALITY",
)

DECISION_SOURCES = {
    "AGENT": "AGENT",
    "HUMAN": "HUMAN",
    "SERVER_VERIFIED": "SERVER_VERIFIED",
}

DECISION_VERIFICATION_STATUSES = {
    "VERIFIED": "VERIFIED",
    "REJECTED": "REJECTED",
    "PENDING_VERIFICATION": "PENDING_VERIFICATION",
    "UNVERIFIED": "UNVERIFIED",
}

LIFECYCLE_DECISION_PHASES = {
    "REPOSITORY_ANALYSIS": "REPOSITORY_ANALYSIS",
    "BUSINESS_CONTEXT": "BUSINESS_CONTEXT",
    "RULE_SELECTION": "RULE_SELECTION",
    "APPLICABILITY": "APPLICABILITY",
    "AUDIT_RULE": "AUDIT_RULE",
    "FINDING_VERIFICATION": "FINDING_VERIFICATION",
    "RISK_ASSESSMENT": "RISK_ASSESSMENT",
    "GAP_ANALYSIS": "GAP_ANALYSIS",
    "REMEDIATION_RECOMMENDATION": "REMEDIATION_RECOMMENDATION",
    "REPORT_GENERATION": "REPORT_GENERATION",
}

FACT_CATEGORIES = {
    "TECHNICAL": "TECHNICAL",
    "BUSINESS": "BUSINESS",
    "OPERATIONAL": "OPERATIONAL",
    "LEGAL": "LEGAL",
}

PredicateValue = Literal["SUPPORTED", "REFUTED", "UNKNOWN"]


@dataclass(frozen=True)
class CriterionResult:
    """Result for one of the 9 canonical evidence sufficiency criteria."""

    criterion: str
    passed: bool
    reason: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Serialize a canonical evidence sufficiency criterion result into JSON-safe fields.

        Business rules:
        - Includes the optional failure/pass reason only when non-empty so compact logs omit null noise.

        Execution flow:
        1. Build the base dictionary containing `criterion` and `passed`.
        2. Attach `reason` when truthy and return the serialized mapping.

        Failure cases:
        - Never fails on valid dataclass instances; produces standard JSON primitives only.

        Side effects:
        - Read-only pure transformation with no state mutation or I/O.
        """
        payload: dict[str, Any] = {"criterion": self.criterion, "passed": self.passed}
        if self.reason:
            payload["reason"] = self.reason
        return payload


@dataclass(frozen=True)
class EvidenceSufficiencyAssessment:
    """Structured outcome of the Unified Evidence Sufficiency Policy."""

    status: str
    disposition: str
    criteria_results: tuple[CriterionResult, ...]
    failed_criteria: tuple[str, ...]
    missing_material_info: tuple[str, ...] = field(default_factory=tuple)
    counterevidence_checked: bool = False
    rationale: str = ""

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Serialize an `EvidenceSufficiencyAssessment` aggregate into the API/trace wire schema.

        Business rules:
        - Converts nested criterion tuples to JSON-compatible lists and dictionaries using camelCase keys.

        Execution flow:
        1. Map every criterion item via `item.to_dict()`.
        2. Package status, disposition, failures, missing info, counterevidence flag, and rationale into a dict.

        Failure cases:
        - Propagates any unexpected error from malformed criterion items rather than truncating results.

        Side effects:
        - Read-only pure serialization with no database or network I/O.
        """
        return {
            "status": self.status,
            "disposition": self.disposition,
            "criteriaResults": [item.to_dict() for item in self.criteria_results],
            "failedCriteria": list(self.failed_criteria),
            "missingMaterialInfo": list(self.missing_material_info),
            "counterevidenceChecked": self.counterevidence_checked,
            "rationale": self.rationale,
        }


def evaluate_evidence_sufficiency(
    *,
    has_relevant_evidence: bool,
    provenance_verified: bool,
    authority_valid: bool,
    is_complete: bool,
    has_material_conflict: bool,
    is_traceable: bool,
    is_fresh: bool,
    counterevidence_checked: bool,
    missing_material_info: list[str] | tuple[str, ...] = (),
    can_investigate_further: bool = False,
    is_permanently_unverifiable: bool = False,
    rationale: str | None = None,
) -> EvidenceSufficiencyAssessment:
    """Business purpose: Deterministically evaluate whether available evidence supports autonomous acceptance.

    Business rules:
    - Never uses LLM self-reported confidence as a sufficiency substitute.
    - Evaluates all 9 canonical criteria: Relevance, Provenance, Authority, Completeness,
      Consistency, Traceability, Freshness, Counterevidence, and Materiality.
    - Material conflicts block AUTO_ACCEPT and route to INVESTIGATE_FURTHER or REQUEST_HUMAN_INPUT.
    - Non-material missing details do not fail Materiality or block AUTO_ACCEPT.

    Execution flow:
    1. Evaluate each of the 9 criteria into pass/fail results.
    2. Derive overall EvidenceSufficiencyStatus.
    3. Map status and investigation capability to DecisionDisposition.

    Failure cases:
    - Never raises on incomplete inputs; returns INSUFFICIENT/CONFLICTING/UNVERIFIABLE with failed_criteria.

    Side effects:
    - Pure deterministic policy evaluation; no network or state mutations.
    """
    missing_tuple = tuple(str(item).strip() for item in missing_material_info if str(item).strip())
    has_missing_material = len(missing_tuple) > 0

    results = (
        CriterionResult(
            "RELEVANCE",
            has_relevant_evidence,
            None if has_relevant_evidence else "No relevant evidence or accepted fact linked to target.",
        ),
        CriterionResult(
            "PROVENANCE",
            provenance_verified,
            None if provenance_verified else "Evidence provenance or accepted state could not be verified.",
        ),
        CriterionResult(
            "AUTHORITY",
            authority_valid,
            None if authority_valid else "Evidence authority does not match the required claim type.",
        ),
        CriterionResult(
            "COMPLETENESS",
            is_complete,
            None if is_complete else "Required criteria or material applicability conditions are incomplete.",
        ),
        CriterionResult(
            "CONSISTENCY",
            not has_material_conflict,
            "Unresolved material contradiction detected across evidence or facts." if has_material_conflict else None,
        ),
        CriterionResult(
            "TRACEABILITY",
            is_traceable,
            None if is_traceable else "Decision lacks explicit evidence or legal reference traceability.",
        ),
        CriterionResult(
            "FRESHNESS",
            is_fresh,
            None if is_fresh else "Evidence snapshot or case revision is stale relative to current pins.",
        ),
        CriterionResult(
            "COUNTEREVIDENCE",
            counterevidence_checked,
            None if counterevidence_checked else "Counterevidence, bypass paths, and alternative controls were not checked.",
        ),
        CriterionResult(
            "MATERIALITY",
            not has_missing_material,
            f"Material information missing: {'; '.join(missing_tuple)}" if has_missing_material else None,
        ),
    )

    failed = tuple(item.criterion for item in results if not item.passed)

    if not failed:
        status = EVIDENCE_SUFFICIENCY_STATUSES["SUFFICIENT"]
        disposition = DECISION_DISPOSITIONS["AUTO_ACCEPT"]
    elif has_material_conflict:
        status = EVIDENCE_SUFFICIENCY_STATUSES["CONFLICTING"]
        disposition = (
            DECISION_DISPOSITIONS["INVESTIGATE_FURTHER"]
            if can_investigate_further
            else DECISION_DISPOSITIONS["REQUEST_HUMAN_INPUT"]
        )
    elif is_permanently_unverifiable:
        status = EVIDENCE_SUFFICIENCY_STATUSES["UNVERIFIABLE"]
        disposition = DECISION_DISPOSITIONS["DEFER_AS_UNKNOWN"]
    else:
        status = EVIDENCE_SUFFICIENCY_STATUSES["INSUFFICIENT"]
        if can_investigate_further:
            disposition = DECISION_DISPOSITIONS["INVESTIGATE_FURTHER"]
        elif has_missing_material:
            disposition = DECISION_DISPOSITIONS["REQUEST_HUMAN_INPUT"]
        else:
            disposition = DECISION_DISPOSITIONS["DEFER_AS_UNKNOWN"]

    resolved_rationale = (rationale or "").strip() or (
        "All 9 evidence sufficiency criteria satisfied; eligible for autonomous acceptance."
        if status == EVIDENCE_SUFFICIENCY_STATUSES["SUFFICIENT"]
        else f"Evidence sufficiency {status} (failed: {', '.join(failed)}); disposition={disposition}."
    )

    return EvidenceSufficiencyAssessment(
        status=status,
        disposition=disposition,
        criteria_results=results,
        failed_criteria=failed,
        missing_material_info=missing_tuple,
        counterevidence_checked=counterevidence_checked,
        rationale=resolved_rationale,
    )


def evaluate_applicability_expression(
    expr: dict[str, Any],
    leaf_states: dict[str, PredicateValue],
) -> PredicateValue:
    """Business purpose: Evaluate nested ALL/ANY/NOT legal applicability expressions using three-valued logic.

    Business rules:
    - Never converts UNKNOWN into REFUTED/NOT_APPLICABLE arbitrarily.
    - ALL returns REFUTED if any child is REFUTED, SUPPORTED only if all children are SUPPORTED, else UNKNOWN.
    - ANY returns SUPPORTED if any child is SUPPORTED, REFUTED only if all children are REFUTED, else UNKNOWN.
    - NOT inverts SUPPORTED <-> REFUTED and preserves UNKNOWN.

    Execution flow:
    1. Resolve leaf predicate IDs from `leaf_states` (defaulting missing leaves to UNKNOWN).
    2. Recursively evaluate logical combinators `ALL`, `ANY`, `NOT`.

    Failure cases:
    - Unrecognized boolean operators raise `ValueError` instead of guessing applicability.

    Side effects:
    - Pure evaluation; no state mutations.
    """
    if "leaf" in expr:
        return leaf_states.get(str(expr["leaf"]), "UNKNOWN")

    op = str(expr.get("op", "")).upper()
    children = expr.get("children") or []

    if op == "NOT":
        if len(children) != 1:
            raise ValueError("NOT operator requires exactly one child")
        val = evaluate_applicability_expression(children[0], leaf_states)
        if val == "SUPPORTED":
            return "REFUTED"
        if val == "REFUTED":
            return "SUPPORTED"
        return "UNKNOWN"

    if op == "ALL":
        if not children:
            return "SUPPORTED"
        vals = [evaluate_applicability_expression(child, leaf_states) for child in children]
        if any(v == "REFUTED" for v in vals):
            return "REFUTED"
        if all(v == "SUPPORTED" for v in vals):
            return "SUPPORTED"
        return "UNKNOWN"

    if op == "ANY":
        if not children:
            return "REFUTED"
        vals = [evaluate_applicability_expression(child, leaf_states) for child in children]
        if any(v == "SUPPORTED" for v in vals):
            return "SUPPORTED"
        if all(v == "REFUTED" for v in vals):
            return "REFUTED"
        return "UNKNOWN"

    raise ValueError(f"Unsupported applicability operator: {op!r}")


def build_decision_trace_record(
    *,
    phase: str,
    decision_source: str,
    assessment: EvidenceSufficiencyAssessment,
    evidence_refs: list[str],
    legal_references: list[str],
    fact_dependencies: list[str],
    verification_status: str,
    snapshot_revision: str,
    policy_version: str = EVIDENCE_SUFFICIENCY_POLICY_VERSION,
) -> dict[str, Any]:
    """Business purpose: Build a canonical decision traceability record for persistence and auditability.

    Business rules:
    - Every autonomous or human-assisted decision records its sufficiency, disposition, evidence/legal refs,
      fact dependencies, verification status, policy version, and snapshot revision.

    Execution flow:
    1. Normalize reference lists without altering their order or inventing missing IDs.
    2. Return a schema-aligned dictionary matching `decisionTraceRecordSchema`.

    Failure cases:
    - Invalid phase or source strings are not silently rewritten; callers validate at the boundary.

    Side effects:
    - Pure record construction.
    """
    return {
        "phase": phase,
        "decisionSource": decision_source,
        "disposition": assessment.disposition,
        "evidenceSufficiency": assessment.status,
        "evidenceRefs": list(dict.fromkeys(evidence_refs)),
        "legalReferences": list(dict.fromkeys(legal_references)),
        "factDependencies": list(dict.fromkeys(fact_dependencies)),
        "decisionRationale": assessment.rationale,
        "verificationStatus": verification_status,
        "policyVersion": policy_version,
        "snapshotRevision": snapshot_revision,
    }


def sanitize_verified_code_citations(
    repo_dir: Path | str,
    citations: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], int]:
    """Business purpose: Deterministically verify and sanitize LLM-emitted CODE citations against real repository files on disk before persistence or UI rendering.

    Business rules:
    - Non-CODE citations (e.g., FACT) pass through unchanged.
    - CODE citations must resolve strictly inside `repo_dir` (blocking path traversal), reference an existing file, and have valid 1-indexed `lineStart..lineEnd` bounds.
    - If a CODE citation has a valid file and line span but the LLM paraphrased `quote` (e.g., wrote a Vietnamese summary instead of verbatim code), replace `quote` with the exact verbatim snippet from those lines on disk.
    - Any CODE citation with a missing file, path traversal, or invalid line span is dropped and counted in `dropped_count`.

    Execution flow:
    1. Resolve the canonical `repo_dir` root path.
    2. For each citation, preserve non-CODE entries and validate CODE entries against disk (`fileExists`, `linesValid`, `quoteGrounded`).
    3. Repair paraphrased quotes with the verbatim source excerpt from `lineStart..lineEnd`, drop unresolvable CODE citations, and return `(cleaned_citations, dropped_count)`.

    Failure cases:
    - Malformed or non-dict entries are skipped; unreadable files or out-of-bounds spans are dropped safely without raising.

    Side effects:
    - Read-only filesystem inspection under `repo_dir`; no writes or mutations.
    """
    # Why: Live 20-repo Phase 3 runs showed 3/42 CODE citations (T38, T18) with real files & valid lines
    # where the LLM wrote a Vietnamese paraphrase in `quote` instead of verbatim source text.
    # How: Enforce path containment + line bounds, keep grounded quotes, and replace paraphrased quotes
    # with the exact verbatim lines from disk; drop any hallucinated/out-of-bounds CODE citation.
    # Invariant: Every CODE citation returned is 100% grounded in real repository lines on disk.
    root = Path(repo_dir).resolve()
    cleaned: list[dict[str, Any]] = []
    dropped = 0
    for item in citations:
        if not isinstance(item, dict):
            dropped += 1
            continue
        kind = str(item.get("kind") or "").upper()
        if kind != "CODE":
            cleaned.append(dict(item))
            continue

        raw_path = str(item.get("path") or "").strip().lstrip("/")
        if not raw_path:
            dropped += 1
            continue
        target = (root / raw_path).resolve()
        try:
            target.relative_to(root)
        except ValueError:
            dropped += 1
            continue
        if not target.is_file():
            dropped += 1
            continue

        try:
            lines = target.read_text(encoding="utf-8", errors="ignore").splitlines()
            ls = int(item.get("lineStart"))  # type: ignore[arg-type]
            le_raw = item.get("lineEnd")
            le = int(le_raw) if le_raw is not None else ls
        except (TypeError, ValueError, OSError):
            dropped += 1
            continue

        if ls < 1 or le < ls or ls > len(lines):
            dropped += 1
            continue
        le = min(le, len(lines))

        window_text = "\n".join(lines[max(0, ls - 3) : min(len(lines), le + 2)]).lower()
        quote = str(item.get("quote") or "").strip()
        # Why: ASCII-only token regexes ignore Vietnamese prose words and can falsely pass paraphrases
        # that happen to mention 1 identifier (e.g., "token"). Match Unicode words so non-verbatim prose fails grounding.
        tokens = [
            t for t in re.findall(r"[\w./@-]{3,}", quote.lower(), re.UNICODE)
            if t not in {"the", "and", "for", "from", "with"}
        ]
        grounded = (
            bool(quote)
            and (
                (sum(1 for t in tokens if t in window_text) / len(tokens) >= 0.5)
                if tokens
                else (quote.lower() in window_text)
            )
        )

        entry = dict(item)
        entry["path"] = raw_path
        entry["lineStart"] = ls
        entry["lineEnd"] = le
        if not grounded:
            verbatim = [ln.strip() for ln in lines[ls - 1 : le] if ln.strip()][:3]
            if not verbatim:
                dropped += 1
                continue
            entry["quote"] = " | ".join(verbatim)[:240]
        cleaned.append(entry)

    return cleaned, dropped
