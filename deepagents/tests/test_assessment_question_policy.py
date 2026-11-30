"""Offline admission and prompt regressions for focused customer clarification."""
import json

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command

from assessment_root.agent import ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI, create_assessment_root_agent
from runtime_instruction_bundle import production_runtime_bundle
from test_assessment_root_agent import FakeClient, RootScriptedModel, THREAD, _call, _run, complete_root_messages


@pytest.mark.parametrize("shape", ["parallel", "batch", "mixed", "unresolvable"])
def test_multiple_questions_are_rejected_before_any_tool_effect_and_one_shared_question_resumes(tmp_path, shape):
    class HumanClient(FakeClient):
        def post_human_request(self, body):
            result = super().post_human_request(body)
            if self.case_revision == 0:
                self.open_requests = [result["requestId"]]
            return result

    question = {
        "assessment_rule_id": "ER-1", "criterion_ids": ["C-1"],
        "question": "How long are production login logs retained?",
        "unresolved_fact": "Production login-log retention period",
        "decision_impact": ["Establishes the retention period for the selected criteria"],
        "resolution_attempts": ["Reviewed the configuration and accepted operational facts"],
        "dependencies": [{"assessment_rule_id": "ER-2", "criterion_ids": ["C-2"]}],
    }
    second = {**question, "question": "Who is the privacy contact?", "unresolved_fact": "Privacy contact"}
    calls = [
        {"name": "open_human_request", "args": question, "id": "ask-1"},
        {"name": "open_human_request", "args": second, "id": "ask-2"},
    ]
    if shape == "batch":
        calls = [{"name": "open_human_requests_batch", "args": {"requests": [question, second]}, "id": "batch"}]
    elif shape == "mixed":
        calls[1] = {"name": "open_human_requests_batch", "args": {"requests": [second]}, "id": "batch"}
    elif shape == "unresolvable":
        calls[1] = {"name": "report_human_fact_unresolvable", "args": {**second,
            "unavailability_rationale": "A supplied record claims the contact cannot be obtained", "evidence_ids": ["ev-1"]}, "id": "unresolvable"}
    # A mixed turn must not partly execute its unrelated side effect either.
    calls.append({"name": "request_finalization", "args": {}, "id": "premature-finalization"})
    model = RootScriptedModel(responses=[
        AIMessage(content="", tool_calls=calls),
        _call("open_human_request", question, "focused-question"),
        *complete_root_messages(),
    ])
    client = HumanClient()
    run = _run(tmp_path, client)
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    config = {"configurable": {"thread_id": THREAD}}
    paused = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
    assert len(paused["__interrupt__"]) == 1
    assert len(paused["__interrupt__"][0].value["requestIds"]) == 1
    assert not any(kind in {"human_batch", "finalization"} for kind, _ in client.calls)
    persisted = [body for kind, body in client.calls if kind == "human"]
    assert len(persisted) == 1
    assert persisted[0]["question"] == question["question"]
    assert persisted[0]["dependencies"] == [{"assessmentRuleId": "ER-2", "criterionIds": ["C-2"]}]
    rejected = [message for message in paused["messages"] if isinstance(message, ToolMessage) and message.tool_call_id in {call["id"] for call in calls}]
    assert len(rejected) == len(calls)
    assert all(json.loads(message.content)["reason"] == "ONE_CUSTOMER_QUESTION_PER_TURN" for message in rejected)
    client.open_requests = []
    client.case_revision = 1
    agent.invoke(Command(resume={paused["__interrupt__"][0].id: {"resolved": True}}), config)
    persisted = [body for kind, body in client.calls if kind == "human"]
    assert len(persisted) == 2 and persisted[0]["idempotencyKey"] == persisted[1]["idempotencyKey"]
    assert not agent.get_state(config).next


