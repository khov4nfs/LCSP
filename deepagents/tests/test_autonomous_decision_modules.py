"""Tests for hardened fact_resolution and semantic_verifier modules (P0-02, P0-03)."""

import json
from pathlib import Path

from assessment_root.fact_resolution import (
    classify_fact_category,
    evaluate_hitl_necessity,
    extract_polarity,
    extract_proposition_identity,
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
    # Live-LLM regression: asking whether an already-inspected function or logging path
    # is actually called in the workflow must still be blocked even after repo search attempts.
    assert is_repository_observable_question(
        "Does the application actually call this event-formatting function when writing application logs?",
        "Whether actual application log writes route email values through the redacting function.",
        resolution_attempts=["Inspected the available source for the event-formatting function and searched /src; no caller was located."],
    ) is True
    assert is_repository_observable_question(
        "Does a human reviewer have to approve the specific rejection before it takes effect?",
        "Whether the assessed system's actual automated-rejection workflow enforces a human approval gate.",
        resolution_attempts=["Inspected /src/oversight.py:1-4; searched /src for 'reject'; no matches were found."],
    ) is True
    assert is_repository_observable_question(
        "Does this logging function run in a workflow that handles real users' email addresses?",
        "Whether this logging path is used with real user email and phone data.",
        resolution_attempts=["Inspected the logging implementation in /src/logger.py; searched /src."],
    ) is True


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
    # Recording coverage is not enough; the hint must tell the model to cite it.
    assert any("`references`" in hint for hint in unreferenced_ce.repair_hints)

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


def test_semantic_verifier_rejects_unrelated_evidence_even_if_agent_rationale_matches() -> None:
    """Criterion entailment resolves pinned criterion statement and rejects unrelated source excerpts."""
    auth_criteria = {
        "C-1": {
            "criterionId": "C-1",
            "statement": "The system must log user consent timestamps in persistent audit storage.",
        }
    }
    # Agent rationale copies criterion words, but cited source code is an unrelated UI button!
    unrelated = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Verified consent logging.",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-unrelated"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "C-1",
                    "outcome": "MET",
                    "rationale": "The system logs user consent timestamps in persistent audit storage.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-unrelated"}],
                }
            ],
        },
        evidence_by_id={
            "ev-unrelated": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "payload": {"path": "src/ui/button.tsx", "excerpt": "export const PrimaryButton = () => <button>Save</button>;"},
            },
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        authoritative_criteria_by_id=auth_criteria,
        pinned_commit="abc",
    )
    assert unrelated.verified is False
    assert "CRITERION_EVIDENCE_LACKS_ENTAILMENT:C-1" in unrelated.issues

    # Relevant source excerpt passes entailment without needing statement in agent's criterion packet.
    relevant = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Verified consent logging.",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-relevant"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "C-1",
                    "outcome": "MET",
                    "rationale": "Verified in audit logger.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-relevant"}],
                }
            ],
        },
        evidence_by_id={
            "ev-relevant": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "payload": {"path": "src/audit/consent.ts", "excerpt": "auditLogger.record({ userConsent: true, timestamp: Date.now() });"},
            },
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        authoritative_criteria_by_id=auth_criteria,
        pinned_commit="abc",
    )
    assert relevant.verified is True


