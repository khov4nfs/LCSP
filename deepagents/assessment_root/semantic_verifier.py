"""Independent Semantic & Finding Verifier (Task 09).

Critiques proposed rule decisions before submission to the server-owned decision gate,
catching unsupported findings, search-coverage misuse, and missing-evidence vs non-compliance confusion.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from assessment_root.evidence_policy import (
    DECISION_DISPOSITIONS,
    evaluate_evidence_sufficiency,
)


@dataclass(frozen=True)
class SemanticVerificationResult:
    """Outcome of independent semantic verification on an agent decision proposal."""

    verified: bool
    disposition: str
    issues: tuple[str, ...]
    repair_hints: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "verified": self.verified,
            "disposition": self.disposition,
            "issues": list(self.issues),
            "repairHints": list(self.repair_hints),
        }


def verify_rule_decision_proposal(
    decision: dict[str, Any],
    *,
    evidence_by_id: dict[str, dict[str, Any]],
    fact_by_id: dict[str, dict[str, Any]],
    counterevidence_checked: bool = True,
) -> SemanticVerificationResult:
    """Business purpose: Independently verify a proposed RuleDecision before server submission.

    Business rules:
    - Schema validity alone does not prove semantic soundness.
    - COMPLIANT cannot rely exclusively on SEARCH_COVERAGE without positive REPOSITORY_SOURCE or HUMAN_ANSWER.
    - COMPLIANT requires all criteria to be MET; NON_COMPLIANT requires at least one NOT_MET criterion.
    - NOT_APPLICABLE cannot be claimed when material applicability conditions remain NOT_ESTABLISHED/UNKNOWN.
    - Missing evidence is not proof of NON_COMPLIANT; counterevidence must be checked.

    Execution flow:
    1. Extract referenced evidence and fact IDs from the rule decision and its criteria.
    2. Verify evidence existence, acceptance state, and authority alignment.
    3. Check applicability basis and compliance/criterion consistency.
    4. Evaluate via Unified Evidence Sufficiency Policy and return repair hints if rejected.

    Failure cases:
    - Any semantic defect returns verified=False with actionable repair_hints so the agent self-corrects.

    Side effects:
    - Pure verification; no persistence or HITL calls.
    """
    issues: list[str] = []
    repair_hints: list[str] = []

    applicability = str(decision.get("applicability") or "")
    compliance = str(decision.get("compliance") or "")
    criteria = decision.get("criteria") or []
    rationale = str(decision.get("rationale") or "").strip()

    all_refs: list[dict[str, Any]] = list(decision.get("references") or [])
    for crit in criteria:
        all_refs.extend(crit.get("references") or [])

    evidence_ids = [r["evidenceId"] for r in all_refs if r.get("type") == "ASSESSMENT_EVIDENCE" and r.get("evidenceId")]
    fact_ids = [r["factId"] for r in all_refs if r.get("type") == "CONFIRMED_FACT" and r.get("factId")]

    missing_ev = [eid for eid in evidence_ids if eid not in evidence_by_id]
    missing_facts = [fid for fid in fact_ids if fid not in fact_by_id]
    if missing_ev:
        issues.append(f"UNKNOWN_EVIDENCE_REFS:{','.join(missing_ev)}")
        repair_hints.append("Cite only accepted evidence IDs returned by cite_repository_source or record_search_coverage.")
    if missing_facts:
        issues.append(f"UNKNOWN_FACT_REFS:{','.join(missing_facts)}")
        repair_hints.append("Reference only accepted fact IDs from get_assessment_context_page or accept_case_fact.")

    ev_types = [evidence_by_id[eid].get("type") for eid in evidence_ids if eid in evidence_by_id]
    has_positive_source = bool(fact_ids) or any(t != "SEARCH_COVERAGE" for t in ev_types)

    if applicability == "APPLICABLE":
        if not criteria:
            issues.append("APPLICABLE_REQUIRES_CRITERIA")
            repair_hints.append("Provide criterion-level outcomes for every criterion of the applicable rule.")
        if compliance == "COMPLIANT":
            if any(c.get("outcome") != "MET" for c in criteria):
                issues.append("COMPLIANT_REQUIRES_ALL_CRITERIA_MET")
                repair_hints.append("Do not mark rule COMPLIANT while any criterion is NOT_MET or UNKNOWN.")
            if not has_positive_source:
                issues.append("COMPLIANT_CANNOT_RELY_ONLY_ON_SEARCH_COVERAGE")
                repair_hints.append("Cite positive REPOSITORY_SOURCE or HUMAN_ANSWER evidence proving the control is implemented.")
        elif compliance == "NON_COMPLIANT":
            if not any(c.get("outcome") == "NOT_MET" for c in criteria):
                issues.append("NON_COMPLIANT_REQUIRES_NOT_MET_CRITERION")
                repair_hints.append("At least one criterion must be NOT_MET with supporting evidence or bounded search coverage.")

    elif applicability == "NOT_APPLICABLE":
        if criteria:
            issues.append("NOT_APPLICABLE_MUST_HAVE_EMPTY_CRITERIA")
            repair_hints.append("Set criteria to [] when applicability is NOT_APPLICABLE.")
        basis_entries = decision.get("applicabilityBasis") or []
        has_not_established = any(b.get("finding") == "NOT_ESTABLISHED" for b in basis_entries)
        has_decisive_refutation = any(
            (b.get("kind") in {"APPLICABILITY_CONDITION", "OPERATIVE_SCOPE"} and b.get("finding") == "REFUTED")
            or (b.get("kind") == "EXCEPTION" and b.get("finding") == "ESTABLISHED")
            for b in basis_entries
        )
        if has_not_established and not has_decisive_refutation:
            issues.append("NOT_APPLICABLE_CANNOT_REST_ON_NOT_ESTABLISHED_BASIS")
            repair_hints.append("Investigate or open HITL for NOT_ESTABLISHED applicability elements instead of forcing NOT_APPLICABLE.")

    if not counterevidence_checked:
        issues.append("COUNTEREVIDENCE_NOT_CHECKED")
        repair_hints.append("Check for alternative implementations, bypasses, or disabled configs before concluding.")

    sufficiency = evaluate_evidence_sufficiency(
        has_relevant_evidence=bool(evidence_ids or fact_ids),
        provenance_verified=not missing_ev and not missing_facts,
        authority_valid=not any("SEARCH_COVERAGE" in issue for issue in issues),
        is_complete=not any(i in issues for i in ("APPLICABLE_REQUIRES_CRITERIA", "COMPLIANT_REQUIRES_ALL_CRITERIA_MET", "NOT_APPLICABLE_CANNOT_REST_ON_NOT_ESTABLISHED_BASIS")),
        has_material_conflict=False,
        is_traceable=bool(evidence_ids or fact_ids) and bool(rationale),
        is_fresh=True,
        counterevidence_checked=counterevidence_checked,
        missing_material_info=[],
        can_investigate_further=bool(issues),
        rationale=rationale or "Semantic verification check",
    )

    verified = len(issues) == 0 and sufficiency.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"]
    return SemanticVerificationResult(
        verified=verified,
        disposition=DECISION_DISPOSITIONS["AUTO_ACCEPT"] if verified else sufficiency.disposition,
        issues=tuple(issues),
        repair_hints=tuple(repair_hints),
    )
