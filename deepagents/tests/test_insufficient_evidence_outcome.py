"""LCSP-442: the Root's honest "insufficient evidence" terminal outcome (Python side).

An auditor that has investigated a criterion to the end of its bounded search may mark it ``NOT_DETERMINED``
with a named gap instead of looping or forcing a verdict; the rule then ends ``INSUFFICIENT_EVIDENCE``. These
tests pin the tool contract the model sees, the local semantic verifier that guards the submission, the
correction feedback for an API rejection and the prompts that teach the outcome. The server gate, the
report and the UI have their own suites; this file never needs a provider, a database or the network.
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from assessment_root.agent import ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI
from assessment_root.client import AssessmentApiError
from assessment_root.evidence_policy import DECISION_DISPOSITIONS
from assessment_root.semantic_verifier import verify_rule_decision_proposal
from assessment_root.tools import (
    CriterionDecisionArgs,
    CriterionGapArgs,
    RootRun,
    SubmitDecisionArgs,
    _failure,
    build_root_tools,
)

PIN = "a" * 40


# --- fixtures -------------------------------------------------------------------------------------------------


def _coverage(*, known_gaps: list[str] | None = None, truncated: bool = False) -> dict[str, Any]:
    """A recorded SEARCH_COVERAGE receipt; complete unless it names a gap or a truncated query."""
    return {
        "type": "SEARCH_COVERAGE",
        "state": "ACCEPTED",
        "repositoryCommit": PIN,
        "payload": {
            "queries": [{"tool": "grep", "pattern": "training", "scope": ".", "resultCount": 0, "truncated": truncated}],
            "inspectedPaths": ["src/app.py"],
            "knownGaps": known_gaps or [],
        },
    }


def _source() -> dict[str, Any]:
    # Its wording overlaps criterion C-1 of the fake rule, so the offline relevance floor treats it as on-topic.
    excerpt = "def approve(output, reviewer):\n    # Staff are trained before approving outputs.\n    require_training(reviewer)"
    return {
        "type": "REPOSITORY_SOURCE",
        "state": "ACCEPTED",
        "repositoryCommit": PIN,
        "payload": {"path": "src/app.py", "startLine": 1, "endLine": 3, "excerpt": excerpt},
    }


def _ref(evidence_id: str) -> dict[str, str]:
    return {"type": "ASSESSMENT_EVIDENCE", "evidenceId": evidence_id}


def _gap(**override: Any) -> dict[str, Any]:
    return {
        "kind": "NOT_OBSERVABLE",
        "missingInformation": "Whether reviewers are trained before they approve outputs.",
        "attempts": ["Searched the repository for training material and found none."],
        **override,
    }


def _criterion(criterion_id: str, outcome: str, *, refs: list[str] | None = None, gap: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "criterionId": criterion_id,
        "outcome": outcome,
        "rationale": f"Finding for {criterion_id}.",
        "references": [_ref(ref) for ref in (refs if refs is not None else ["ev-cov"])],
        **({"gap": gap} if gap is not None else {}),
    }


def _undetermined(criterion_id: str = "C-1", **override: Any) -> dict[str, Any]:
    return _criterion(criterion_id, "NOT_DETERMINED", gap=_gap(**override))


def _decision(compliance: str, criteria: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "applicability": "APPLICABLE",
        "compliance": compliance,
        "rationale": "Bounded investigation could not settle the staff-training criterion.",
        "references": [_ref("ev-cov")],
        "criteria": criteria,
    }


def _verify(
    decision: dict[str, Any], *, evidence: dict[str, Any] | None = None,
    observed_violation_evidence: dict[str, str] | None = None,
):
    return verify_rule_decision_proposal(
        decision,
        evidence_by_id=evidence if evidence is not None else {"ev-cov": _coverage(), "ev-src": _source()},
        fact_by_id={},
        pinned_commit=PIN,
        observed_violation_evidence_by_criterion=observed_violation_evidence,
    )


# --- the verifier: when an abstention is the auditor's honest conclusion --------------------------------------


def test_a_gap_backed_by_complete_search_coverage_is_accepted_as_a_deferral() -> None:
    result = _verify(_decision("INSUFFICIENT_EVIDENCE", [_undetermined()]))

    assert result.verified is True
    assert result.issues == ()
    # An abstention is a deferral, never an auto-accepted conclusion.
    assert result.disposition == DECISION_DISPOSITIONS["DEFER_AS_UNKNOWN"]


@pytest.mark.parametrize(
    "gap",
    [
        None,
        {"kind": "HUMAN_FACT_UNAVAILABLE", "missingInformation": "x", "attempts": ["asked"]},
        {"kind": "NOT_FOUND", "missingInformation": "   ", "attempts": ["searched"]},
        {"kind": "NOT_FOUND", "missingInformation": "The retention period.", "attempts": []},
        {"kind": "NOT_FOUND", "missingInformation": "The retention period.", "attempts": ["  "]},
    ],
    ids=["no-gap", "kind-outside-v1", "blank-missing-information", "no-attempts", "blank-attempt"],
)
def test_an_undetermined_criterion_must_name_a_valid_gap(gap: dict[str, Any] | None) -> None:
    result = _verify(_decision("INSUFFICIENT_EVIDENCE", [_criterion("C-1", "NOT_DETERMINED", gap=gap)]))

    assert result.verified is False
    assert "ABSTENTION_GAP_REQUIRED:C-1" in result.issues
    assert any("NOT_OBSERVABLE" in hint and "NOT_FOUND" in hint for hint in result.repair_hints)


def test_an_undetermined_criterion_must_cite_the_recorded_search_coverage() -> None:
    # The decision cites the coverage, but the criterion itself cites only a source excerpt: the proof is per criterion.
    result = _verify(_decision("INSUFFICIENT_EVIDENCE", [_criterion("C-1", "NOT_DETERMINED", refs=["ev-src"], gap=_gap())]))

    assert result.verified is False
    assert "ABSTENTION_COVERAGE_REQUIRED:C-1" in result.issues
    assert any("record_search_coverage" in hint for hint in result.repair_hints)


def test_an_unknown_coverage_reference_is_reported_once_not_as_a_missing_proof() -> None:
    result = _verify(_decision("INSUFFICIENT_EVIDENCE", [_criterion("C-1", "NOT_DETERMINED", refs=["ev-typo"], gap=_gap())]))

    assert result.verified is False
    assert "UNKNOWN_EVIDENCE_REFS:ev-typo" in result.issues
    assert not any(issue.startswith("ABSTENTION_COVERAGE_REQUIRED") for issue in result.issues)


@pytest.mark.parametrize(
    "coverage",
    [_coverage(known_gaps=["no access to the deployment pipeline"]), _coverage(truncated=True)],
    ids=["names-a-known-gap", "truncated-query"],
)
def test_incomplete_search_coverage_never_proves_an_abstention(coverage: dict[str, Any]) -> None:
    result = _verify(
        _decision("INSUFFICIENT_EVIDENCE", [_undetermined()]),
        evidence={"ev-cov": coverage, "ev-src": _source()},
    )

    assert result.verified is False
    assert "COUNTEREVIDENCE_NOT_CHECKED" in result.issues
    # The investigation is not finished, so the correction is to search again, not to defer.
    assert result.disposition == DECISION_DISPOSITIONS["INVESTIGATE_FURTHER"]


@pytest.mark.parametrize(
    ("compliance", "criteria", "expected_issue"),
    [
        ("COMPLIANT", [_criterion("C-1", "MET", refs=["ev-src"]), _undetermined("C-2")], "COMPLIANT_REQUIRES_ALL_CRITERIA_MET"),
        ("INSUFFICIENT_EVIDENCE", [_criterion("C-1", "MET", refs=["ev-src"])], "INSUFFICIENT_EVIDENCE_REQUIRES_NOT_DETERMINED_CRITERION"),
        (
            "INSUFFICIENT_EVIDENCE",
            [_criterion("C-1", "NOT_MET", refs=["ev-src"]), _undetermined("C-2")],
            "INSUFFICIENT_EVIDENCE_FORBIDS_NOT_MET_CRITERION",
        ),
    ],
    ids=["compliant-beside-undetermined", "abstention-without-undetermined", "abstention-hiding-a-violation"],
)
def test_the_rule_outcome_must_follow_from_its_criteria(compliance: str, criteria: list[dict[str, Any]], expected_issue: str) -> None:
    result = _verify(_decision(compliance, criteria))

    assert result.verified is False
    assert expected_issue in result.issues


def test_a_proved_violation_stays_non_compliant_beside_an_undetermined_criterion() -> None:
    result = _verify(
        _decision("NON_COMPLIANT", [_criterion("C-1", "NOT_MET", refs=["ev-src"]), _undetermined("C-2")]),
    )

    assert result.verified is True, result.issues
    # A violation is a conclusion: it is auto-accepted, not downgraded to a deferral by the other criterion's gap.
    assert result.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"]


def test_an_abstention_is_not_accepted_while_any_other_check_fails() -> None:
    # A bad gap and a stale commit together must not be waved through as a deferral.
    stale = {"ev-cov": {**_coverage(), "repositoryCommit": "b" * 40}, "ev-src": _source()}
    result = _verify(_decision("INSUFFICIENT_EVIDENCE", [_undetermined()]), evidence=stale)

    assert result.verified is False
    assert result.disposition != DECISION_DISPOSITIONS["DEFER_AS_UNKNOWN"]


def test_recovery_options_offer_the_abstention_only_with_its_proof() -> None:
    result = _verify(_decision("COMPLIANT", [_undetermined()]))

    option = next(item for item in result.recovery_options if item.startswith("INSUFFICIENT_EVIDENCE:"))
    assert "NOT_DETERMINED" in option and "SEARCH_COVERAGE" in option and "gap" in option


# --- the tool contract the model sees -------------------------------------------------------------------------


def _criterion_args(**override: Any) -> dict[str, Any]:
    return {
        "criterion_id": "C-1",
        "outcome": "NOT_DETERMINED",
        "rationale": "Nothing the repository holds shows it.",
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"}],
        "gap": {"kind": "NOT_FOUND", "missing_information": "The retention period.", "attempts": ["Searched for retention settings."]},
        **override,
    }


def test_the_tool_accepts_an_undetermined_criterion_with_its_gap() -> None:
    parsed = CriterionDecisionArgs.model_validate(_criterion_args())

    assert parsed.outcome == "NOT_DETERMINED"
    assert parsed.gap is not None and parsed.gap.kind == "NOT_FOUND"


@pytest.mark.parametrize(
    "override",
    [
        {"gap": None},
        {"outcome": "MET"},
        {"outcome": "NOT_MET"},
    ],
    ids=["undetermined-without-gap", "met-with-gap", "not-met-with-gap"],
)
def test_a_gap_belongs_to_an_undetermined_criterion_and_only_to_it(override: dict[str, Any]) -> None:
    with pytest.raises(ValidationError) as caught:
        CriterionDecisionArgs.model_validate(_criterion_args(**override))

    message = str(caught.value)
    assert "C-1" in message and "gap" in message


@pytest.mark.parametrize(
    "gap",
    [
        {"kind": "HUMAN_FACT_UNAVAILABLE", "missing_information": "x", "attempts": ["asked"]},
        {"kind": "NOT_FOUND", "missing_information": "   ", "attempts": ["searched"]},
        {"kind": "NOT_FOUND", "missing_information": "x", "attempts": []},
        {"kind": "NOT_FOUND", "missing_information": "x", "attempts": ["  "]},
        {"kind": "NOT_FOUND", "missing_information": "x", "attempts": [f"attempt {i}" for i in range(11)]},
        {"kind": "NOT_FOUND", "missing_information": "x" * 2001, "attempts": ["searched"]},
        {"kind": "NOT_FOUND", "missing_information": "x", "attempts": ["searched"], "extra": "field"},
    ],
    ids=["kind-outside-v1", "blank-missing-information", "no-attempts", "blank-attempt", "too-many-attempts", "overlong-text", "unknown-field"],
)
def test_the_gap_is_bounded_like_the_server_contract(gap: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        CriterionGapArgs.model_validate(gap)


def test_gap_text_is_trimmed_before_it_is_submitted() -> None:
    gap = CriterionGapArgs.model_validate({"kind": "NOT_OBSERVABLE", "missing_information": "  who approves  ", "attempts": ["  asked  "]})

    assert gap.missing_information == "who approves"
    assert gap.attempts == ["asked"]


def _submit_args(**override: Any) -> dict[str, Any]:
    return {
        "assessment_rule_id": "ER-1",
        "applicability": "APPLICABLE",
        "rationale": "Bounded investigation could not settle the criterion.",
        "legal_context_ids": ["LR-1"],
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"}],
        "criteria": [_criterion_args()],
        "compliance": "INSUFFICIENT_EVIDENCE",
        **override,
    }


def test_the_rule_outcome_can_be_insufficient_evidence_but_never_unknown() -> None:
    assert SubmitDecisionArgs.model_validate(_submit_args()).compliance == "INSUFFICIENT_EVIDENCE"
    for compliance in ("UNKNOWN", "INCONCLUSIVE", "NOT_DETERMINED"):
        with pytest.raises(ValidationError):
            SubmitDecisionArgs.model_validate(_submit_args(compliance=compliance))


# --- submit_rule_decision end to end against a fake API -------------------------------------------------------


def _fake_client(*, with_source: bool = True, criterion_count: int = 2) -> MagicMock:
    evidence = [{"evidenceId": "ev-cov", **_coverage()}]
    if with_source:
        evidence.append({"evidenceId": "ev-src", **_source()})
    client = MagicMock()
    client.context.return_value = {
        "caseRevision": 1,
        "ruleSetVersionId": "rs-1",
        "repositorySnapshotId": "snap-1",
        "repositoryCommit": PIN,
        "coverage": [{"assessmentRuleId": "ER-1", "assessmentRuleVersion": "v1", "resolutionState": "PENDING", "decisionRevision": 0}],
        "facts": [],
        "evidence": evidence,
        "openHumanRequestIds": [],
        "humanRequests": [],
    }
    client.rule_set.return_value = {
        "ruleSetVersionId": "rs-1",
        "legalRequirements": [{"legalRequirementId": "LR-1", "title": "t", "proposition": "p"}],
        "contextRelations": [],
        "assessmentRules": [
            {
                "assessmentRuleId": "ER-1",
                "assessmentRuleVersion": "v1",
                "legalRequirementIds": ["LR-1"],
                "criteria": [
                    {"criterionId": "C-1", "statement": "Staff are trained before approving outputs."},
                    {"criterionId": "C-2", "statement": "Approvals are logged."},
                ],
            }
        ],
    }
    # Pin the criterion count for each scenario so valid selected proposals
    # exercise the intended behavior without relying on incomplete findings.
    rule = client.rule_set.return_value["assessmentRules"][0]
    rule["criteria"] = rule["criteria"][:criterion_count]
    client.post_decision.return_value = {"decisionRevision": 1}
    return client


def _submit_tool(client: MagicMock):
    run = RootRun(client=client, assessment_id="a1", thread_id="t1", execution_id="e1", backend=None)
    return {tool.name: tool for tool in build_root_tools(run)}["submit_rule_decision"]


def test_an_honest_abstention_is_submitted_with_its_gap_in_the_server_shape() -> None:
    client = _fake_client()

    out = json.loads(_submit_tool(client).func(**_submit_args()))

    assert out["ok"] is True
    [call] = client.post_decision.call_args_list
    decision = call.args[0]["decision"]
    assert decision["compliance"] == "INSUFFICIENT_EVIDENCE"
    [criterion] = decision["criteria"]
    assert criterion["outcome"] == "NOT_DETERMINED"
    # camelCase, exactly the server's strict gap schema.
    assert criterion["gap"] == {
        "kind": "NOT_FOUND",
        "missingInformation": "The retention period.",
        "attempts": ["Searched for retention settings."],
    }
    assert criterion["references"] == [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"}]


def test_repair_replaces_partial_coverage_in_both_reference_lists_before_the_only_write():
    # Replay a rejected draft through Root's real submission tool. A complete receipt
    # may be reused but only after Root explicitly cites it in the corrected findings.
    client = _fake_client(criterion_count=1)
    client.context.return_value["evidence"].append({"evidenceId": "partial", **_coverage(truncated=True)})
    submit = _submit_tool(client)
    partial_refs = [{"type": "ASSESSMENT_EVIDENCE", "id": "partial"}]
    rejected = json.loads(submit.invoke(_submit_args(
        references=partial_refs, criteria=[_criterion_args(references=partial_refs)],
    )))
    client.post_decision.assert_not_called()
    assert rejected["code"] == "SEMANTIC_VERIFICATION_FAILED"
    assert rejected["availableCompleteCoverages"] == [{"evidenceId": "ev-cov", "queries": ["training"]}]
    fixed = json.loads(submit.invoke({
        "assessment_rule_id": "ER-1", "references": _submit_args()["references"], "criteria": [_criterion_args()],
    }))
    assert fixed["ok"], fixed
    client.post_decision.assert_called_once()
    decision = client.post_decision.call_args.args[0]["decision"]
    assert decision["references"] == decision["criteria"][0]["references"] == [_ref("ev-cov")]


def test_selected_decision_binds_direct_legal_ids_without_replacing_evidence() -> None:
    client = _fake_client(criterion_count=1)
    client.context.return_value["auditRequest"] = {
        "requestId": "audit", "scopeMode": "SELECTED_RULES", "status": "RUNNING", "selectedRuleIds": ["ER-1"],
    }
    # The model confuses the provision locator with the top-level linkage.
    # The selected rule supplies the linkage. The model's actual findings remain intact.
    out = json.loads(_submit_tool(client).func(**_submit_args(legal_context_ids=["art-7::cl-4"])))
    assert out["ok"] is True, out
    decision = client.post_decision.call_args.args[0]["decision"]
    assert decision["legalContextRefs"] == [{"legalContextId": "LR-1"}]
    assert decision["criteria"][0]["references"] == [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"}]


def test_selected_decision_rejects_missing_pinned_criterion_before_api_write() -> None:
    client = _fake_client()
    client.context.return_value["auditRequest"] = {
        "requestId": "audit", "scopeMode": "SELECTED_RULES", "status": "RUNNING", "selectedRuleIds": ["ER-1"],
    }

    result = json.loads(_submit_tool(client).func(**_submit_args()))

    assert result["code"] == "PINNED_DECISION_SHAPE_INVALID"
    assert result["missingCriterionIds"] == ["C-2"]
    client.post_decision.assert_not_called()


def test_a_decided_criterion_never_carries_a_gap_key() -> None:
    client = _fake_client()
    met = {
        "criterion_id": "C-1",
        "outcome": "MET",
        "rationale": "The approval gate is enforced.",
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}],
    }

    out = json.loads(_submit_tool(client).func(**_submit_args(criteria=[met], compliance="COMPLIANT")))

    assert out["ok"] is True, out
    [criterion] = client.post_decision.call_args.args[0]["decision"]["criteria"]
    assert "gap" not in criterion


def test_an_abstention_without_recorded_coverage_is_corrected_before_the_api_is_called() -> None:
    client = _fake_client()
    uncovered = _criterion_args(references=[{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}])

    out = json.loads(_submit_tool(client).func(**_submit_args(criteria=[uncovered])))

    assert out["ok"] is False
    assert out["code"] == "SEMANTIC_VERIFICATION_FAILED"
    assert "ABSTENTION_COVERAGE_REQUIRED:C-1" in out["issues"]
    assert any("record_search_coverage" in hint for hint in out["repairHints"])
    assert out["recoveryOptions"] == []
    assert "criterion" in out["recoveryGuidance"] and "coverage" in out["recoveryGuidance"]
    client.post_decision.assert_not_called()


def test_deciding_the_criterion_after_a_rejected_abstention_is_a_new_proposal_not_a_repeat() -> None:
    client = _fake_client()
    tool = _submit_tool(client)
    uncovered = _criterion_args(references=[{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}])
    first = json.loads(tool.func(**_submit_args(criteria=[uncovered])))
    assert first["code"] == "SEMANTIC_VERIFICATION_FAILED"

    # Same rule, outcome, references and counts: only the criterion outcome changes. Re-deciding C-1 as MET is
    # still wrong for an INSUFFICIENT_EVIDENCE rule, so preflight rejects COMPLIANCE_CRITERIA_MISMATCH as a new proposal.
    met = {"criterion_id": "C-1", "outcome": "MET", "rationale": "Gate found.", "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}]}
    second = json.loads(tool.func(**_submit_args(criteria=[met])))

    assert second["code"] == "COMPLIANCE_CRITERIA_MISMATCH"
    assert second["expectedCompliance"] == "COMPLIANT"


def test_exact_rejected_abstention_skips_reverification_but_repair_reaches_it(monkeypatch) -> None:
    from assessment_root import tools as root_tools

    # Repeating the rejected packet returns the existing correction. Changing
    # only a criterion's references must be treated as a fresh proposal.
    verify = MagicMock(wraps=root_tools.verify_rule_decision_proposal)
    monkeypatch.setattr(root_tools, "verify_rule_decision_proposal", verify)
    client = _fake_client()
    tool = _submit_tool(client)
    uncovered = _criterion_args(references=[{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}])

    assert json.loads(tool.func(**_submit_args(criteria=[uncovered])))["code"] == "SEMANTIC_VERIFICATION_FAILED"
    assert json.loads(tool.func(**_submit_args(criteria=[uncovered])))["code"] == "DUPLICATE_REJECTED_DECISION_PROPOSAL"
    assert verify.call_count == 1
    updated = _criterion_args(references=[{"type": "ASSESSMENT_EVIDENCE", "id": "missing-coverage"}])
    assert json.loads(tool.func(**_submit_args(criteria=[updated])))["code"] == "SEMANTIC_VERIFICATION_FAILED"
    assert verify.call_count == 2


# --- correction feedback for an API rejection -----------------------------------------------------------------


def _rejected(*failures: str) -> dict[str, Any]:
    return _failure(AssessmentApiError(422, "DECISION_VALIDATION_FAILED", {"failures": ",".join(failures)}))


def test_a_rejection_for_missing_coverage_names_the_criterion_and_the_fix() -> None:
    out = _rejected("ABSTENTION_COVERAGE_REQUIRED:C-1", "ABSTENTION_COVERAGE_REQUIRED:C-2")

    assert out["ok"] is False and out["retryable"] is False
    assert out["failures"] == ["ABSTENTION_COVERAGE_REQUIRED:C-1", "ABSTENTION_COVERAGE_REQUIRED:C-2"]
    assert "C-1, C-2" in out["hint"]
    assert "record_search_coverage" in out["hint"] and "known_gaps=[]" in out["hint"]


@pytest.mark.parametrize(
    ("failure", "expected"),
    [
        ("COMPLIANT_OUTCOME_REQUIRES_ALL_CRITERIA_MET", "INSUFFICIENT_EVIDENCE"),
        ("NON_COMPLIANT_OUTCOME_REQUIRES_NOT_MET_CRITERION", "INSUFFICIENT_EVIDENCE"),
        ("INSUFFICIENT_EVIDENCE_OUTCOME_REQUIRES_NOT_DETERMINED_CRITERION", "COMPLIANT"),
        ("INSUFFICIENT_EVIDENCE_OUTCOME_FORBIDS_NOT_MET_CRITERION", "NON_COMPLIANT"),
    ],
)
def test_a_rule_outcome_that_does_not_follow_from_its_criteria_is_told_which_outcome_does(failure: str, expected: str) -> None:
    assert expected in _rejected(failure)["hint"]


def test_the_materiality_restatement_is_explained_only_beside_a_real_failure() -> None:
    alone = _rejected("SUFFICIENCY_MATERIALITY")
    beside = _rejected("SUFFICIENCY_MATERIALITY", "ABSTENTION_COVERAGE_REQUIRED:C-1")

    assert "only restates the gap you named" not in alone["hint"]
    assert "only restates the gap you named" in beside["hint"]


def test_a_transient_server_error_still_says_retry() -> None:
    out = _failure(AssessmentApiError(503, "SERVICE_UNAVAILABLE", {"failures": "SUFFICIENCY_MATERIALITY"}))

    assert out["retryable"] is True
    assert out["hint"] == "Transient server error; retry the same call."


# --- the prompts teach the outcome in both locales -------------------------------------------------------------


@pytest.mark.parametrize("prompt", [ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI], ids=["en", "vi"])
def test_both_root_prompts_teach_abstention_as_the_auditors_own_conclusion(prompt: str) -> None:
    for term in ("NOT_DETERMINED", "INSUFFICIENT_EVIDENCE", "NOT_OBSERVABLE", "NOT_FOUND", "SEARCH_COVERAGE"):
        assert term in prompt, term
    # The old contract (an unsettled criterion is forced into MET or NOT_MET) must be gone.
    assert "MET hoặc NOT_MET," not in prompt and "MET or NOT_MET, with" not in prompt


@pytest.mark.parametrize(("language", "clauses"), [
    ("en", (
        "Root's pre-submit check", "strongest cited counterevidence",
        "If the missing fact turned out favorably",
        "Research goals guide discovery",
        "If confirmed:", "If ruled out:",
        "same-audit evidence accepted for another rule",
        "follow the release or build entrypoint", "installed or copied", "When `ociArtifacts` is absent in a source-only repository assessment", "submit in the next decision-only turn",
    )),
    ("vi", (
        "Root tự kiểm tra trước khi nộp", "bằng chứng trái chiều mạnh nhất đã trích dẫn",
        "Nếu dữ kiện còn thiếu được xác nhận theo hướng có lợi",
        "Mục tiêu điều tra định hướng tìm kiếm",
        "Nếu được xác nhận:", "Nếu bị bác bỏ:",
        "bằng chứng đã được chấp nhận ở quy tắc khác trong cùng lượt đánh giá",
        "lần từ điểm vào phát hành hoặc build", "được cài hoặc sao chép", "Khi không có `ociArtifacts` (đánh giá mã nguồn tĩnh)", "nộp ở lượt chỉ ghi quyết định tiếp theo",
    )),
], ids=["en", "vi"])
def test_root_reviews_its_own_criterion_verdict_in_investigation_and_recovery(language, clauses):
    from assessment_root.instruction_phase import RootInstructionPhase, project_root_instruction

    from runtime_instruction_bundle import runtime_instruction

    # Production resolves the English instruction from the bundle. The Vietnamese
    # compatibility file is generated from its corresponding canonical module.
    prompt = runtime_instruction("assessment-root.system") if language == "en" else ROOT_INSTRUCTIONS_VI
    # The self-check must survive both the lean investigation view and resumed work.
    for phase in (RootInstructionPhase.INVESTIGATION, RootInstructionPhase.RECOVERY):
        projected = project_root_instruction(prompt, phase).text
        for clause in clauses:
            assert clause in projected


@pytest.mark.parametrize("name", ["assessment-root.system", "assessment-root.continuation"])
def test_the_approved_runtime_prompts_carry_the_abstention_contract(name: str) -> None:
    from runtime_instruction_bundle import runtime_instruction

    text = runtime_instruction(name)
    assert "NOT_DETERMINED" in text


def test_abstention_requires_resolving_a_material_pinned_source_lead() -> None:
    from runtime_instruction_bundle import runtime_instruction

    root = runtime_instruction("assessment-root.system")
    assert "one concrete, material source check" in root


@pytest.mark.parametrize(("outcomes", "expected"), [
    (["MET"], "COMPLIANT"),
    (["NOT_DETERMINED"], "INSUFFICIENT_EVIDENCE"),
    (["NOT_MET", "NOT_DETERMINED"], "NON_COMPLIANT"),
])
def test_selected_submission_derives_omitted_compliance_from_authored_findings(outcomes, expected):
    client = _fake_client(criterion_count=len(outcomes))
    client.context.return_value["auditRequest"] = {
        "requestId": "audit", "scopeMode": "SELECTED_RULES", "status": "RUNNING", "selectedRuleIds": ["ER-1"],
    }
    criteria = []
    for index, outcome in enumerate(outcomes, 1):
        criterion = _criterion_args(criterion_id=f"C-{index}", outcome=outcome)
        if outcome != "NOT_DETERMINED":
            criterion.pop("gap")
            criterion["references"] = [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}]
        criteria.append(criterion)
    # Reproduce T37's omitted aggregate and empty model-supplied legal links.
    args = _submit_args(criteria=criteria, compliance=None, legal_context_ids=[])
    if expected == "INSUFFICIENT_EVIDENCE":
        # The native tool must also accept fields omitted entirely.
        del args["compliance"], args["legal_context_ids"]
    out = json.loads(_submit_tool(client).invoke(args))
    assert out["ok"] is True, out
    decision = client.post_decision.call_args.args[0]["decision"]
    assert decision["compliance"] == expected
    assert [criterion["outcome"] for criterion in decision["criteria"]] == outcomes
    assert decision["legalContextRefs"] == [{"legalContextId": "LR-1"}]


def test_a_non_compliant_decision_must_carry_impact_and_exposure() -> None:
    client = _fake_client(criterion_count=1)
    client.context.return_value["auditRequest"] = {
        "requestId": "audit", "scopeMode": "SELECTED_RULES", "status": "RUNNING", "selectedRuleIds": ["ER-1"],
    }
    criterion = _criterion_args(criterion_id="C-1", outcome="NOT_MET")
    criterion.pop("gap")
    criterion["references"] = [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}]
    args = _submit_args(criteria=[criterion], compliance="NON_COMPLIANT", legal_context_ids=[])
    run = RootRun(client=client, assessment_id="a1", thread_id="t1", execution_id="e1", backend=None)
    # Metered production runs require the authoritative context; the requirement is bound to that mode.
    tool = {t.name: t for t in build_root_tools(run, require_authoritative_context=True)}["submit_rule_decision"]

    rejected = json.loads(tool.invoke(args))
    assert rejected["code"] == "RISK_BASIS_REQUIRED"
    client.post_decision.assert_not_called()

    dimension = {"level": "MEDIUM", "rationale": "Observed.", "fact_ids": [], "evidence_ids": ["ev-other"]}
    uncited = json.loads(tool.invoke({**args, "risk_basis": {"impact": dimension, "exposure": dimension}}))
    assert uncited["code"] == "RISK_BASIS_UNCITED_REFERENCE"
    assert uncited["ids"] == ["ev-other"]

    dimension = {**dimension, "evidence_ids": ["ev-src"]}
    unproven = {**dimension, "level": "HIGH"}
    refused = json.loads(tool.invoke({**args, "risk_basis": {"impact": dimension, "exposure": unproven}}))
    assert refused["code"] == "RISK_HIGH_EXPOSURE_NEEDS_DEPLOYMENT_FACT", refused

    client.context.return_value["facts"] = [{"factId": "f-code", "kind": "FACT", "state": "ACCEPTED",
                                             "authority": "EVIDENCE_CITED", "statement": "Auth is off by default."}]
    from_code = {**args, "criteria": [{**criterion, "references": [*criterion["references"], {"type": "CONFIRMED_FACT", "id": "f-code"}]}]}
    refused = json.loads(tool.invoke({**from_code, "risk_basis": {"impact": dimension, "exposure": {**unproven, "fact_ids": ["f-code"]}}}))
    assert refused["code"] == "RISK_HIGH_EXPOSURE_NEEDS_DEPLOYMENT_FACT", refused
    client.context.return_value["facts"] = []

    risk = {"impact": dimension, "exposure": dimension}
    accepted = json.loads(tool.invoke({**args, "risk_basis": risk}))
    assert accepted["ok"] is True, accepted
    stored = client.post_decision.call_args.args[0]["decision"]["riskBasis"]
    assert stored["impact"]["level"] == "MEDIUM"
    assert stored["exposure"]["evidenceIds"] == ["ev-src"]

    client.context.return_value["evidence"].append({"evidenceId": "ev-cov", "type": "SEARCH_COVERAGE", "state": "ACCEPTED"})
    searched_only = {**dimension, "evidence_ids": ["ev-cov"]}
    covered = {**args, "criteria": [{**criterion, "references": [*criterion["references"], {"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"}]}]}
    refused = json.loads(tool.invoke({**covered, "risk_basis": {"impact": searched_only, "exposure": searched_only}}))
    assert refused["code"] == "RISK_BASIS_NEEDS_OBSERVED_EVIDENCE", refused


def test_exposure_is_not_rated_high_from_code_capability_alone() -> None:
    from assessment_root.tools import SubmitDecisionArgs

    description = SubmitDecisionArgs.model_fields["risk_basis"].description
    assert "HIGH only when a HUMAN_PROVIDED fact cited in fact_ids shows" in description
    assert "Code capability does not prove deployment" in description


def test_span_receipt_cannot_establish_absence_but_can_support_abstention():
    # Reproduce the durable T38-24 shape: source spans and no search queries.
    coverage = _coverage()
    coverage["payload"].update({
        "scopes": [{"kind": "SOURCE_FILE", "path": "src/app.py"}],
        "queries": [],
        "directSourceFallbacks": [{"path": "src/app.py", "reason": "Verified source span: ev-src"}],
    })
    evidence = {"ev-cov": coverage, "ev-src": _source()}
    negative = _decision("NON_COMPLIANT", [_criterion("C-1", "NOT_MET", refs=["ev-src", "ev-cov"])])
    result = _verify(negative, evidence=evidence)
    assert not result.verified
    assert "SPAN_COVERAGE_CANNOT_ESTABLISH_ABSENCE:C-1" in result.issues

    abstention = _decision("INSUFFICIENT_EVIDENCE", [_undetermined()])
    assert _verify(abstention, evidence=evidence).verified


def test_span_receipt_requires_recorded_search_even_with_a_repository_witness():
    coverage = _coverage()
    coverage["payload"].update({
        "scopes": [{"kind": "SOURCE_FILE", "path": "src/app.py"}],
        "queries": [],
    })
    source = _source()
    source["payload"]["excerpt"] = "def approve(output, reviewer):\n    return bypass_training(output)"
    evidence = {"ev-cov": coverage, "ev-src": source}
    criterion = _criterion("C-1", "NOT_MET", refs=["ev-src", "ev-cov"])
    criterion["rationale"] = "The mandatory approval path explicitly bypasses reviewer training."
    proposal = _decision("NON_COMPLIANT", [criterion])

    rejected = _verify(proposal, evidence=evidence, observed_violation_evidence={"C-1": "ev-cov"})
    assert "SPAN_COVERAGE_CANNOT_ESTABLISH_ABSENCE:C-1" in rejected.issues
    # Marking an accepted repository span as a witness cannot expand its scope.
    relabeled = _verify(proposal, evidence=evidence, observed_violation_evidence={"C-1": "ev-src"})
    assert "SPAN_COVERAGE_CANNOT_ESTABLISH_ABSENCE:C-1" in relabeled.issues

    # A recorded bounded query lets a genuinely observed violation through the
    # scope gate. The scope and the substantive finding still belong to Root.
    coverage["payload"]["queries"] = [{"truncated": False}]
    verified = _verify(proposal, evidence=evidence, observed_violation_evidence={"C-1": "ev-src"})
    assert verified.verified, verified.issues


def test_decision_tool_accepts_evidence_id_spelling_from_runtime_trace():
    client = _fake_client()
    args = _submit_args()
    for refs in (args["references"], args["criteria"][0]["references"]):
        for ref in refs:
            ref["evidence_id"] = ref.pop("id")
    result = json.loads(_submit_tool(client).invoke(args))
    assert result["ok"], result
    assert client.post_decision.call_args.args[0]["decision"]["criteria"][0]["references"] == [
        {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
    ]

def test_first_decision_projects_nested_references_without_inventing_ids():
    # T38-24 sent criterion and applicability citations in its first call.
    client = _fake_client()
    args = _submit_args()
    del args["references"]
    result = json.loads(_submit_tool(client).invoke(args))
    assert result["ok"], result
    decision = client.post_decision.call_args.args[0]["decision"]
    assert decision["references"] == decision["criteria"][0]["references"]
    assert decision["criteria"][0]["outcome"] == "NOT_DETERMINED"


def test_reference_projection_preserves_explicit_rule_level_citations():
    client = _fake_client()
    args = _submit_args(references=[{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}])
    result = json.loads(_submit_tool(client).invoke(args))
    assert result["ok"], result
    assert client.post_decision.call_args.args[0]["decision"]["references"] == [
        {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-src"},
    ]


@pytest.mark.parametrize("criterion_refs,expect_rejection", [
    ([], True),
    (["oci-other"], True),
    (["oci-next"], False),
])
def test_oci_observation_requires_its_exact_criterion_reference(criterion_refs, expect_rejection):
    digest = "sha256:" + "a" * 64
    finding = _criterion("C-1", "NOT_DETERMINED", refs=["ev-cov", *criterion_refs], gap=_gap())
    finding["rationale"] = f"OCI evidence from {digest} shows the target has no direct notice."
    decision = _decision("INSUFFICIENT_EVIDENCE", [finding, _undetermined("C-2")])
    # A rule-level reference or a different digest cannot support the first criterion.
    decision["references"].append(_ref("oci-next"))
    evidence = {"ev-cov": _coverage(), "ev-src": _source()}
    for evidence_id, image_digest in (("oci-next", digest), ("oci-other", "sha256:" + "b" * 64)):
        evidence[evidence_id] = {
            "type": "OCI_ARTIFACT", "state": "ACCEPTED", "repositoryCommit": PIN,
            "payload": {"imageDigest": image_digest},
        }
    result = _verify(decision, evidence=evidence)
    assert ("OCI_EVIDENCE_REFERENCE_REQUIRED:C-1" in result.issues) == expect_rejection
    assert "OCI_EVIDENCE_REFERENCE_REQUIRED:C-2" not in result.issues
    assert result.verified is not expect_rejection


@pytest.mark.parametrize("paths,blocked", [
    (["pnpm-lock.yaml", "web/package.json"], True),
    (["pnpm-lock.yaml", "licenses/distribution-permissions.txt"], False),
])
def test_license_declarations_alone_cannot_support_met(paths, blocked):
    criterion = "third-party-license-tracking"
    finding = _criterion(criterion, "MET", refs=["ev-cov", "oci", *paths])
    proposal = _decision("COMPLIANT", [finding])
    evidence = {"ev-cov": _coverage(), "oci": {
        "type": "OCI_ARTIFACT", "state": "ACCEPTED", "repositoryCommit": PIN,
        "payload": {"imageDigest": "sha256:" + "a" * 64},
    }}
    for path in paths:
        evidence[path] = _source() | {"payload": {"path": path, "excerpt": "Pinned source"}}
    result = _verify(proposal, evidence=evidence)
    assert (f"LICENSE_DECLARATIONS_ONLY:{criterion}" in result.issues) == blocked


def test_span_receipt_cannot_establish_not_found_abstention():
    # A span-only SEARCH_COVERAGE (queries=[]) verifies only cited spans, never that a search found nothing.
    coverage = _coverage()
    coverage["payload"].update({
        "scopes": [{"kind": "SOURCE_FILE", "path": "src/app.py"}],
        "queries": [],
        "directSourceFallbacks": [{"path": "src/app.py", "reason": "Verified source span: ev-src"}],
    })
    evidence = {"ev-cov": coverage, "ev-src": _source()}
    not_found_abstention = _decision(
        "INSUFFICIENT_EVIDENCE",
        [_undetermined("C-1", kind="NOT_FOUND", missingInformation="No third-party license list found in cited span.")],
    )
    rejected = _verify(not_found_abstention, evidence=evidence)
    assert not rejected.verified
    assert "SPAN_COVERAGE_CANNOT_ESTABLISH_NOT_FOUND:C-1" in rejected.issues

    # Once a bounded untruncated query is recorded, NOT_FOUND is eligible for deferral.
    coverage["payload"]["queries"] = [{"tool": "grep", "pattern": "license", "scope": ".", "resultCount": 0, "truncated": False}]
    assert _verify(not_found_abstention, evidence=evidence).verified


def test_non_compliant_with_positive_source_rejects_truncated_batch_to_match_api():
    # The API validator (SEARCH_COVERAGE_INCOMPLETE) rejects any SEARCH_COVERAGE with truncated queries,
    # so semantic_verifier must catch it locally before a 422 round-trip.
    coverage = _coverage()
    coverage["payload"]["queries"] = [
        {"tool": "search_code_text", "pattern": "override", "scope": ".", "resultCount": 50, "truncated": True},
        {"tool": "search_code_text", "pattern": "audio_binary_response", "scope": "api/controllers", "resultCount": 1, "truncated": False},
    ]
    proposal = _decision(
        "NON_COMPLIANT",
        [_criterion("C-1", "NOT_MET", refs=["ev-src", "ev-cov"])],
    )
    result = _verify(proposal, evidence={"ev-cov": coverage, "ev-src": _source()})
    assert not result.verified
    assert "COUNTEREVIDENCE_NOT_CHECKED" in result.issues


def test_assumed_applicability_with_zero_positive_evidence_cannot_punt_to_not_found() -> None:
    """Rejects APPLICABLE + INSUFFICIENT_EVIDENCE(NOT_FOUND) when applicability itself was only assumed."""
    coverage = _coverage()
    coverage["payload"]["queries"] = [
        {"tool": "search_code_text", "pattern": "credit_score", "scope": "api", "resultCount": 0, "truncated": False},
    ]
    proposal = _decision(
        "INSUFFICIENT_EVIDENCE",
        [_undetermined("no-credit-scoring-without-consent", kind="NOT_FOUND", missingInformation="Whether credit scoring exists.")],
    )
    proposal["assessmentRuleId"] = "src-1:check-no-credit-scoring-without-consent"
    proposal["applicabilityBasis"] = [
        {
            "legalRequirementId": "req-1",
            "kind": "OPERATIVE_SCOPE",
            "index": 0,
            "finding": "ESTABLISHED",
            "rationale": "Assumption: Project operates in credit scoring domain.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"}],
        }
    ]
    result = _verify(proposal, evidence={"ev-cov": coverage})
    assert not result.verified
    assert "ASSUMED_APPLICABILITY_WITH_NOT_FOUND" in result.issues


def test_unrelated_search_coverage_cannot_support_not_found_for_another_rule() -> None:
    """Rejects reusing biometric SEARCH_COVERAGE to punt check-cloud-encryption to NOT_FOUND."""
    biometric_cov = _coverage()
    biometric_cov["payload"]["queries"] = [
        {"tool": "search_code_text", "pattern": "biometric", "scope": "api", "resultCount": 0, "truncated": False},
    ]
    proposal = _decision(
        "INSUFFICIENT_EVIDENCE",
        [_undetermined("encryption-at-rest", kind="NOT_FOUND", missingInformation="Cloud encryption config.")],
    )
    proposal["assessmentRuleId"] = "src-1:check-cloud-encryption"
    rejected = _verify(proposal, evidence={"ev-cov": biometric_cov})
    assert not rejected.verified
    assert "UNRELATED_SEARCH_COVERAGE_FOR_NOT_FOUND:encryption-at-rest" in rejected.issues

    # Synonym search (e.g. kms) recorded in attempts is accepted.
    kms_cov = _coverage()
    kms_cov["payload"]["queries"] = [
        {"tool": "search_code_text", "pattern": "kms", "scope": "api", "resultCount": 0, "truncated": False},
    ]
    accepted_proposal = _decision(
        "INSUFFICIENT_EVIDENCE",
        [
            {
                "criterionId": "encryption-at-rest",
                "outcome": "NOT_DETERMINED",
                "rationale": "Searched kms.",
                "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"}],
                "gap": {
                    "kind": "NOT_FOUND",
                    "missingInformation": "Cloud encryption config.",
                    "attempts": ["Searched kms in api."],
                },
            }
        ],
    )
    accepted_proposal["assessmentRuleId"] = "src-1:check-cloud-encryption"
    accepted = _verify(accepted_proposal, evidence={"ev-cov": kms_cov})
    assert accepted.verified


def test_mixed_valid_and_truncated_search_coverage_is_rejected_locally() -> None:
    """Rejects decisions citing both a complete coverage and an incomplete/truncated coverage."""
    complete_cov = _coverage()
    truncated_cov = _coverage(truncated=True)
    proposal = _decision(
        "NON_COMPLIANT",
        [_criterion("C-1", "NOT_MET", refs=["ev-src", "ev-cov-ok", "ev-cov-bad"])],
    )
    result = _verify(
        proposal,
        evidence={"ev-cov-ok": complete_cov, "ev-cov-bad": truncated_cov, "ev-src": _source()},
    )
    assert not result.verified
    assert "COUNTEREVIDENCE_NOT_CHECKED" in result.issues


def test_incomplete_record_search_coverage_retains_clean_searches_for_retry(tmp_path) -> None:
    """An incomplete record_search_coverage(known_gaps=[...]) must not wipe clean queries for the retry."""
    from assessment_root.tools import build_root_tools
    from test_assessment_root_agent import FakeClient, _run

    client = FakeClient()
    run = _run(tmp_path, client)
    run.trace.record({
        "tool": "search_code_text",
        "args": {"path": "/", "pattern": "license"},
        "resultCount": 3,
        "truncated": False,
    })
    tools = {t.name: t for t in build_root_tools(run)}

    first = json.loads(tools["record_search_coverage"].invoke({"known_gaps": ["optional note"]}))
    assert first["coverageComplete"] is False

    retry = json.loads(tools["record_search_coverage"].invoke({"known_gaps": []}))
    assert retry["coverageComplete"] is True
    posted_coverage = client.calls[-1][1]
    assert any((q.get("pattern") or q.get("query")) == "license" for q in (posted_coverage.get("queries") or []))