def test_canonical_proposition_reuse_and_hitl_necessity_heldout() -> None:
    accepted = [
        {
            "factId": "fact-existing-1",
            "caseRevision": 1,
            "state": "ACCEPTED",
            "authority": "HUMAN_PROVIDED",
            "statement": "The company actively uses this CV ranking system for commercial hiring.",
        }
    ]
    # Held-out paraphrase with different surface words but identical canonical proposition
    # (ORGANIZATION, USE, COMMERCIAL_HIRING, FACTUAL, CURRENT)
    prop = extract_proposition_identity("Does the organization use this tool for recruitment?")
    assert prop["subject"] == "ORGANIZATION"
    assert prop["predicate"] == "USE"
    assert prop["purpose"] == "COMMERCIAL_HIRING"
    match = find_matching_accepted_fact(
        "Does the organization use this tool for recruitment?",
        accepted,
    )
    assert match is not None
    assert match.record_id == "fact-existing-1"

    # Non-material HITL must be rejected without interrupting user
    non_material = evaluate_hitl_necessity(
        question="Is the variable name styled in camelCase?",
        unresolved_fact="naming_style",
        decision_impact=["Optional clarification, nice to have only."],
        criterion_ids=["C-1"],
    )
    assert non_material.allow_hitl is False
    assert non_material.code == "NON_MATERIAL_HUMAN_REQUEST"

    # A specific material external fact remains eligible without asking for an entire dossier.
    genuine = evaluate_hitl_necessity(
        question="Does the third-party vendor hold a current ISO/IEC 27001 audit certificate?",
        unresolved_fact="vendor_audit_certificate",
        decision_impact=["Determines whether third-party processor safeguard criterion is met."],
        criterion_ids=["C-1"],
        accepted_facts=accepted,
    )
    assert genuine.allow_hitl is True
    assert genuine.code == "HITL_REQUIRED"

    # Regression: 'auth' inside 'authority' must never misclassify supervisory-authority DPIA filing as TECHNICAL.
    dpia = evaluate_hitl_necessity(
        question="Has your organization filed and registered a formal DPIA with the supervisory authority?",
        unresolved_fact="Whether the organization has filed and registered a formal DPIA with the supervisory authority.",
        decision_impact=["Determines whether organizational DPIA filing obligation is met."],
        criterion_ids=["C-1"],
        accepted_facts=[],
    )
    assert dpia.allow_hitl is True
    assert dpia.code == "HITL_REQUIRED"


def test_reachability_and_hash_mismatch_guards() -> None:
    auth = {"C-1": {"criterionId": "C-1", "statement": "Active auth module must enforce user check."}}
    legacy_vs_active = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "NON_COMPLIANT",
            "rationale": "Found ENABLE_AUTH = False in legacy_auth.py.",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-legacy"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "C-1",
                    "outcome": "NOT_MET",
                    "rationale": "legacy_auth disables auth check.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-legacy"}],
                }
            ],
        },
        evidence_by_id={
            "ev-legacy": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "payload": {"path": "src/legacy_auth.py", "excerpt": "ENABLE_AUTH = False # deprecated unused"},
            },
            "ev-v2": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "payload": {"path": "src/v2_auth.py", "excerpt": "ENABLE_AUTH = True\ndef enforce_auth(user): pass"},
            },
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        authoritative_criteria_by_id=auth,
        pinned_commit="abc",
    )
    assert legacy_vs_active.verified is False
    assert "REACHABILITY_VERIFICATION_REQUIRED" in legacy_vs_active.issues

    tampered = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Active auth enforced.",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-v2"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "C-1",
                    "outcome": "MET",
                    "rationale": "Active auth check enforced.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-v2"}],
                }
            ],
        },
        evidence_by_id={
            "ev-v2": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "excerptHashMismatch": True,
                "payload": {"path": "src/v2_auth.py", "excerpt": "ENABLE_AUTH = True\ndef enforce_auth(user): pass"},
            },
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        authoritative_criteria_by_id=auth,
        pinned_commit="abc",
    )
    assert tampered.verified is False
    assert "EVIDENCE_EXCERPT_HASH_MISMATCH:ev-v2" in tampered.issues


