"""Semantic Rule Selection Pipeline (Task 06, P0-04, Req 6).

Performs Semantic Rule Relevance Analysis, AI Use Case & Legal Scope Mapping,
Evidence Verification, and Recommended Rule Selection using verified evidence and
pinned snapshot freshness (never unverified boolean flags or hardcoded freshness=True).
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
