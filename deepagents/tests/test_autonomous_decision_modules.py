"""Tests for hardened fact_resolution and semantic_verifier modules (P0-02, P0-03)."""

from assessment_root.fact_resolution import (
    classify_fact_category,
    extract_polarity,
    find_matching_accepted_fact,
    has_conflicting_fact_polarity,
    is_repository_observable_question,
)
from assessment_root.semantic_verifier import verify_rule_decision_proposal


def test_fact_resolution_reuses_same_polarity_and_blocks_opposite_polarity() -> None:
    accepted_facts = [
        {
            "factId": "fact-cv-ranking",
            "state": "ACCEPTED",
            "statement": "The system parses candidate CVs and ranks applicants using an LLM scoring pipeline.",
        },
        {
            "factId": "fact-encrypted",
            "state": "ACCEPTED",
            "statement": "Production API logs are encrypted.",
        },
    ]
    match = find_matching_accepted_fact(
        "Does the system parse candidate CVs and rank applicants?",
        accepted_facts,
    )
    assert match is not None
    assert match.record_id == "fact-cv-ranking"

    # Opposite polarity must NEVER match!
    negated = find_matching_accepted_fact(
        "Production API logs are not encrypted.",
        accepted_facts,
    )
    assert negated is None

    # Vietnamese negation must NEVER match positive!
    vi_facts = [{"factId": "fact-vi", "state": "ACCEPTED", "statement": "Hệ thống có ghi nhật ký kiểm toán."}]
    assert extract_polarity("Hệ thống chưa có ghi nhật ký kiểm toán.") == "NEGATIVE"
    assert find_matching_accepted_fact("Hệ thống chưa có ghi nhật ký kiểm toán.", vi_facts) is None


def test_operational_precedence_over_technical_markers() -> None:
    # 'production' + 'API' -> OPERATIONAL, not TECHNICAL
    assert classify_fact_category("Is the production API deployed for actual users?") == "OPERATIONAL"
    assert classify_fact_category("Does the authentication middleware enforce RBAC?") == "TECHNICAL"
    assert is_repository_observable_question(
        "Does the API endpoint enforce authentication?",
        "authentication enforcement",
        resolution_attempts=[],
    ) is True
    assert is_repository_observable_question(
        "Is the production API actually deployed for commercial hiring?",
        "production_deployment",
        resolution_attempts=[],
    ) is False


def test_conflicting_fact_polarity_detection() -> None:
    assert has_conflicting_fact_polarity([
        {"state": "ACCEPTED", "statement": "Production API logs are encrypted."},
        {"state": "ACCEPTED", "statement": "Production API logs are not encrypted."},
    ]) is True


def test_semantic_verifier_rejects_missing_counterevidence_stale_commit_and_contradiction() -> None:
    # 1. Missing counterevidence (no SEARCH_COVERAGE and counterevidence_checked=None) -> rejected
    no_ce = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Human oversight gate verified in inference pipeline.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
            "criteria": [
                {
                    "criterionId": "crit-1",
                    "outcome": "MET",
                    "rationale": "Verified explicit human approval gate.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
                }
            ],
        },
        evidence_by_id={"ev-src": {"type": "REPOSITORY_SOURCE", "state": "ACCEPTED", "repositoryCommit": "abc"}},
        fact_by_id={},
        pinned_commit="abc",
    )
    assert no_ce.verified is False
    assert "COUNTEREVIDENCE_NOT_CHECKED" in no_ce.issues

    # 2. Stale commit -> rejected
    stale = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Verified control.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
            "criteria": [
                {
                    "criterionId": "crit-1",
                    "outcome": "MET",
                    "rationale": "Verified explicit human approval gate.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
                }
            ],
        },
        evidence_by_id={
            "ev-src": {"type": "REPOSITORY_SOURCE", "state": "ACCEPTED", "repositoryCommit": "old-sha"},
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED"},
        },
        fact_by_id={},
        pinned_commit="new-sha",
    )
    assert stale.verified is False
    assert "STALE_OR_INVALID_EVIDENCE:ev-src" in stale.issues

    # 3. Unreferenced SEARCH_COVERAGE in evidence_by_id must NOT pass counterevidence check!
    unreferenced_ce = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Human oversight gate verified in inference pipeline.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
            "criteria": [
                {
                    "criterionId": "crit-1",
                    "outcome": "MET",
                    "rationale": "Verified explicit human approval gate.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
                }
            ],
        },
        evidence_by_id={
            "ev-src": {"type": "REPOSITORY_SOURCE", "state": "ACCEPTED", "repositoryCommit": "abc"},
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED"},
        },
        fact_by_id={},
        pinned_commit="abc",
    )
    assert unreferenced_ce.verified is False
    assert "COUNTEREVIDENCE_NOT_CHECKED" in unreferenced_ce.issues

    # 4. Valid with rule-bound SEARCH_COVERAGE + matching commit -> verified
    ok = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Human oversight gate verified in inference pipeline.",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "crit-1",
                    "outcome": "MET",
                    "rationale": "Verified explicit human approval gate.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
                }
            ],
        },
        evidence_by_id={
            "ev-src": {"type": "REPOSITORY_SOURCE", "state": "ACCEPTED", "repositoryCommit": "abc"},
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        pinned_commit="abc",
    )
    assert ok.verified is True
    assert ok.disposition == "AUTO_ACCEPT"