def test_unsupported_non_compliant_from_absence_of_caller_rejected() -> None:
    auth = {"C-1": {"criterionId": "C-1", "statement": "System must enforce human_approved review gate before automated action."}}
    false_nc = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "NON_COMPLIANT",
            "rationale": "Found review_gate in oversight.py, but no caller was found in the repository, so it does not establish enforcement.",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-gate"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "C-1",
                    "outcome": "NOT_MET",
                    "rationale": "review_gate checks human_approved, but no caller or entrypoint was located.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-gate"}],
                }
            ],
        },
        evidence_by_id={
            "ev-gate": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "payload": {
                    "path": "src/oversight.py",
                    "excerpt": "def review_gate(human_approved: bool) -> bool:\n    if not human_approved:\n        raise PermissionError('Human review required')\n    return True",
                },
            },
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        authoritative_criteria_by_id=auth,
        pinned_commit="abc",
    )
    assert false_nc.verified is False
    assert "UNSUPPORTED_NON_COMPLIANT_FROM_ABSENCE_OF_CALLER" in false_nc.issues

    # Concrete violation (e.g. plaintext PII print) MUST still be accepted as NON_COMPLIANT!
    real_nc = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "NON_COMPLIANT",
            "rationale": "logger.py prints raw email and phone numbers in plaintext.",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-log"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "C-1",
                    "outcome": "NOT_MET",
                    "rationale": "log_user prints RAW_PII email and phone directly.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-log"}],
                }
            ],
        },
        evidence_by_id={
            "ev-log": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "payload": {
                    "path": "src/logger.py",
                    "excerpt": "def log_user(email: str, phone: str) -> None:\n    print(f'RAW_PII email={email} phone={phone}')",
                },
            },
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        authoritative_criteria_by_id={"C-1": {"criterionId": "C-1", "statement": "System must not log raw email or phone numbers in plaintext."}},
        pinned_commit="abc",
    )
    assert real_nc.verified is True
    assert false_nc.recovery_options
    assert false_nc.disposition != "AUTO_ACCEPT"


def test_semantic_verifier_never_returns_auto_accept_when_reachability_fails() -> None:
    """Ensure semantic verification failures never emit a contradictory AUTO_ACCEPT disposition."""
    res = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "NON_COMPLIANT",
            "rationale": "legacy_auth.py has ENABLE_AUTH = False",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-legacy"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "C-1",
                    "outcome": "NOT_MET",
                    "rationale": "ENABLE_AUTH = False disables auth in legacy_auth.py",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-legacy"}],
                }
            ],
        },
        evidence_by_id={
            "ev-legacy": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "payload": {"path": "src/legacy_auth.py", "excerpt": "ENABLE_AUTH = False"},
            },
            "ev-active": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "payload": {"path": "src/v2_auth.py", "excerpt": "ENABLE_AUTH = True"},
            },
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        authoritative_criteria_by_id={"C-1": {"criterionId": "C-1", "statement": "Active authentication module must enforce user check."}},
        pinned_commit="abc",
    )
    assert res.verified is False
    assert "REACHABILITY_VERIFICATION_REQUIRED" in res.issues
    assert res.disposition != "AUTO_ACCEPT"
    assert res.recovery_options


def test_unrelated_search_coverage_does_not_suppress_hitl_and_independent_judge_runs() -> None:
    """P0-03 & P0-02: Unrelated SEARCH_COVERAGE must not suppress HITL; independent judge rejects contradiction."""
    from assessment_root.fact_resolution import evaluate_hitl_necessity

    unrelated_cov = {
        "evidenceId": "ev-cov-auth",
        "type": "SEARCH_COVERAGE",
        "state": "ACCEPTED",
        "repositoryCommit": "abc",
        "payload": {
            "knownGaps": [],
            "queries": [{"tool": "grep", "pattern": "jwt", "truncated": False}],
            "directSourceFallbacks": [{"path": "/src/auth.py"}],
        },
    }
    res_hitl = evaluate_hitl_necessity(
        question="Does the system process biometric facial recognition data?",
        unresolved_fact="Whether biometric facial recognition data is processed.",
        decision_impact=["Determines biometric liveness applicability."],
        resolution_attempts=["Searched /src for biometric; 0 hits."],
        accepted_evidence=[unrelated_cov],
        condition_ref={"legalRequirementId": "LR-1", "kind": "APPLICABILITY_CONDITION", "index": 0},
        repository_view={"coverageLimited": False, "skippedEntries": []},
        pinned_commit="abc",
    )
    assert res_hitl.allow_hitl is True

    # The independent judge reviews the submitted rationale as a claim, not as evidence.
    seen_payloads: list[dict] = []

    def _fake_judge(payload: dict) -> dict:
        seen_payloads.append(payload)
        return {"status": "CONTRADICTS", "issueCode": "INDEPENDENT_JUDGE_REJECTED", "reason": "Source implements rate limiter."}

    ver = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "NON_COMPLIANT",
            "rationale": "Missing rate limiter.",
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"},
                {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
            ],
            "criteria": [
                {
                    "criterionId": "C-1",
                    "outcome": "NOT_MET",
                    "rationale": "Missing threshold.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"}],
                }
            ],
        },
        evidence_by_id={
            "ev-src": {
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": "abc",
                "payload": {"path": "src/rate_limiter.py", "excerpt": "def allow_request(counter, max_requests=100): ..."},
            },
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        authoritative_criteria_by_id={"C-1": {"criterionId": "C-1", "statement": "Rate limiter must enforce threshold."}},
        pinned_commit="abc",
        semantic_judge=_fake_judge,
    )
    assert len(seen_payloads) == 1
    proposed = seen_payloads[0]["proposedVerdict"]
    assert proposed["rationale"] == "Missing rate limiter."
    assert proposed["rationaleTruncated"] is False
    assert proposed["criteria"][0]["rationale"] == "Missing threshold."
    assert proposed["criteria"][0]["rationaleTruncated"] is False
    assert ver.verified is False
    assert "INDEPENDENT_JUDGE_REJECTED" in ver.issues


