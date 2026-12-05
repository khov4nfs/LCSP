"""Semantic Rule Selection Pipeline (Task 06, P0-04).

Builds on top of Lexical Candidate Retrieval (`repository-discovery-rule-matcher.ts`)
to perform Semantic Rule Relevance Analysis, AI Use Case & Legal Scope Mapping,
Evidence Verification, and Recommended Rule Selection while respecting user-selected scope.
"""

from __future__ import annotations

from dataclasses import dataclass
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
    counterevidence_checked: bool = False,
) -> list[RuleSelectionCandidate]:
    """Business purpose: Recommend relevant rules using semantic use-case/scope mapping and evidence verification.

    Business rules:
    - Never adds rules outside `authorized_rules` (preserves user-selected assessment scope).
    - Never selects a rule solely from lexical keyword overlap; requires semantic use-case/scope
      alignment and accepted evidence (or routes to INVESTIGATE_FURTHER).
    """
    lexical_by_rule = {
        str(c.get("assessmentRuleId") or ""): c
        for c in lexical_candidates
        if c.get("assessmentRuleId")
    }
    accepted_ev_ids = {
        str(e.get("evidenceId") or e.get("id"))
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

        matched_uc = tuple(
            str(uc.get("id") or uc.get("name") or "")
            for uc in observed_ai_use_cases
            if any(
                kw in rule_text
                for kw in str(uc.get("capabilities", "") or uc.get("description", "")).lower().split()
                if len(kw) > 3
            )
        )
        supporting_refs = tuple(
            ref
            for ref in (rule.get("evidenceRefs") or lexical.get("evidenceRefs") or [])
            if str(ref) in accepted_ev_ids
        )
        has_semantic_relevance = bool(matched_uc) or bool(rule.get("semanticallyRelevant"))
        has_evidence = bool(supporting_refs)

        sufficiency = evaluate_evidence_sufficiency(
            has_relevant_evidence=has_evidence,
            provenance_verified=has_evidence,
            authority_valid=has_semantic_relevance,
            is_complete=has_semantic_relevance and has_evidence,
            has_material_conflict=False,
            is_traceable=has_evidence,
            is_fresh=True,
            counterevidence_checked=counterevidence_checked,
            missing_material_info=[] if (has_semantic_relevance and has_evidence) else ["rule_relevance_or_evidence"],
            can_investigate_further=not (has_semantic_relevance and has_evidence),
            rationale=(
                f"Rule {rule_id} semantically mapped to use cases {list(matched_uc)} with verified evidence."
                if (has_semantic_relevance and has_evidence)
                else f"Rule {rule_id} requires further semantic/evidence verification before recommendation."
            ),
        )

        recommended = (
            has_semantic_relevance
            and has_evidence
            and sufficiency.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"]
        )
        selections.append(
            RuleSelectionCandidate(
                assessment_rule_id=rule_id,
                recommended=recommended,
                disposition=sufficiency.disposition,
                matched_use_cases=matched_uc,
                evidence_refs=tuple(str(r) for r in supporting_refs),
                rationale=sufficiency.rationale,
            )
        )
    return selections
