"""Tests for fact_resolution and semantic_verifier modules (Tasks 04, 05, 08, 09)."""

from assessment_root.fact_resolution import (
    classify_fact_category,
    find_matching_accepted_fact,
    is_repository_observable_question,
)
from assessment_root.semantic_verifier import verify_rule_decision_proposal


def test_fact_resolution_reuses_accepted_fact_and_blocks_duplicate_question() -> None:
    accepted_facts = [
        {
            "factId": "fact-cv-ranking",
            "state": "ACCEPTED",
            "statement": "The system parses candidate CVs and ranks applicants using an LLM scoring pipeline.",
        }
    ]
    match = find_matching_accepted_fact(
        "Does the system parse candidate CVs and rank applicants?",
        accepted_facts,
    )
    assert match is not None
    assert match.record_id == "fact-cv-ranking"
    assert match.source_kind == "ACCEPTED_FACT"


def test_is_repository_observable_question_blocks_uninspected_technical_questions() -> None:
    assert classify_fact_category("Does the authentication middleware enforce RBAC?") == "TECHNICAL"
    assert is_repository_observable_question(
        "Does the API endpoint enforce authentication?",
        "authentication enforcement",
        resolution_attempts=[],
    ) is True
    assert is_repository_observable_question(
        "Is the system deployed in production for real hiring decisions?",
        "production_deployment",
        resolution_attempts=[],
    ) is False


def test_semantic_verifier_rejects_compliant_from_search_coverage_only() -> None:
    res = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Searched repo and found no violations.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-search"}],
            "criteria": [
                {
                    "criterionId": "crit-1",
                    "outcome": "MET",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-search"}],
                }
            ],
        },
        evidence_by_id={"ev-search": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED"}},
        fact_by_id={},
    )
    assert res.verified is False
    assert "COMPLIANT_CANNOT_RELY_ONLY_ON_SEARCH_COVERAGE" in res.issues


def test_semantic_verifier_accepts_well_grounded_decision() -> None:
    res = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Human oversight gate verified in inference pipeline.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
            "criteria": [
                {
                    "criterionId": "crit-1",
                    "outcome": "MET",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
                }
            ],
        },
        evidence_by_id={"ev-src": {"type": "REPOSITORY_SOURCE", "state": "ACCEPTED"}},
        fact_by_id={},
        counterevidence_checked=True,
    )
    assert res.verified is True
    assert res.disposition == "AUTO_ACCEPT"
    assert res.issues == ()