def test_accepted_fact_consumption_metadata_heldout() -> None:
    accepted = [
        {
            "factId": "fact-hiring-1",
            "caseRevision": 2,
            "state": "ACCEPTED",
            "authority": "HUMAN_PROVIDED",
            "evidenceIds": ["ev-doc-1"],
            "statement": "The company actively uses this CV ranking system for commercial hiring.",
        }
    ]
    match = find_matching_accepted_fact(
        "Does the organization use this tool for commercial hiring?",
        accepted,
        expected_case_revision=2,
    )
    assert match is not None
    assert match.record_id == "fact-hiring-1"
    assert match.authority == "HUMAN_PROVIDED"
    assert match.case_revision == 2
    assert match.evidence_ids == ("ev-doc-1",)


def test_canonical_decision_guidance_excludes_unknown_final_outcome() -> None:
    """Verify semantic verifier recovery guidance preserves only COMPLIANT, NON_COMPLIANT, NOT_APPLICABLE."""
    res = verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE",
            "compliance": "COMPLIANT",
            "rationale": "Unsupported claim.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"}],
            "criteria": [
                {
                    "criterionId": "C-1",
                    "outcome": "MET",
                    "rationale": "Only coverage cited.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"}],
                }
            ],
        },
        evidence_by_id={
            "ev-cov": {"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "abc", "payload": {"knownGaps": [], "queries": []}},
        },
        fact_by_id={},
        authoritative_criteria_by_id={"C-1": {"criterionId": "C-1", "statement": "Rate limiter enforces threshold."}},
        pinned_commit="abc",
    )
    assert res.verified is False
    assert all("UNKNOWN:" not in opt for opt in res.recovery_options)
    assert any(opt.startswith("RECOVER_EVIDENCE:") for opt in res.recovery_options)
    guidance = " ".join(res.recovery_options) + " " + " ".join(res.repair_hints)
    assert "UNKNOWN`" not in guidance and "mark UNKNOWN" not in guidance


