"""Tests for fact resolution and HITL routing."""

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


def test_unrelated_search_coverage_does_not_suppress_hitl() -> None:
    """Unrelated SEARCH_COVERAGE must not suppress HITL."""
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


def test_typed_fact_need_duplicate_check(tmp_path) -> None:
    """Verify typed FactNeed respects duplicate-fact guards."""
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