def test_runtime_and_localized_sources_require_one_relevant_question_without_forcing_verdicts():
    runtime = production_runtime_bundle().instruction("assessment-root.system")
    for prompt in [runtime, ROOT_INSTRUCTIONS]:
        assert "one focused customer question at a time" in prompt
        assert "same operational fact, actor, workflow and time" in prompt
        assert "one request with `dependencies`" in prompt
        assert 'An "I don\'t know" answer stays OPEN' in prompt
        assert "Do not impose a total question cap that forces a verdict" in prompt
        assert "Multiple independent material facts may be requested together" not in prompt
    assert "một câu hỏi có trọng tâm" in ROOT_INSTRUCTIONS_VI
    assert "không gọi song song" in ROOT_INSTRUCTIONS_VI
    assert "Không đặt tổng số câu hỏi tối đa" in ROOT_INSTRUCTIONS_VI


def test_grounded_condition_logic_is_consistent_across_runtime_and_reference_guidance():
    # This is a provider-free wiring regression, not proof of semantic accuracy.
    bundle = production_runtime_bundle(fresh=True)
    for prompt in (bundle.instruction("assessment-root.system"), ROOT_INSTRUCTIONS):
        assert "all alternatives must be affirmatively refuted to defeat ANY" in prompt
        assert "NOT UNKNOWN remains unknown" in prompt
        assert "Skip irrelevant branches once another branch" in prompt
        assert "recompute every affected" in prompt
        assert "it needs a `REFUTED` condition or an" not in prompt
    assert "NOT UNKNOWN vẫn chưa xác định" in ROOT_INSTRUCTIONS_VI
    assert "bác bỏ mọi nhánh ANY" in ROOT_INSTRUCTIONS_VI
    schema = json.loads(bundle.instruction("tools.schema-guidance"))
    assert "all alternatives must be affirmatively refuted to defeat ANY" in schema[
        "SubmitDecisionArgs.applicability_basis"
    ]
    assert "requires every materialConditionIndices entry ESTABLISHED for APPLICABLE" in schema[
        "SubmitDecisionArgs.applicability_basis"
    ]
    submit_guidance = bundle.instruction("assessment-tool.submit_rule_decision.guidance")
    assert "a refuted alternative does not refute ANY" in submit_guidance
    assert "NOT_APPLICABLE is supported" in submit_guidance
    assert "empty criteria ([])" in submit_guidance
    assert "skip irrelevant branches" in bundle.instruction(
        "assessment-tool.open_human_request.guidance"
    )


def _basis(kind: str, index: int, finding: str, refs: list[dict] | None = None) -> dict:
    return {
        "legal_requirement_id": "LR-1",
        "kind": kind,
        "index": index,
        "finding": finding,
        "rationale": f"{kind}[{index}] is {finding} based on cited records.",
        "references": refs if refs is not None else ([{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}] if finding != "NOT_ESTABLISHED" else []),
    }