def test_typed_fact_need_duplicate_check_and_rejected_decision_loop_guard(tmp_path) -> None:
    """Verify typed FactNeed respects duplicate-fact guards and rejected decision proposals break loops."""
    import json
    from unittest.mock import MagicMock
    from assessment_root.tools import RootRun, build_root_tools

    client = MagicMock()
    client.context.return_value = {
        "caseRevision": 1,
        "ruleSetVersionId": "rs-1",
        "repositorySnapshotId": "snap-1",
        "repositoryCommit": "a" * 40,
        "coverage": [{"assessmentRuleId": "ER-1", "assessmentRuleVersion": "v1", "resolutionState": "PENDING", "decisionRevision": 0}],
        "facts": [
            {
                "factId": "fact-existing-1",
                "caseRevision": 1,
                "kind": "FACT",
                "state": "ACCEPTED",
                "authority": "HUMAN_PROVIDED",
                "statement": "The system is actively used for commercial hiring.",
                "evidenceIds": [],
            }
        ],
        "evidence": [
            {
                "evidenceId": "ev-cov",
                "type": "SEARCH_COVERAGE",
                "state": "ACCEPTED",
                "repositoryCommit": "a" * 40,
                "payload": {"queries": [{"tool": "grep", "pattern": "hire", "scope": ".", "resultCount": 0, "truncated": False}], "inspectedPaths": ["src/app.py"], "knownGaps": []},
            }
        ],
        "openHumanRequestIds": [],
        "humanRequests": [],
    }
    client.rule_set.return_value = {
        "ruleSetVersionId": "rs-1",
        "legalRequirements": [{"legalRequirementId": "LR-1", "title": "t", "proposition": "commercial hiring"}],
        "contextRelations": [],
        "assessmentRules": [{"assessmentRuleId": "ER-1", "assessmentRuleVersion": "v1", "legalRequirementIds": ["LR-1"], "criteria": [{"criterionId": "C-1", "statement": "Rate limiter enforces threshold."}]}],
    }

    run = RootRun(client=client, assessment_id="a1", thread_id="t1", execution_id="e1", backend=None)
    tools = {t.name: t for t in build_root_tools(run)}

    # 1. Typed fact_need without source_request_id must still check duplicate accepted facts.
    dup_out = json.loads(tools["open_human_request"].func(
        assessment_rule_id="ER-1",
        criterion_ids=["C-1"],
        question="Whether the system is currently used for commercial hiring.",
        unresolved_fact="Whether the system is actively used for commercial hiring",
        decision_impact=["Applicability"],
        resolution_attempts=["Checked accepted facts"],
        fact_need={
            "fact_key": "commercial_hiring_use",
            "category": "OPERATIONAL",
            "subject": "ORGANIZATION",
            "predicate": "USE",
            "object_or_value": "commercial hiring",
            "scope": "PRODUCTION",
            "question_intent": "EXISTENCE",
        },
    ))
    assert dup_out["ok"] is False
    assert dup_out["code"] == "DUPLICATE_FACT_ALREADY_ACCEPTED"

    # 2. Second identical locally rejected submit_rule_decision proposal must trigger DUPLICATE_REJECTED_DECISION_PROPOSAL.
    bad_args = {
        "assessment_rule_id": "ER-1",
        "applicability": "APPLICABLE",
        "rationale": "Only coverage cited.",
        "legal_context_ids": ["LR-1"],
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"}],
        "criteria": [{"criterion_id": "C-1", "outcome": "MET", "rationale": "Only coverage cited.", "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"}]}],
        "compliance": "COMPLIANT",
    }
    first_rej = json.loads(tools["submit_rule_decision"].func(**bad_args))
    assert first_rej["ok"] is False
    assert first_rej["code"] == "SEMANTIC_VERIFICATION_FAILED"
    assert "UNKNOWN`" not in str(first_rej.get("recoveryGuidance", ""))

    second_rej = json.loads(tools["submit_rule_decision"].func(**bad_args))
    assert second_rej["ok"] is False
    assert second_rej["code"] == "DUPLICATE_REJECTED_DECISION_PROPOSAL"


