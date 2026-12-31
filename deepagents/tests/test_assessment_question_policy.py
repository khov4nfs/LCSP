"""Offline admission and prompt regressions for focused customer clarification."""
import json

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command

from assessment_root.agent import ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI, create_assessment_root_agent
from runtime_instruction_bundle import production_runtime_bundle
from test_assessment_root_agent import FakeClient, PINS, RootScriptedModel, THREAD, _call, _run, complete_root_messages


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
        "question": "Which team is expected to use the AI output, and for what work?",
        "unresolved_fact": "Expected users and business purpose of the AI output",
        "decision_impact": ["Establishes the intended users for the selected criteria"],
        "resolution_attempts": ["Reviewed the product entrypoint and accepted facts"],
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


@pytest.mark.parametrize(("tool", "pending", "reason"), [
    ("open_human_requests_batch", False, "HUMAN_REQUEST_BATCH_DISABLED"),
    ("open_human_request", True, "PREVIOUS_CUSTOMER_QUESTION_OPEN"),
])
def test_new_question_requires_single_tool_and_no_pending_answer(tmp_path, tool, pending, reason):
    from assessment_root.agent import AssessmentCompletionMiddleware

    client = FakeClient()
    if pending:
        client.open_requests = ["prior-request"]
    middleware = AssessmentCompletionMiddleware(_run(tmp_path, client))
    question = {"question": "Who owns the operational policy?"}
    args = {"requests": [question]} if tool.endswith("_batch") else question
    response = middleware.after_model({"messages": [_call(tool, args, "ask")]}, None)

    assert response is not None
    assert response["jump_to"] == "model"
    assert json.loads(response["messages"][0].content)["reason"] == reason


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
        assert "it needs a `REFUTED` condition or an" not in prompt
    # Deduplication changes prose, not the short-circuit or resume obligations.
    runtime = bundle.instruction("assessment-root.system")
    assert "skip immaterial branches after evaluating the complete expression" in runtime
    assert "recompute affected predicates and criteria" in runtime
    assert "Skip irrelevant branches once another branch" in ROOT_INSTRUCTIONS
    assert "recompute every affected" in ROOT_INSTRUCTIONS
    assert "NOT UNKNOWN vẫn chưa xác định" in ROOT_INSTRUCTIONS_VI
    assert "chỉ khi mọi nhánh đều bị bác bỏ bằng phản chứng mới bác bỏ phép tuyển" in ROOT_INSTRUCTIONS_VI
    assert "bỏ qua nhánh không trọng yếu sau khi xét toàn bộ biểu thức" in ROOT_INSTRUCTIONS_VI
    assert "đánh giá lại predicate và criterion bị ảnh hưởng" in ROOT_INSTRUCTIONS_VI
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


def test_registered_root_instructions_preserve_unknown_review_and_shared_request_rules():
    # Compare the registered EN and VI assets so a reference-only update cannot leave runtime guidance stale.
    runtime = production_runtime_bundle(fresh=True).instruction("assessment-root.system")
    for prompt in (runtime, ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI):
        for term in (
            "humanRequests",
            "report_existing_human_fact_unresolvable",
            "wait_for_human_requests",
            "source_request_id",
        ):
            assert term in prompt
    assert "creates no accepted fact" in runtime
    assert "không tạo fact đã chấp nhận" in ROOT_INSTRUCTIONS_VI


def _basis(kind: str, index: int, finding: str, refs: list[dict] | None = None) -> dict:
    return {
        "legal_requirement_id": "LR-1",
        "kind": kind,
        "index": index,
        "finding": finding,
        "rationale": f"{kind}[{index}] is {finding} based on cited records.",
        "references": refs if refs is not None else ([{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}] if finding != "NOT_ESTABLISHED" else []),
    }