@pytest.mark.parametrize(
    "scenario",
    [
        "all_decisive_false_with_unknown",
        "any_true_with_irrelevant_unknown",
        "any_false_with_unknown_asks_and_resumes",
        "covered_exception_not_applicable",
        "unresolved_exception_asks_and_resumes",
        "negation_unknown_asks_and_resumes",
        "conflicting_facts_asks_and_reevaluates_on_resume",
    ],
)
def test_scripted_condition_logic_tool_payloads_and_native_resume_plumbing(tmp_path, scenario):
    """Provider-free scripted plumbing check (not a semantic accuracy evaluation)."""

    class ContextReloadClient(FakeClient):
        def __init__(self) -> None:
            super().__init__()
            self.accepted_facts: list[dict] = []
            self.rule_set_override = {
                "ruleSetVersionId": "22222222-2222-4222-8222-222222222222",
                "legalRequirements": [
                    {
                        "legalRequirementId": "LR-1",
                        "title": "t",
                        "proposition": "p",
                        "applicabilityConditions": ["Cond 0", "Cond 1"],
                        "exceptions": ["Exc 0"],
                    }
                ],
                "assessmentRules": [
                    {
                        "assessmentRuleId": "ER-1",
                        "assessmentRuleVersion": "v1",
                        "concept": "retention",
                        "legalRequirementIds": ["LR-1"],
                        "criteria": [{"criterionId": "C-1", "statement": "s"}],
                    }
                ],
                "contextRelations": [],
            }

        def context(self) -> dict:
            ctx = super().context()
            ctx["facts"] = list(self.accepted_facts)
            return ctx

        def post_human_request(self, body):
            result = super().post_human_request(body)
            if self.case_revision == 0:
                self.open_requests = [result["requestId"]]
            return result

    client = ContextReloadClient()
    run = _run(tmp_path, client)
    config = {"configurable": {"thread_id": THREAD}}

    if scenario == "all_decisive_false_with_unknown":
        decision_args = {
            "assessment_rule_id": "ER-1",
            "applicability": "NOT_APPLICABLE",
            "rationale": "ALL condition 0 is affirmatively refuted; condition 1 remains unknown and irrelevant.",
            "legal_context_ids": ["LR-1"],
            "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
            "applicability_basis": [
                _basis("APPLICABILITY_CONDITION", 0, "REFUTED"),
                _basis("APPLICABILITY_CONDITION", 1, "NOT_ESTABLISHED", []),
            ],
            "criteria": [],
        }
        model = RootScriptedModel(
            responses=[_call("submit_rule_decision", decision_args, "dec-1"), *complete_root_messages()]
        )
        agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
        result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
        assert "__interrupt__" not in result
        decisions = [body for kind, body in client.calls if kind == "decision"]
        assert len(decisions) == 1
        assert decisions[0]["decision"]["applicability"] == "NOT_APPLICABLE"
        assert decisions[0]["decision"]["criteria"] == []
        return

    if scenario == "any_true_with_irrelevant_unknown":
        decision_args = {
            "assessment_rule_id": "ER-1",
            "applicability": "APPLICABLE",
            "rationale": "ANY condition 0 is established; condition 1 is unknown and skipped.",
            "legal_context_ids": ["LR-1"],
            "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
            "applicability_basis": [
                _basis("APPLICABILITY_CONDITION", 0, "ESTABLISHED"),
                _basis("APPLICABILITY_CONDITION", 1, "NOT_ESTABLISHED", []),
            ],
            "criteria": [
                {
                    "criterion_id": "C-1",
                    "outcome": "MET",
                    "rationale": "Criterion C-1 is supported by ev-1.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
                }
            ],
            "compliance": "COMPLIANT",
        }
        model = RootScriptedModel(
            responses=[_call("submit_rule_decision", decision_args, "dec-1"), *complete_root_messages()]
        )
        agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
        result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
        assert "__interrupt__" not in result
        decisions = [body for kind, body in client.calls if kind == "decision"]
        assert len(decisions) == 1
        assert decisions[0]["decision"]["applicability"] == "APPLICABLE"
        assert len(decisions[0]["decision"]["criteria"]) == 1
        return

    if scenario == "covered_exception_not_applicable":
        decision_args = {
            "assessment_rule_id": "ER-1",
            "applicability": "NOT_APPLICABLE",
            "rationale": "Covering exception 0 is established.",
            "legal_context_ids": ["LR-1"],
            "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
            "applicability_basis": [_basis("EXCEPTION", 0, "ESTABLISHED")],
            "criteria": [],
        }
        model = RootScriptedModel(
            responses=[_call("submit_rule_decision", decision_args, "dec-1"), *complete_root_messages()]
        )
        agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
        result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
        assert "__interrupt__" not in result
        decisions = [body for kind, body in client.calls if kind == "decision"]
        assert len(decisions) == 1
        assert decisions[0]["decision"]["applicability"] == "NOT_APPLICABLE"
        assert decisions[0]["decision"]["criteria"] == []
        return

    # Scenarios requiring native HITL interrupt -> reload context -> re-evaluate -> submit_rule_decision
    question = {
        "assessment_rule_id": "ER-1",
        "condition_ref": {"legal_requirement_id": "LR-1", "kind": "APPLICABILITY_CONDITION", "index": 1},
        "question": f"Please clarify the external fact for {scenario}.",
        "unresolved_fact": f"External fact for {scenario}",
        "decision_impact": ["Resolves the decisive condition before concluding applicability"],
        "resolution_attempts": ["Checked pinned repository sources and accepted facts"],
    }
    if scenario == "unresolved_exception_asks_and_resumes":
        question["condition_ref"] = {"legal_requirement_id": "LR-1", "kind": "EXCEPTION", "index": 0}
        post_resume_basis = [_basis("EXCEPTION", 0, "ESTABLISHED", [{"type": "CONFIRMED_FACT", "id": "fact-1"}])]
        post_resume_applicability = "NOT_APPLICABLE"
        post_resume_criteria = []
    elif scenario == "any_false_with_unknown_asks_and_resumes":
        post_resume_basis = [
            _basis("APPLICABILITY_CONDITION", 0, "REFUTED"),
            _basis("APPLICABILITY_CONDITION", 1, "REFUTED", [{"type": "CONFIRMED_FACT", "id": "fact-1"}]),
        ]
        post_resume_applicability = "NOT_APPLICABLE"
        post_resume_criteria = []
    else:
        # negation_unknown_asks_and_resumes or conflicting_facts_asks_and_reevaluates_on_resume
        post_resume_basis = [_basis("APPLICABILITY_CONDITION", 1, "ESTABLISHED", [{"type": "CONFIRMED_FACT", "id": "fact-1"}])]
        post_resume_applicability = "APPLICABLE"
        post_resume_criteria = [
            {
                "criterion_id": "C-1",
                "outcome": "MET",
                "rationale": "Criterion C-1 is supported after HITL fact.",
                "references": [{"type": "CONFIRMED_FACT", "id": "fact-1"}],
            }
        ]

    resumed_decision = {
        "assessment_rule_id": "ER-1",
        "applicability": post_resume_applicability,
        "rationale": f"Re-evaluated after native HITL resume for {scenario}.",
        "legal_context_ids": ["LR-1"],
        "references": [{"type": "CONFIRMED_FACT", "id": "fact-1"}],
        "applicability_basis": post_resume_basis,
        "criteria": post_resume_criteria,
        **({"compliance": "COMPLIANT"} if post_resume_applicability == "APPLICABLE" else {}),
    }
    model = RootScriptedModel(
        responses=[
            _call("get_assessment_rule", {"assessment_rule_id": "ER-1"}, "get-rule"),
            _call("open_human_request", question, "ask-1"),
            _call("get_assessment_context", {}, "reload-ctx"),
            _call("submit_rule_decision", resumed_decision, "dec-after-resume"),
            *complete_root_messages(),
        ]
    )
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    paused = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
    assert len(paused["__interrupt__"]) == 1
    assert [body for kind, body in client.calls if kind == "decision"] == []

    # Simulate server accepting the human fact and bumping case_revision before native resume
    client.open_requests = []
    client.case_revision = 1
    client.accepted_facts = [
        {
            "factId": "fact-1",
            "caseRevision": 1,
            "kind": "OPERATIONAL_PRACTICE",
            "state": "ACCEPTED",
            "authority": "HUMAN_PROVIDED",
            "statement": f"Human-provided answer for {scenario}.",
            "evidenceIds": [],
        }
    ]
    resumed = agent.invoke(Command(resume={paused["__interrupt__"][0].id: {"resolved": True}}), config)
    assert "__interrupt__" not in resumed
    assert not agent.get_state(config).next
    decisions = [body for kind, body in client.calls if kind == "decision"]
    assert len(decisions) == 1
    assert decisions[0]["decision"]["applicability"] == post_resume_applicability
    assert decisions[0]["decision"]["caseRevision"] == 1
    assert len(decisions[0]["decision"]["criteria"]) == len(post_resume_criteria)
    if post_resume_criteria:
        assert decisions[0]["decision"]["criteria"][0]["criterionId"] == "C-1"
        assert decisions[0]["decision"]["criteria"][0]["outcome"] == "MET"
    assert any(kind == "context" for kind, _ in client.calls)