def _rejecting_rule_tools():
    """Root tools for one rule whose every proposal is rejected because it cites only SEARCH_COVERAGE."""
    from unittest.mock import MagicMock
    from assessment_root.tools import RootRun, build_root_tools

    client = MagicMock()
    client.context.return_value = {
        "caseRevision": 1,
        "ruleSetVersionId": "rs-1",
        "repositorySnapshotId": "snap-1",
        "repositoryCommit": "a" * 40,
        "coverage": [{"assessmentRuleId": "ER-1", "assessmentRuleVersion": "v1", "resolutionState": "PENDING", "decisionRevision": 0}],
        "facts": [],
        "evidence": [{
            "evidenceId": "ev-cov", "type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": "a" * 40,
            "payload": {"queries": [{"tool": "grep", "pattern": "hire", "scope": ".", "resultCount": 0, "truncated": False}],
                        "inspectedPaths": ["src/app.py"], "knownGaps": []},
        }],
        "openHumanRequestIds": [],
        "humanRequests": [],
    }
    client.rule_set.return_value = {
        "ruleSetVersionId": "rs-1",
        "legalRequirements": [{"legalRequirementId": "LR-1", "title": "t", "proposition": "commercial hiring"}],
        "contextRelations": [],
        "assessmentRules": [{"assessmentRuleId": "ER-1", "assessmentRuleVersion": "v1", "legalRequirementIds": ["LR-1"],
                             "criteria": [{"criterionId": "C-1", "statement": "Rate limiter enforces threshold."}]}],
    }
    run = RootRun(client=client, assessment_id="a1", thread_id="t1", execution_id="e1", backend=None)
    tools = {t.name: t for t in build_root_tools(run)}
    tools["_run"] = run
    return tools


def _rejected_proposal(tools, applicability: str, compliance: str | None, rationale: str,
                       evidence_id: str = "ev-cov") -> dict:
    import json

    reference = {"type": "ASSESSMENT_EVIDENCE", "id": evidence_id}
    outcome = {"COMPLIANT": "MET", "NON_COMPLIANT": "NOT_MET"}.get(compliance or "")
    return json.loads(tools["submit_rule_decision"].func(
        assessment_rule_id="ER-1", applicability=applicability, rationale=rationale,
        legal_context_ids=["LR-1"], references=[reference],
        criteria=[{"criterion_id": "C-1", "outcome": outcome, "rationale": rationale, "references": [reference]}] if outcome else [],
        compliance=compliance,
    ))


def test_rejections_that_flip_between_outcomes_point_to_a_single_fact_instead_of_another_variant() -> None:
    tools = _rejecting_rule_tools()

    first = _rejected_proposal(tools, "APPLICABLE", "COMPLIANT", "Cites missing evidence, first attempt.", "ev-missing")
    second = _rejected_proposal(tools, "NOT_APPLICABLE", None, "Cites missing evidence, second attempt.", "ev-missing")
    third = _rejected_proposal(tools, "APPLICABLE", "NON_COMPLIANT", "Cites missing evidence, third attempt.", "ev-missing")

    for rejected in (first, second, third):
        assert rejected["ok"] is False and rejected["code"] == "SEMANTIC_VERIFICATION_FAILED"
    assert "convergenceGuidance" not in first and "convergenceGuidance" not in second
    guidance = third["convergenceGuidance"]
    assert "Stop switching outcomes" in guidance
    assert "open_human_request" in guidance and "Assumption:" in guidance
    assert "a missing, answerable business fact" in guidance
    assert "only for applicability" in guidance


def test_a_new_case_revision_restarts_the_flip_count_because_the_facts_changed() -> None:
    tools = _rejecting_rule_tools()
    for applicability, compliance in (("APPLICABLE", "COMPLIANT"), ("NOT_APPLICABLE", None)):
        _rejected_proposal(tools, applicability, compliance, f"Cites missing evidence {applicability}.", "ev-missing")

    tools["_run"].client.context.return_value["caseRevision"] = 2  # a customer answer or new fact changes the case
    after_change = _rejected_proposal(tools, "APPLICABLE", "NON_COMPLIANT", "Cites missing evidence again.", "ev-missing")

    assert after_change["ok"] is False and "convergenceGuidance" not in after_change


def test_repeated_rejections_of_the_same_outcome_do_not_claim_the_agent_is_flip_flopping() -> None:
    tools = _rejecting_rule_tools()

    rejections = [
        _rejected_proposal(tools, "APPLICABLE", "COMPLIANT", f"Cites missing evidence, attempt {attempt}.", "ev-missing")
        for attempt in range(4)
    ]

    assert all(rejected["ok"] is False for rejected in rejections)
    assert all("convergenceGuidance" not in rejected for rejected in rejections)


