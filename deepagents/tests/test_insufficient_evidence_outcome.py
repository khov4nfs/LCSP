"""LCSP-442: the Root's honest "insufficient evidence" terminal outcome (Python side).

An auditor that has investigated a criterion to the end of its bounded search may mark it ``NOT_DETERMINED``
with a named gap instead of looping or forcing a verdict; the rule then ends ``INSUFFICIENT_EVIDENCE``. These
tests pin the tool contract the model sees, the pinned references, the
correction feedback for an API rejection and the prompts that teach the outcome. The server gate, the
report and the UI have their own suites; this file never needs a provider, a database or the network.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from assessment_root.agent import ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI
from assessment_root.client import AssessmentApiError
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
    # Match the pinned source used by the metered submission test.
    excerpt = "def approve(output, reviewer):\n    # Staff are trained before approving outputs.\n    require_training(reviewer)"
    return {
        "type": "REPOSITORY_SOURCE",
        "state": "ACCEPTED",
        "repositoryCommit": PIN,
        "payload": {"path": "src/app.py", "startLine": 1, "endLine": 3, "excerpt": excerpt},
    }


def _ref(evidence_id: str) -> dict[str, str]:
    return {"type": "ASSESSMENT_EVIDENCE", "evidenceId": evidence_id}


# --- the tool contract the model sees -------------------------------------------------------------------------


def _criterion_args(**override: Any) -> dict[str, Any]:
    return {
        "criterion_id": "C-1",
        "outcome": "NOT_DETERMINED",
        "rationale": "Nothing the repository holds shows it.",
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"}],
        "gap": {"kind": "NOT_FOUND", "source": "PINNED_LAW", "missing_information": "Statutory retention threshold.", "attempts": ["Searched for retention settings."]},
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
        "source": "PINNED_LAW",
        "missingInformation": "Statutory retention threshold.",
        "attempts": ["Searched for retention settings."],
    }
    assert criterion["references"] == [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"}]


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
    # Supply real excerpt bytes and a matching digest so the strict path exercises provenance as well as risk.
    source = client.context.return_value["evidence"][1]
    content = source["payload"]["excerpt"].encode()
    source["contentSha256"] = "sha256:" + hashlib.sha256(content).hexdigest()
    run.backend = MagicMock()
    run.backend.download_files.return_value = [MagicMock(content=content)]
    tool = {t.name: t for t in build_root_tools(run, require_authoritative_context=True)}["submit_rule_decision"]

    rejected = json.loads(tool.invoke(args))
    assert rejected["code"] == "RISK_BASIS_REQUIRED"
    client.post_decision.assert_not_called()

    recs = ["Enforce authentication before serving the protected endpoint."]
    dimension = {"level": "MEDIUM", "rationale": "Observed.", "fact_ids": [], "evidence_ids": ["ev-other"]}
    uncited = json.loads(tool.invoke({**args, "risk_basis": {"impact": dimension, "exposure": dimension}, "recommendations": recs}))
    assert uncited["code"] == "RISK_BASIS_UNCITED_REFERENCE"
    assert uncited["ids"] == ["ev-other"]

    dimension = {**dimension, "evidence_ids": ["ev-src"]}
    unproven = {**dimension, "level": "HIGH"}
    refused = json.loads(tool.invoke({**args, "risk_basis": {"impact": dimension, "exposure": unproven}, "recommendations": recs}))
    assert refused["code"] == "RISK_HIGH_EXPOSURE_NEEDS_DEPLOYMENT_FACT", refused

    client.context.return_value["facts"] = [{"factId": "f-code", "kind": "FACT", "state": "ACCEPTED",
                                             "authority": "EVIDENCE_CITED", "statement": "Auth is off by default."}]
    from_code = {**args, "criteria": [{**criterion, "references": [*criterion["references"], {"type": "CONFIRMED_FACT", "id": "f-code"}]}]}
    refused = json.loads(tool.invoke({**from_code, "risk_basis": {"impact": dimension, "exposure": {**unproven, "fact_ids": ["f-code"]}}, "recommendations": recs}))
    assert refused["code"] == "RISK_HIGH_EXPOSURE_NEEDS_DEPLOYMENT_FACT", refused
    client.context.return_value["facts"] = []

    risk = {"impact": dimension, "exposure": dimension}
    # Authoritative NON_COMPLIANT submissions require both risk_basis and concrete remediation recommendations.
    accepted = json.loads(tool.invoke({
        **args,
        "risk_basis": risk,
        "recommendations": ["Enforce authentication before serving the protected endpoint."],
    }))
    assert accepted["ok"] is True, accepted
    stored = client.post_decision.call_args.args[0]["decision"]["riskBasis"]
    assert stored["impact"]["level"] == "MEDIUM"
    assert stored["exposure"]["evidenceIds"] == ["ev-src"]

    client.context.return_value["evidence"].append({"evidenceId": "ev-cov", "type": "SEARCH_COVERAGE", "state": "ACCEPTED"})
    searched_only = {**dimension, "evidence_ids": ["ev-cov"]}
    covered = {**args, "criteria": [{**criterion, "references": [*criterion["references"], {"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"}]}]}
    refused = json.loads(tool.invoke({
        **covered,
        "risk_basis": {"impact": searched_only, "exposure": searched_only},
        "recommendations": ["Enforce authentication before serving the protected endpoint."],
    }))
    assert refused["code"] == "RISK_BASIS_NEEDS_OBSERVED_EVIDENCE", refused


def test_exposure_is_not_rated_high_from_code_capability_alone() -> None:
    from assessment_root.tools import SubmitDecisionArgs

    description = SubmitDecisionArgs.model_fields["risk_basis"].description
    assert "HIGH only when a HUMAN_PROVIDED fact cited in fact_ids shows" in description
    assert "Code capability does not prove deployment" in description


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


def test_selected_submission_does_not_require_lexical_match_to_a_search_pattern():
    # One complete receipt can use code identifiers while the auditor describes the same gap in Vietnamese.
    client = _fake_client(criterion_count=1)
    client.context.return_value["auditRequest"] = {
        "requestId": "audit", "scopeMode": "SELECTED_RULES", "status": "RUNNING", "selectedRuleIds": ["ER-1"],
    }
    client.rule_set.return_value["assessmentRules"][0]["criteria"][0]["criterionId"] = "activity-traceability"
    client.context.return_value["evidence"][0]["payload"]["queries"][0]["pattern"] = "EventJournal"
    row = _criterion_args(criterion_id="activity-traceability", gap={"kind": "NOT_FOUND", "source": "REPOSITORY",
        "missing_information": "Nhật ký hoạt động.", "attempts": ["Đã tìm nơi ghi sự kiện."]})
    result = json.loads(_submit_tool(client).invoke(_submit_args(criteria=[row])))
    assert result["ok"], result
    client.post_decision.assert_called_once()
    assert client.post_decision.call_args.args[0]["decision"]["criteria"][0]["references"] == [_ref("ev-cov")]


# Why: Selected-rule runs never call submit_final_report, so NON_COMPLIANT rule decisions must capture recommendations at submit_rule_decision time.
# How: Verify metered submit_rule_decision rejects missing recommendations for NON_COMPLIANT, forwards valid recommendations, and rejects recommendations on NOT_APPLICABLE.
def test_a_non_compliant_decision_carries_remediation_recommendations() -> None:
    client = _fake_client(criterion_count=1)
    client.context.return_value["auditRequest"] = {
        "requestId": "audit", "scopeMode": "SELECTED_RULES", "status": "RUNNING", "selectedRuleIds": ["ER-1"],
    }
    criterion = _criterion_args(criterion_id="C-1", outcome="NOT_MET")
    criterion.pop("gap")
    criterion["references"] = [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}]
    dimension = {"level": "MEDIUM", "rationale": "Observed.", "fact_ids": [], "evidence_ids": ["ev-src"]}
    args = {
        **_submit_args(criteria=[criterion], compliance="NON_COMPLIANT", legal_context_ids=[]),
        "risk_basis": {"impact": dimension, "exposure": dimension},
    }
    run = RootRun(client=client, assessment_id="a1", thread_id="t1", execution_id="e1", backend=None)
    source = client.context.return_value["evidence"][1]
    content = source["payload"]["excerpt"].encode()
    source["contentSha256"] = "sha256:" + hashlib.sha256(content).hexdigest()
    run.backend = MagicMock()
    run.backend.download_files.return_value = [MagicMock(content=content)]
    tool = {t.name: t for t in build_root_tools(run, require_authoritative_context=True)}["submit_rule_decision"]

    missing_recs = json.loads(tool.invoke(args))
    assert missing_recs["code"] == "RECOMMENDATIONS_REQUIRED", missing_recs
    client.post_decision.assert_not_called()

    accepted = json.loads(tool.invoke({**args, "recommendations": ["Enforce authentication on /register."]}))
    assert accepted["ok"] is True, accepted
    stored = client.post_decision.call_args.args[0]["decision"]
    assert stored["recommendations"] == ["Enforce authentication on /register."]

    not_app_rejected = json.loads(tool.invoke({
        "assessment_rule_id": "ER-1",
        "applicability": "NOT_APPLICABLE",
        "rationale": "No regulated AI feature exists.",
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}],
        "criteria": [],
        "recommendations": ["Unnecessary remediation"],
    }))
    assert not_app_rejected["code"] == "RECOMMENDATIONS_NOT_APPLICABLE", not_app_rejected


# Search coverage cannot settle the operator's actual policy, even when the model calls it NOT_FOUND.
@pytest.mark.parametrize("kind", ["NOT_OBSERVABLE", "NOT_FOUND"])
def test_retention_gap_routes_to_one_anchored_question_without_posting(kind):
    client = _fake_client()
    row = _criterion_args()
    row["gap"].pop("source")
    row["gap"].update(kind=kind, missing_information="Thời hạn lưu thực tế của nhật ký trên máy chủ")
    result = json.loads(_submit_tool(client).func(**_submit_args(criteria=[row])))
    assert result["code"] == "BUSINESS_FACT_REQUIRED"
    assert result["criterion_ids"] == ["C-1"]
    assert "open_human_request" in result["hint"]
    client.post_decision.assert_not_called()


# Reproduce selected P0 decisions which treated a search boundary as an operational fact.
@pytest.mark.parametrize(("rule", "criterion"), [
    ("backup", "backup-defined"), ("security-monitoring", "monitoring-alerting"),
    ("data-localization", "storage-in-vietnam"), ("user-record-retention", "records-captured"),
    ("system-log-retention", "system-log-effective-retention"),
])
def test_operator_gap_cannot_be_relabelled_repository(rule, criterion):
    from assessment_root.fact_resolution import CATALOG_EVIDENCE_GUIDANCE_PREFIX

    client = _fake_client(criterion_count=1)
    rid = "src:check-" + rule
    pinned = client.rule_set.return_value["assessmentRules"][0]
    pinned.update(assessmentRuleId=rid, investigationGoals=[CATALOG_EVIDENCE_GUIDANCE_PREFIX + "Check operations."])
    pinned["criteria"][0]["criterionId"] = criterion
    client.context.return_value["coverage"][0]["assessmentRuleId"] = rid
    row = _criterion_args(criterion_id=criterion)
    row["gap"].update(source="REPOSITORY", missing_information="Effective production setting.")
    out = json.loads(_submit_tool(client).invoke(_submit_args(assessment_rule_id=rid, criteria=[row])))
    assert out.get("code") == "BUSINESS_FACT_REQUIRED", out
    assert out["criterion_ids"] == [criterion]
    client.post_decision.assert_not_called()


def test_unrelated_receipt_cannot_be_replayed_by_rewording_rationale():
    client = _fake_client(criterion_count=1)
    client.post_decision.side_effect = AssessmentApiError(
        422, "ASSESSMENT_DECISION_VALIDATION_FAILED", {"failures": "ABSTENTION_COVERAGE_UNRELATED:C-1"})
    tool = _submit_tool(client)
    assert json.loads(tool.invoke(_submit_args()))["failures"] == ["ABSTENTION_COVERAGE_UNRELATED:C-1"]
    changed = _criterion_args()
    changed["gap"]["attempts"] = ["Same search described again."]
    out = json.loads(tool.invoke(_submit_args(criteria=[changed], rationale="Reworded but no new support.")))
    assert out["code"] == "ABSTENTION_COVERAGE_UNCHANGED"
    client.post_decision.assert_called_once()
    # A changed search attempt can connect the same receipt to the criterion.
    row = _criterion_args()
    row["gap"]["attempts"] = ["Ran the exact scoped query training in the receipt."]
    tool.invoke(_submit_args(criteria=[row]))
    assert client.post_decision.call_count == 2


def test_ip_role_needs_more_than_an_application_source_witness():
    from assessment_root.fact_resolution import CATALOG_EVIDENCE_GUIDANCE_PREFIX

    client = _fake_client(criterion_count=1)
    rid = "src:check-ip-identification"
    pinned = client.rule_set.return_value["assessmentRules"][0]
    pinned.update(assessmentRuleId=rid, investigationGoals=[CATALOG_EVIDENCE_GUIDANCE_PREFIX + "Check IP allocation."])
    pinned["criteria"][0]["criterionId"] = "ip-captured"
    client.context.return_value["coverage"][0]["assessmentRuleId"] = rid
    row = _criterion_args(criterion_id="ip-captured", outcome="NOT_MET", observed_violation_evidence_id="ev-src")
    row.pop("gap")
    row["references"] = [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-src"}]
    out = json.loads(_submit_tool(client).invoke(_submit_args(
        assessment_rule_id=rid, criteria=[row], compliance="NON_COMPLIANT")))
    assert out.get("code") == "BUSINESS_FACT_REQUIRED", out
    client.post_decision.assert_not_called()