class _ContextTokenRootScriptedModel(RootScriptedModel):
    """Test helper that substitutes __SNAPSHOT_TOKEN__ from the latest get_assessment_context output."""

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        token = ""
        for message in reversed(messages):
            if isinstance(message, ToolMessage) and message.name == "get_assessment_context":
                try:
                    payload = json.loads(message.content)
                    token = (payload.get("contextCollections") or {}).get("snapshotToken", "")
                except Exception:
                    token = ""
                if token:
                    break
        result = super()._generate(messages, stop=stop, run_manager=run_manager, **kwargs)
        if token:
            for gen in result.generations:
                msg = gen.message
                if isinstance(msg, AIMessage) and msg.tool_calls:
                    for tc in msg.tool_calls:
                        if isinstance(tc.get("args"), dict) and tc["args"].get("snapshot_token") == "__SNAPSHOT_TOKEN__":
                            tc["args"]["snapshot_token"] = token
        return result


def _scenario_rule_set(
    *,
    applicability_logic: str,
    conditions: list[str],
    exceptions: list[str] | None = None,
) -> dict:
    req: dict = {
        "legalRequirementId": "LR-1",
        "title": "Scenario legal requirement",
        "proposition": "Scenario operative legal proposition.",
        "applicabilityLogic": applicability_logic,
        "applicabilityConditions": conditions,
    }
    if exceptions is not None:
        req["exceptions"] = exceptions
    return {
        "ruleSetVersionId": PINS["ruleSetVersionId"],
        "legalRequirements": [req],
        "assessmentRules": [
            {
                "assessmentRuleId": "ER-1",
                "assessmentRuleVersion": "v1",
                "concept": "retention",
                "legalRequirementIds": ["LR-1"],
                "criteria": [{"criterionId": "C-1", "statement": "Criterion C-1 statement"}],
            }
        ],
        "contextRelations": [],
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
    """Provider-free scripted mechanism/plumbing check only (not a semantic accuracy evaluation)."""

    scenario_specs = {
        "all_decisive_false_with_unknown": {
            "logic": "ALL",
            "conditions": ["Operator processes personal data", "Processing occurs in production"],
            "exceptions": [],
        },
        "any_true_with_irrelevant_unknown": {
            "logic": "ANY",
            "conditions": ["System uses automated profiling", "System performs biometric matching"],
            "exceptions": [],
        },
        "any_false_with_unknown_asks_and_resumes": {
            "logic": "ANY",
            "conditions": ["System uses automated profiling", "System performs biometric matching"],
            "exceptions": [],
        },
        "covered_exception_not_applicable": {
            "logic": "ALL",
            "conditions": ["Operator processes personal data"],
            "exceptions": ["Internal-only research prototype without external users"],
        },
        "unresolved_exception_asks_and_resumes": {
            "logic": "ALL",
            "conditions": ["Operator processes personal data"],
            "exceptions": ["Internal-only research prototype without external users"],
        },
        "negation_unknown_asks_and_resumes": {
            "logic": "ALL",
            "conditions": ["System does NOT transfer personal data outside the jurisdiction"],
            "exceptions": [],
        },
        "conflicting_facts_asks_and_reevaluates_on_resume": {
            "logic": "ALL",
            "conditions": ["Operator processes personal data", "Production retention policy is enforced"],
            "exceptions": [],
        },
    }
    spec = scenario_specs[scenario]

    class ContextReloadClient(FakeClient):
        def __init__(self) -> None:
            super().__init__()
            self.accepted_facts: list[dict] = []
            # Seed scenario-specific accepted evidence so every reference in basis/criteria/top-level
            # points to an actual record in the pinned context (not an unseeded placeholder ID).
            evidence_claims = {
                "all_decisive_false_with_unknown": ("ev-1", "src/ingest.py", "No personal data fields processed."),
                "any_true_with_irrelevant_unknown": ("ev-1", "src/profiling.py", "Automated profiling pipeline enabled."),
                "any_false_with_unknown_asks_and_resumes": ("ev-1", "src/profiling.py", "Automated profiling disabled."),
                "covered_exception_not_applicable": ("ev-1", "src/config.py", "Internal research-only flag enabled."),
                "unresolved_exception_asks_and_resumes": ("ev-1", "src/ingest.py", "Personal data ingestion active."),
                "negation_unknown_asks_and_resumes": ("ev-1", "src/logging.py", "Local processing log verified."),
                "conflicting_facts_asks_and_reevaluates_on_resume": ("ev-pos", "src/retention.py", "retention_enabled=true"),
            }
            ev_id, ev_path, ev_claim = evidence_claims[scenario]
            self.accepted_evidence: list[dict] = [
                {
                    "evidenceId": ev_id,
                    "type": "REPOSITORY_SOURCE",
                    "state": "ACCEPTED",
                    "repositoryCommit": super().context()["repositoryCommit"],
                    "payload": {"path": ev_path, "claim": ev_claim},
                },
                {
                    "evidenceId": "ev-cov",
                    "type": "SEARCH_COVERAGE",
                    "state": "ACCEPTED",
                    "repositoryCommit": super().context()["repositoryCommit"],
                    "payload": {"queries": [{"tool": "rg", "query": "bypass", "resultCount": 0, "truncated": False}], "knownGaps": []},
                },
            ]
            if scenario == "conflicting_facts_asks_and_reevaluates_on_resume":
                # Seed a contrasting accepted fact alongside ev-pos to represent genuine conflicting evidence.
                self.accepted_facts = [
                    {
                        "factId": "fact-conflict",
                        "caseRevision": 0,
                        "kind": "OPERATIONAL_PRACTICE",
                        "state": "ACCEPTED",
                        "authority": "HUMAN_PROVIDED",
                        "statement": "Prior ops note claims retention_enabled=false in production.",
                        "evidenceIds": [],
                    }
                ]
            self.rule_set_override = _scenario_rule_set(
                applicability_logic=spec["logic"],
                conditions=spec["conditions"],
                exceptions=spec["exceptions"],
            )

        def context(self) -> dict:
            ctx = super().context()
            ctx["facts"] = list(self.accepted_facts)
            ctx["evidence"] = list(self.accepted_evidence)
            return ctx

        def post_human_request(self, body):
            result = super().post_human_request(body)
            if self.case_revision == 0:
                self.open_requests = [result["requestId"]]
            return result

    client = ContextReloadClient()
    run = _run(tmp_path, client)
    config = {"configurable": {"thread_id": THREAD}}

    if scenario in {"all_decisive_false_with_unknown", "any_true_with_irrelevant_unknown", "covered_exception_not_applicable"}:
        if scenario == "all_decisive_false_with_unknown":
            expected_app = "NOT_APPLICABLE"
            basis_input = [
                _basis("APPLICABILITY_CONDITION", 0, "REFUTED"),
                _basis("APPLICABILITY_CONDITION", 1, "NOT_ESTABLISHED", []),
            ]
            expected_criteria_input: list[dict] = []
        elif scenario == "any_true_with_irrelevant_unknown":
            expected_app = "APPLICABLE"
            basis_input = [
                _basis("APPLICABILITY_CONDITION", 0, "ESTABLISHED"),
                _basis("APPLICABILITY_CONDITION", 1, "NOT_ESTABLISHED", []),
            ]
            expected_criteria_input = [
                {
                    "criterion_id": "C-1",
                    "outcome": "MET",
                    "rationale": "Criterion C-1 is supported by ev-1.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
                }
            ]
        else:
            expected_app = "NOT_APPLICABLE"
            basis_input = [_basis("EXCEPTION", 0, "ESTABLISHED")]
            expected_criteria_input = []

        decision_args = {
            "assessment_rule_id": "ER-1",
            "applicability": expected_app,
            "rationale": f"Scenario {scenario} settled from pinned {spec['logic']} predicate.",
            "legal_context_ids": ["LR-1"],
            "references": [
                {"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"},
                {"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"},
            ],
            "applicability_basis": basis_input,
            "criteria": expected_criteria_input,
            **({"compliance": "COMPLIANT"} if expected_app == "APPLICABLE" else {}),
        }
        model = RootScriptedModel(
            responses=[
                _call("get_assessment_rule", {"assessment_rule_id": "ER-1"}, "get-rule"),
                _call("submit_rule_decision", decision_args, "dec-1"),
                *complete_root_messages(),
            ]
        )
        agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
        result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
        assert "__interrupt__" not in result
        rule_msg = next(m for m in result["messages"] if isinstance(m, ToolMessage) and m.name == "get_assessment_rule")
        rule_payload = json.loads(rule_msg.content)
        assert rule_payload["legalRequirements"][0]["applicabilityLogic"] == spec["logic"]
        # Legacy ANY leaves branch selection to Root. ALL requires every condition.
        expected_indices = range(len(spec["conditions"])) if spec["logic"] == "ALL" else ()
        assert rule_payload["decisionBinding"]["requiredConditionAnchors"] == [
            ["LR-1", "APPLICABILITY_CONDITION", index] for index in expected_indices
        ]
        assert len(rule_payload["applicabilityElements"]) == len(spec["conditions"]) + len(spec["exceptions"])

        decisions = [body for kind, body in client.calls if kind == "decision"]
        assert len(decisions) == 1
        sent = decisions[0]["decision"]
        assert sent["ruleSetVersionId"] == PINS["ruleSetVersionId"]
        assert sent["applicability"] == expected_app
        assert len(sent["criteria"]) == len(expected_criteria_input)
        assert sent["references"] == [
            {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-1"},
            {"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-cov"},
        ]
        assert [(b["legalRequirementId"], b["kind"], b["index"], b["finding"]) for b in sent["applicabilityBasis"]] == [
            ("LR-1", b["kind"], b["index"], b["finding"]) for b in basis_input
        ]
        seeded_evidence_ids = {e["evidenceId"] for e in client.accepted_evidence}
        for b_sent, b_in in zip(sent["applicabilityBasis"], basis_input):
            expected_refs = [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": r["id"]} for r in b_in["references"]]
            assert b_sent["references"] == expected_refs
            assert all(ref["evidenceId"] in seeded_evidence_ids for ref in b_sent["references"])
        for c_sent in sent["criteria"]:
            assert c_sent["references"] == [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "ev-1"}]
            assert all(ref["evidenceId"] in seeded_evidence_ids for ref in c_sent["references"])
        return

    # Native HITL scenarios: ask focused question -> interrupt -> resume -> reload context page/detail -> re-evaluate
    if scenario == "unresolved_exception_asks_and_resumes":
        condition_ref = {"legal_requirement_id": "LR-1", "kind": "EXCEPTION", "index": 0}
        fact_statement = "Confirmed: system is an internal-only research prototype with zero external users."
        post_resume_basis = [_basis("EXCEPTION", 0, "ESTABLISHED", [{"type": "CONFIRMED_FACT", "id": "fact-1"}])]
        post_resume_applicability = "NOT_APPLICABLE"
        post_resume_criteria: list[dict] = []
    elif scenario == "any_false_with_unknown_asks_and_resumes":
        condition_ref = {"legal_requirement_id": "LR-1", "kind": "APPLICABILITY_CONDITION", "index": 1}
        fact_statement = "Confirmed: system does not perform biometric matching."
        post_resume_basis = [
            _basis("APPLICABILITY_CONDITION", 0, "REFUTED"),
            _basis("APPLICABILITY_CONDITION", 1, "REFUTED", [{"type": "CONFIRMED_FACT", "id": "fact-1"}]),
        ]
        post_resume_applicability = "NOT_APPLICABLE"
        post_resume_criteria = []
    elif scenario == "negation_unknown_asks_and_resumes":
        condition_ref = {"legal_requirement_id": "LR-1", "kind": "APPLICABILITY_CONDITION", "index": 0}
        fact_statement = "Confirmed: system does NOT transfer personal data outside the jurisdiction."
        post_resume_basis = [_basis("APPLICABILITY_CONDITION", 0, "ESTABLISHED", [{"type": "CONFIRMED_FACT", "id": "fact-1"}])]
        post_resume_applicability = "APPLICABLE"
        post_resume_criteria = [
            {
                "criterion_id": "C-1",
                "outcome": "MET",
                "rationale": "Criterion C-1 is supported after HITL fact.",
                "references": [{"type": "CONFIRMED_FACT", "id": "fact-1"}],
            }
        ]
    else:
        # conflicting_facts_asks_and_reevaluates_on_resume:
        # Cite both the earlier repository evidence (ev-pos) and the reconciling human fact (fact-1),
        # rather than discarding prior evidence or inventing an unseeded ID.
        condition_ref = {"legal_requirement_id": "LR-1", "kind": "APPLICABILITY_CONDITION", "index": 1}
        fact_statement = "Confirmed: production retention policy is enforced; earlier ops note fact-conflict was staging-only, reconciling with ev-pos."
        post_resume_basis = [
            _basis("APPLICABILITY_CONDITION", 0, "ESTABLISHED", [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-pos"}]),
            _basis(
                "APPLICABILITY_CONDITION",
                1,
                "ESTABLISHED",
                [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-pos"}, {"type": "CONFIRMED_FACT", "id": "fact-1"}],
            ),
        ]
        post_resume_applicability = "APPLICABLE"
        post_resume_criteria = [
            {
                "criterion_id": "C-1",
                "outcome": "MET",
                "rationale": "Criterion C-1 is supported by ev-pos and reconciled by fact-1.",
                "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-pos"}, {"type": "CONFIRMED_FACT", "id": "fact-1"}],
            }
        ]

    top_level_refs = (
        [
            {"type": "ASSESSMENT_EVIDENCE", "id": "ev-pos"},
            {"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"},
            {"type": "CONFIRMED_FACT", "id": "fact-1"},
        ]
        if scenario == "conflicting_facts_asks_and_reevaluates_on_resume"
        else [
            {"type": "ASSESSMENT_EVIDENCE", "id": "ev-cov"},
            {"type": "CONFIRMED_FACT", "id": "fact-1"},
        ]
    )
    question = {
        "assessment_rule_id": "ER-1",
        "condition_ref": condition_ref,
        "question": f"Please clarify the external fact for {scenario}.",
        "unresolved_fact": f"External fact for {scenario}",
        "decision_impact": ["Resolves the decisive condition before concluding applicability"],
        "resolution_attempts": ["Checked pinned repository sources and accepted facts"],
    }
    resumed_decision = {
        "assessment_rule_id": "ER-1",
        "applicability": post_resume_applicability,
        "rationale": (
            "Reconciled ev-pos with fact-conflict via fact-1 after native HITL resume."
            if scenario == "conflicting_facts_asks_and_reevaluates_on_resume"
            else f"Re-evaluated after native HITL resume for {scenario}."
        ),
        "legal_context_ids": ["LR-1"],
        "references": top_level_refs,
        "applicability_basis": post_resume_basis,
        "criteria": post_resume_criteria,
        **({"compliance": "COMPLIANT"} if post_resume_applicability == "APPLICABLE" else {}),
    }
    model = _ContextTokenRootScriptedModel(
        responses=[
            _call("get_assessment_rule", {"assessment_rule_id": "ER-1"}, "get-rule"),
            _call("open_human_request", question, "ask-1"),
            _call("get_assessment_context", {}, "reload-ctx"),
            _call("get_assessment_context_page", {"snapshot_token": "__SNAPSHOT_TOKEN__", "collection": "facts", "offset": 0, "limit": 10}, "page-facts"),
            _call("get_assessment_context_detail", {"snapshot_token": "__SNAPSHOT_TOKEN__", "collection": "facts", "index": 0}, "detail-fact"),
            _call("submit_rule_decision", resumed_decision, "dec-after-resume"),
            *complete_root_messages(),
        ]
    )
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    paused = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
    assert len(paused["__interrupt__"]) == 1
    assert [body for kind, body in client.calls if kind == "decision"] == []
    human_calls_before = [body for kind, body in client.calls if kind == "human"]
    assert len(human_calls_before) == 1
    assert human_calls_before[0]["question"] == question["question"]
    expected_anchor_text = (
        spec["exceptions"][condition_ref["index"]]
        if condition_ref["kind"] == "EXCEPTION"
        else spec["conditions"][condition_ref["index"]]
    )
    impact_payload = human_calls_before[0]["decisionImpact"]
    impact_text = impact_payload if isinstance(impact_payload, str) else " ".join(impact_payload)
    assert expected_anchor_text in impact_text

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
            "statement": fact_statement,
            "evidenceIds": [],
        },
        *client.accepted_facts,
    ]
    resumed = agent.invoke(Command(resume={paused["__interrupt__"][0].id: {"resolved": True}}), config)
    assert "__interrupt__" not in resumed
    assert not agent.get_state(config).next

    # Verify post-resume replay identity and governed context-page/detail observation of the new fact
    human_calls_after = [body for kind, body in client.calls if kind == "human"]
    assert len(human_calls_after) == 2
    assert human_calls_after[0]["idempotencyKey"] == human_calls_after[1]["idempotencyKey"]

    page_msg = next(m for m in resumed["messages"] if isinstance(m, ToolMessage) and m.name == "get_assessment_context_page")
    detail_msg = next(m for m in resumed["messages"] if isinstance(m, ToolMessage) and m.name == "get_assessment_context_detail")
    assert "fact-1" in page_msg.content
    assert fact_statement in detail_msg.content

    decisions = [body for kind, body in client.calls if kind == "decision"]
    assert len(decisions) == 1
    sent = decisions[0]["decision"]
    assert sent["ruleSetVersionId"] == PINS["ruleSetVersionId"]
    assert sent["applicability"] == post_resume_applicability
    assert sent["caseRevision"] == 1
    expected_top_refs = [
        {"type": "ASSESSMENT_EVIDENCE", "evidenceId": r["id"]}
        if r["type"] == "ASSESSMENT_EVIDENCE"
        else {"type": "CONFIRMED_FACT", "factId": r["id"], "caseRevision": 1}
        for r in top_level_refs
    ]
    assert sent["references"] == expected_top_refs
    seeded_evidence_ids = {e["evidenceId"] for e in client.accepted_evidence}
    seeded_fact_ids = {f["factId"] for f in client.accepted_facts}
    assert [(b["legalRequirementId"], b["kind"], b["index"], b["finding"]) for b in sent["applicabilityBasis"]] == [
        ("LR-1", b["kind"], b["index"], b["finding"]) for b in post_resume_basis
    ]
    for b_sent, b_in in zip(sent["applicabilityBasis"], post_resume_basis):
        expected_b_refs = [
            {"type": "ASSESSMENT_EVIDENCE", "evidenceId": r["id"]}
            if r["type"] == "ASSESSMENT_EVIDENCE"
            else {"type": "CONFIRMED_FACT", "factId": r["id"], "caseRevision": 1}
            for r in b_in["references"]
        ]
        assert b_sent["references"] == expected_b_refs
        for ref in b_sent["references"]:
            if ref["type"] == "ASSESSMENT_EVIDENCE":
                assert ref["evidenceId"] in seeded_evidence_ids
            else:
                assert ref["factId"] in seeded_fact_ids
    assert len(sent["criteria"]) == len(post_resume_criteria)
    for c_sent, c_in in zip(sent["criteria"], post_resume_criteria):
        expected_c_refs = [
            {"type": "ASSESSMENT_EVIDENCE", "evidenceId": r["id"]}
            if r["type"] == "ASSESSMENT_EVIDENCE"
            else {"type": "CONFIRMED_FACT", "factId": r["id"], "caseRevision": 1}
            for r in c_in["references"]
        ]
        assert c_sent["references"] == expected_c_refs


def test_unresolved_unknown_answer_stays_open_with_no_forced_decision(tmp_path):
    """Negative control (scripted plumbing): an unresolved/unknown answer leaves the rule undecided."""

    class UnresolvedClient(FakeClient):
        def __init__(self) -> None:
            super().__init__()
            self.staged_unknown_answers: list[dict] = []
            self.staged_checkpoint_id: str | None = None
            self.rule_set_override = _scenario_rule_set(
                applicability_logic="ALL",
                conditions=["System does NOT transfer personal data outside the jurisdiction"],
                exceptions=[],
            )

        def context(self) -> dict:
            ctx = super().context()
            if self.open_requests:
                ctx["humanRequests"] = [
                    {
                        "requestId": self.open_requests[0],
                        "status": "OPEN",
                        "resolvedFactId": None,
                        "checkpointId": self.staged_checkpoint_id,
                        "requestRevision": 0,
                        "answers": list(self.staged_unknown_answers),
                    }
                ]
            return ctx

        def post_human_request(self, body):
            result = super().post_human_request(body)
            self.open_requests = [result["requestId"]]
            return result

    client = UnresolvedClient()
    run = _run(tmp_path, client)
    config = {"configurable": {"thread_id": THREAD}}
    question = {
        "assessment_rule_id": "ER-1",
        "condition_ref": {"legal_requirement_id": "LR-1", "kind": "APPLICABILITY_CONDITION", "index": 0},
        "question": "Does the system transfer personal data outside the jurisdiction?",
        "unresolved_fact": "Cross-border data transfer status",
        "decision_impact": ["Determines whether the negated condition is established"],
        "resolution_attempts": ["Checked pinned repository sources"],
    }
    model = _ContextTokenRootScriptedModel(
        responses=[
            _call("get_assessment_rule", {"assessment_rule_id": "ER-1"}, "get-rule"),
            _call("open_human_request", question, "ask-unknown"),
            _call("get_assessment_context", {}, "reload-ctx"),
            _call("get_assessment_context_page", {"snapshot_token": "__SNAPSHOT_TOKEN__", "collection": "openHumanRequestIds", "offset": 0, "limit": 10}, "page-open"),
            _call("wait_for_human_requests", {}, "wait-existing"),
        ]
    )
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    paused = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
    assert len(paused["__interrupt__"]) == 1
    human_calls_before = [body for kind, body in client.calls if kind == "human"]
    assert len(human_calls_before) == 1

    # Before staging the server answer, the request is OPEN with no answers and no review authorization.
    pre_answer_ctx = client.context()
    assert pre_answer_ctx["humanRequests"][0]["status"] == "OPEN"
    assert pre_answer_ctx["humanRequests"][0]["answers"] == []
    assert pre_answer_ctx["humanRequests"][0]["resolvedFactId"] is None
    assert run.human_answer_review_request_ids == set()
    assert run.human_answer_review_checkpoint_id is None

    # Stage the authoritative UNKNOWN answer and matching checkpoint/revision only after the initial pause.
    client.staged_checkpoint_id = "cp-unknown-1"
    client.staged_unknown_answers = [
        {
            "doesNotKnow": True,
            "answer": None,
            "checkpointId": "cp-unknown-1",
            "requestRevision": 0,
        }
    ]
    run.human_answer_review_request_ids = {"99999999-9999-4999-8999-999999999999"}
    run.human_answer_review_checkpoint_id = "cp-unknown-1"

    resumed = agent.invoke(Command(resume={paused["__interrupt__"][0].id: {"doesNotKnow": True}}), config)
    assert len(resumed["__interrupt__"]) == 1
    assert resumed["__interrupt__"][0].value["requestIds"] == ["99999999-9999-4999-8999-999999999999"]
    unknown_msg = next(m for m in resumed["messages"] if isinstance(m, ToolMessage) and m.name == "open_human_request")
    unknown_payload = json.loads(unknown_msg.content)
    assert unknown_payload["responseKind"] == "UNKNOWN"
    assert unknown_payload["resolved"] is False
    assert unknown_payload["request"]["requestId"] == "99999999-9999-4999-8999-999999999999"

    open_page_msg = next(m for m in resumed["messages"] if isinstance(m, ToolMessage) and m.name == "get_assessment_context_page")
    assert "99999999-9999-4999-8999-999999999999" in open_page_msg.content
    # Only the initial persist + native LangGraph replay of the first interrupt; wait_for_human_requests creates no new question.
    human_calls_after = [body for kind, body in client.calls if kind == "human"]
    assert len(human_calls_after) == 2
    assert human_calls_after[0]["idempotencyKey"] == human_calls_after[1]["idempotencyKey"]
    assert [body for kind, body in client.calls if kind == "fact"] == []
    assert [body for kind, body in client.calls if kind == "decision"] == []