def test_hitl_keeps_audit_judgments_with_root() -> None:
    fixture = Path(__file__).resolve().parents[1] / "evals/fixtures/audit_judgment_hitl_cases.json"
    for case in json.loads(fixture.read_text(encoding="utf-8")):
        question = case["question"]
        # Preserve the historical corpus and apply today's source-only scope
        # to its three previously eligible live-deployment questions.
        outside_source = question in {
            "Which approval mode is currently configured in your live deployment?",
            "Which backend does your gateway route to in the live deployment?",
            "Hệ thống được triển khai cho những nhóm người dùng nào, ở nước nào?",
        }
        allowed = case["allow_hitl"] and not outside_source
        result = evaluate_hitl_necessity(
            question=question,
            unresolved_fact="A material condition of the pinned obligation",
            decision_impact=["Determines whether the pinned obligation applies."],
            condition_ref={"elementId": "risk-scope"},
        )
        assert result.allow_hitl is allowed, question
        assert result.code == ("OUTSIDE_REPOSITORY_ASSESSMENT_SCOPE" if outside_source else case["expected_code"]), question


_RULE_CONTEXT = {"legalRequirements": [{"legalRequirementId": "LR-1"}, {"legalRequirementId": "LR-2"}]}


def _decision_citing(fact_id: str, legal_context_id: str) -> dict:
    return {
        "applicability": "NOT_APPLICABLE",
        "rationale": "The customer confirmed the stated workflow.",
        "legalContextRefs": [{"legalContextId": legal_context_id}],
        "references": [{"type": "CONFIRMED_FACT", "factId": fact_id}],
        "criteria": [],
    }


def test_mistyped_fact_and_provision_locator_get_actionable_hints_before_any_judge_call() -> None:
    """A copy slip in a UUID or a provision locator used as a legal context must be answered with the right IDs."""
    fact_id = "e9ffebb3-0dc0-4301-9c2f-73fa32191952"
    mistyped = "e9ffebb3-0dc-4301-9c2f-73fa32191952"
    judge_calls: list[dict] = []

    def _judge(payload: dict) -> dict:
        judge_calls.append(payload)
        return {"status": "ENTAILS"}

    result = verify_rule_decision_proposal(
        _decision_citing(mistyped, "doc-1::art-3::cl-1::pt-c"),
        evidence_by_id={},
        fact_by_id={fact_id: {"factId": fact_id, "evidenceIds": []}},
        authoritative_rule_context=_RULE_CONTEXT,
        semantic_judge=_judge,
    )

    assert result.verified is False
    assert judge_calls == []
    assert f"UNKNOWN_FACT_REFS:{mistyped}" in result.issues
    assert "UNKNOWN_LEGAL_CONTEXT:doc-1::art-3::cl-1::pt-c" in result.issues
    hints = " ".join(result.repair_hints)
    assert f"closest accepted fact ID is {fact_id}" in hints
    assert "Valid IDs: LR-1, LR-2." in hints


def test_linked_legal_context_passes_and_unknown_rule_scope_is_not_guessed() -> None:
    fact_id = "fact-1"
    fact_by_id = {fact_id: {"factId": fact_id, "evidenceIds": []}}

    linked = verify_rule_decision_proposal(
        _decision_citing(fact_id, "LR-2"), evidence_by_id={}, fact_by_id=fact_by_id,
        authoritative_rule_context=_RULE_CONTEXT,
    )
    unscoped = verify_rule_decision_proposal(
        _decision_citing(fact_id, "anything"), evidence_by_id={}, fact_by_id=fact_by_id,
        authoritative_rule_context=None,
    )
    no_linked_requirements = verify_rule_decision_proposal(
        _decision_citing(fact_id, "anything"), evidence_by_id={}, fact_by_id=fact_by_id,
        authoritative_rule_context={"legalRequirements": []},
    )

    for result in (linked, unscoped, no_linked_requirements):
        assert not any(issue.startswith(("UNKNOWN_LEGAL_CONTEXT", "UNKNOWN_FACT_REFS")) for issue in result.issues)
