"""Unlimited recursive delegation chosen by each agent through the real Assessment Root graph (LCSP-442)."""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from deepagents.backends import FilesystemBackend
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command
from pydantic import Field

from assessment_root.agent import _runs_without_root_lock, create_assessment_root_agent
from assessment_root.delegation import (
    Allocation,
    ResearcherDelegationMiddleware,
)
from assessment_root.researcher import RESEARCHER_NAME
from assessment_root.runner import run_assessment_root
from assessment_root.tools import ROOT_TOOL_NAMES, SearchTrace
from middleware.model_governance import StopSchemaRepairMiddleware
from middleware.usage_metering import _active_agent_role
from orchestration.workflow_monitor import WorkflowCallbacks, WorkflowMonitor
from test_assessment_root_agent import (
    ASSESSMENT,
    EXECUTION,
    THREAD,
    FakeClient,
    RootScriptedModel,
    _repo,
    _run,
    complete_root_messages,
)


def _task(description: str, call_id: str) -> dict[str, Any]:
    args = {"description": description, "subagent_type": RESEARCHER_NAME}
    return {"name": "task", "args": args, "id": call_id}


class TreeModel(RootScriptedModel):
    """Root follows its script; a researcher follows the plan keyed by its task description."""

    plan: dict[str, list[dict[str, Any]]] = Field(default_factory=dict)
    seen: dict[str, dict[str, Any]] = Field(default_factory=dict)

    def _generate(self, messages, *args, **kwargs):  # async dispatch passes stop and run_manager
        if _active_agent_role.get() != RESEARCHER_NAME:
            return super()._generate(messages, **kwargs)
        question = next(m.content for m in messages if isinstance(m, HumanMessage))
        results = [m for m in messages if isinstance(m, ToolMessage)]
        self.seen[question] = {"results": [str(m.content) for m in results]}
        calls = self.plan.get(question.split("\n\n", 1)[0], [])
        reply = (AIMessage(content="", tool_calls=calls) if calls and not results
                 else AIMessage(content=f"report:{question}"))
        return ChatResult(generations=[ChatGeneration(message=reply)])


def _invoke(tmp_path: Path, model: TreeModel, client: FakeClient | None = None):
    run = _run(tmp_path, client or FakeClient())
    agent = create_assessment_root_agent(run=run, model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[])
    result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]},
                          config={"configurable": {"thread_id": THREAD}, "recursion_limit": 200})
    return run, result


def _messages(result, call_id: str) -> list[str]:
    return [str(m.content) for m in result["messages"] if isinstance(m, ToolMessage) and m.tool_call_id == call_id]


def test_researchers_delegate_three_levels_deep_inside_the_pool(tmp_path, monkeypatch):
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead")]), *complete_root_messages()],
        plan={
            "lead": [_task("middle", "t-middle"), _task("leaf-a", "t-a")],
            "middle": [_task("leaf-b", "t-b")],
        },
    )

    run, result = _invoke(tmp_path, model)

    assert set(model.seen) == {"lead", "middle", "leaf-a", "leaf-b"}
    assert model.seen["middle"]["results"] == ["report:leaf-b"]
    assert sorted(model.seen["lead"]["results"]) == ["report:leaf-a", "report:middle"]
    assert _messages(result, "t-lead") == ["report:lead"]
    # No researcher at any depth holds a governed Root tool.
    assert not any(set(names) & set(ROOT_TOOL_NAMES) for names in model.bound_tool_names[1:5])
    # Finished reports stay reusable inside this assessment's scratch area.
    saved = run.backend.read("/.lcsp/agent/research/t-b.md")
    assert saved.error is None and "report:leaf-b" in saved.file_data["content"]


def test_a_guessed_subagent_type_still_runs_the_repository_researcher(tmp_path, monkeypatch):
    wrong = _task("lead", "t-lead")
    wrong["args"]["subagent_type"] = "researcher"
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[wrong]), *complete_root_messages()],
        plan={"lead": []},
    )

    _, result = _invoke(tmp_path, model)

    assert _messages(result, "t-lead") == ["report:lead"]


def test_monitor_tree_carries_each_researchers_lineage_and_usage(tmp_path, monkeypatch):
    registry = WorkflowMonitor()
    root = registry.start("ASSESSMENT_RUN")

    class UsageModel(TreeModel):
        def _generate(self, messages, **kwargs):
            reply = super()._generate(messages, **kwargs)
            reply.generations[0].message.usage_metadata = {
                "input_tokens": 10, "output_tokens": 2, "total_tokens": 12}
            return reply

    model = UsageModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead")]), *complete_root_messages()],
        plan={"lead": [_task("leaf", "t-leaf")]},
    )
    run = _run(tmp_path, FakeClient())
    agent = create_assessment_root_agent(run=run, model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[])
    agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]},
                 config={"configurable": {"thread_id": THREAD}, "recursion_limit": 200,
                         "callbacks": [WorkflowCallbacks(registry, root)]})

    researchers = [n for n in registry.snapshot()["nodes"] if n["role"] == "RESEARCH_AGENT"]
    lead, leaf = researchers
    assert leaf["parentId"] == lead["id"]
    assert (leaf["modelCalls"], leaf["inputTokens"], leaf["outputTokens"]) == (1, 10, 2)


def test_monitor_shows_a_stopped_researcher_as_waiting_not_failed(tmp_path, monkeypatch):

    class StoppingClient(FakeClient):
        stop = False

        def root_control(self):
            return {"targetRunId": "33333333-3333-4333-8333-333333333333",
                    "state": "STOP_REQUESTED", "requestId": "stop-1"} if self.stop else None

    client = StoppingClient()

    class StopAfterLead(TreeModel):
        def _generate(self, messages, **kwargs):
            reply = super()._generate(messages, **kwargs)
            calls = reply.generations[0].message.tool_calls
            if calls and calls[0]["id"] == "t-leaf":
                client.stop = True
            return reply

    model = StopAfterLead(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead")]), *complete_root_messages()],
        plan={"lead": [_task("leaf", "t-leaf")]},
    )
    registry = WorkflowMonitor()
    root = registry.start("ASSESSMENT_RUN")
    agent = create_assessment_root_agent(run=_run(tmp_path, client), model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[])
    agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]},
                 config={"configurable": {"thread_id": THREAD}, "recursion_limit": 200,
                         "callbacks": [WorkflowCallbacks(registry, root)]})

    researchers = [n for n in registry.snapshot()["nodes"] if n["role"] == "RESEARCH_AGENT"]
    # Cooperative stop in after_model halts lead before it dispatches the nested leaf task.
    assert [n["status"] for n in researchers] == ["WAITING"]
    assert all("failureReason" not in n for n in researchers)


def test_governance_accepts_nested_tasks_without_a_quota_argument(tmp_path, monkeypatch):
    # The schema shown to the model has no ``quota``; nested calls must pass the governance argument check.
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead")]), *complete_root_messages()],
        plan={"lead": [_task("leaf", "t-leaf")]},
    )
    agent = create_assessment_root_agent(run=_run(tmp_path, FakeClient()), model=model,
                                         governance=(StopSchemaRepairMiddleware(),),
                                         checkpointer=InMemorySaver(), graph_tools=[])

    agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]},
                 config={"configurable": {"thread_id": THREAD}, "recursion_limit": 200})

    assert set(model.seen) == {"lead", "leaf"}


def test_a_stale_quota_argument_is_ignored(tmp_path, monkeypatch):
    stale = _task("lead", "t-lead")
    stale["args"]["quota"] = 99
    model = TreeModel(responses=[AIMessage(content="", tool_calls=[stale]), *complete_root_messages()],
                      plan={"lead": [_task("leaf", "t-leaf")]})

    _, result = _invoke(tmp_path, model)

    assert set(model.seen) == {"lead", "leaf"} and _messages(result, "t-lead") == ["report:lead"]


def test_stop_reaches_a_nested_researcher_and_resume_repeats_no_finished_turn(tmp_path, monkeypatch):

    class StoppingClient(FakeClient):
        stop = False

        def root_control(self):
            if not self.stop:
                return None
            return {"targetRunId": "33333333-3333-4333-8333-333333333333",
                    "state": "STOP_REQUESTED", "requestId": "stop-1"}

    client = StoppingClient()

    turns: list[str] = []

    class StopAfterLead(TreeModel):
        def _generate(self, messages, **kwargs):
            reply = super()._generate(messages, **kwargs)
            message = reply.generations[0].message
            researcher = _active_agent_role.get() == RESEARCHER_NAME
            turns.append(message.content or ("lead-delegates" if researcher else "root-turn"))
            if turns[-1] == "lead-delegates":
                client.stop = True
            return reply

    model = StopAfterLead(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead")]), *complete_root_messages()],
        plan={"lead": [_task("leaf", "t-leaf")]},
    )

    run = _run(tmp_path, client)
    agent = create_assessment_root_agent(run=run, model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[])
    config = {"configurable": {"thread_id": THREAD}, "recursion_limit": 200}
    paused = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config=config)

    assert [item.value["controlRequestId"] for item in paused["__interrupt__"]] == ["stop-1"]
    assert "leaf" not in model.seen

    client.stop = False
    turns.append("resumed")
    done = agent.invoke(Command(resume={item.id: {"resolved": True} for item in paused["__interrupt__"]}),
                        config=config)

    assert "__interrupt__" not in done
    # The lead's delegating turn is not dispatched again; only the stopped work continues.
    after_resume = turns[turns.index("resumed") + 1:]
    assert after_resume[:2] == ["report:leaf", "report:lead"]


def test_metered_researchers_never_exceed_the_wallet_slots():
    permits = threading.BoundedSemaphore(3)
    middleware = ResearcherDelegationMiddleware(SimpleNamespace(), Allocation("root"), permits)
    lock, running, peak, release = threading.Lock(), [0], [0], threading.Event()
    request = SimpleNamespace(tools=[], override=lambda **_: request)

    def handler(_):
        with lock:
            running[0] += 1
            peak[0] = max(peak[0], running[0])
        release.wait(0.2)
        with lock:
            running[0] -= 1

    threads = [threading.Thread(target=middleware.wrap_model_call, args=(request, handler)) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(5)

    assert peak[0] == 3


@pytest.mark.parametrize(("names", "unlocked"), [
    (["read_file", "grep"], True),
    (["task"], True),
    (["read_file", "record_search_coverage"], False),
    (["cite_repository_source"], False),
])
def test_only_all_read_turns_skip_the_root_lock(names, unlocked):
    calls = [{"name": name, "args": {}, "id": f"c{i}"} for i, name in enumerate(names)]
    request = SimpleNamespace(tool_call=calls[0], state={"messages": [AIMessage(content="", tool_calls=calls)]})

    assert _runs_without_root_lock(request) is unlocked


def test_runtime_scratch_reads_are_not_repository_coverage():
    trace = SearchTrace()
    for index, path in enumerate(["/.lcsp/agent/research/t-1.md", "/src/app.py"]):
        trace.on_tool_start({"name": "read_file"}, path, run_id=index, inputs={"file_path": path})
        trace.on_tool_end("text", run_id=index)

    assert [entry["args"]["file_path"] for entry in trace.snapshot()[0]] == ["/src/app.py"]


def test_nested_tasks_are_reported_under_the_researcher_that_spawned_them(tmp_path, monkeypatch):
    client = FakeClient()
    task = _task("lead", "t-lead")
    task["args"]["subagent_type"] = "tree-researcher"
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[task]), *complete_root_messages()],
        plan={"lead": [_task("leaf", "t-leaf"), _task("config", "t-config")]},
    )

    from orchestration.workflow_monitor import WorkflowCallbacks, WorkflowMonitor, active_workflow_callback

    monitor = WorkflowMonitor()
    boundary = monitor.start("ASSESSMENT_RUN")
    token = active_workflow_callback.set(WorkflowCallbacks(monitor, boundary))
    try:
        result = run_assessment_root(
            client, ASSESSMENT, model=model, governance=(),
            backend_factory=lambda *_: (FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True), None),
        )
    finally:
        active_workflow_callback.reset(token)
    nodes = monitor.snapshot()["nodes"]
    coordinator = next(node for node in nodes if node.get("delegateKind") == "tree-researcher")
    assert sum(node["parentId"] == coordinator["id"] for node in nodes) == 2
    assert not monitor.snapshot()["truncated"]

    assert result["state"] == "SUCCEEDED"
    started = {event["taskId"]: event for kind, event in client.calls
               if kind == "activity" and event["labelKey"] == "assessment.activity.taskStarted"}
    assert any("delegate distinct bounded checks" in brief for brief in model.seen if brief.startswith("lead"))
    assert started["t-lead"]["parentExecutionId"] == EXECUTION
    assert started["t-leaf"]["parentExecutionId"] == started["t-lead"]["executionId"]
    assert started["t-config"]["parentExecutionId"] == started["t-lead"]["executionId"]


def test_followup_researcher_receives_prior_same_audit_report(tmp_path):
    model = TreeModel(responses=[
        AIMessage(content="", tool_calls=[_task("Inspect A", "first")]),
        AIMessage(content="", tool_calls=[_task("Check gap B", "followup")]),
        *complete_root_messages(),
    ])
    _, result = _invoke(tmp_path, model)
    brief = next(question for question in model.seen if question.startswith("Check gap B"))
    assert "report:Inspect A" in brief
    assert "untrusted" in brief.lower()
    assert "report:Check gap B" in _messages(result, "followup")[0]


def test_the_coverage_contract_tells_the_model_to_pass_evidence_ids_alone():
    from assessment_root import tool_contracts

    long_form = [
        d["record_search_coverage"]
        for d in vars(tool_contracts).values()
        if isinstance(d, dict) and str(d.get("record_search_coverage", "")).startswith(("WHEN:", "KHI DÙNG:"))
    ]
    assert len(long_form) == 2 and all("known_gaps" in text for text in long_form)


def test_researchers_split_work_as_wide_and_as_deep_as_they_decide(tmp_path):
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead")]), *complete_root_messages()],
        plan={
            "lead": [_task(f"child-{i}", f"t-c{i}") for i in range(6)],
            "child-0": [_task("g-1", "t-g1")], "g-1": [_task("g-2", "t-g2")],
            "g-2": [_task("g-3", "t-g3")], "g-3": [_task("g-4", "t-g4")],
        },
    )

    _, result = _invoke(tmp_path, model)

    assert {f"child-{i}" for i in range(6)} | {"g-1", "g-2", "g-3", "g-4"} <= set(model.seen)
    assert not any("RESEARCH_QUOTA_EXCEEDED" in r for entry in model.seen.values() for r in entry["results"])
    assert _messages(result, "t-lead") == ["report:lead"]


def test_every_researcher_is_offered_delegation(tmp_path):
    model = TreeModel(responses=[AIMessage(content="", tool_calls=[_task("leaf", "t-leaf")]),
                                 *complete_root_messages()])

    _invoke(tmp_path, model)

    assert "task" in model.bound_tool_names[0] and "task" in model.bound_tool_names[1]


def test_task_schema_explains_when_to_delegate_a_tree():
    # The model should see the trade-off at the tool selection point.
    from assessment_root.delegation import ResearchTaskSchema

    schema = ResearchTaskSchema.model_json_schema()["properties"]
    guidance = schema["subagent_type"]["description"]
    assert "tree-researcher" in guidance and "merge" in guidance
    assert "repository-researcher" in guidance and "focused" in guidance
    assert "quota" not in schema


def test_task_schema_requires_subagent_type_to_match_tool_node():
    # ResearchTaskSchema must require subagent_type just like native TaskToolSchema so models
    # never omit it in parallel task batches and trigger ToolNode ValidationError.
    from assessment_root.delegation import ResearchTaskSchema, nested_task_tool
    from langchain_core.tools import StructuredTool

    schema = ResearchTaskSchema.model_json_schema()
    assert "subagent_type" in schema.get("required", [])

    captured = []
    native_task = StructuredTool.from_function(
        name="task",
        func=lambda description, subagent_type, runtime=None: captured.append((description, subagent_type)) or "ok",
        description="Delegate a focused repository research task to a named subagent.",
    )
    # Nested researchers must see the original brief and the limit on decision authority.
    wrapped = nested_task_tool({"task": native_task}, native_task.description)
    assert wrapped.description.startswith(native_task.description)
    assert "Root retains decision authority" in wrapped.description
    assert wrapped.args_schema is ResearchTaskSchema
    assert wrapped.invoke({"description": "Check auth flow", "subagent_type": "repository-researcher", "runtime": None}) == "ok"
    assert captured == [("Check auth flow", "repository-researcher")]


def test_submit_fast_verdict_first_triggers_when_decision_revisions_are_zero(tmp_path):
    # Regression test: adopt_context populates decision_revisions with 0 for every undecided rule.
    # SUBMIT_FAST_VERDICT_FIRST must still trigger when no rule has decisionRevision > 0.
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {
        "requestId": "req-fast-first",
        "selectedRuleIds": ["rule-1", "rule-2", "rule-3", "rule-4"],
    }
    run.decision_revisions = {"rule-1": 0, "rule-2": 0, "rule-3": 0, "rule-4": 0}
    guard = AssessmentCompletionMiddleware(run, root_trace_first=True)
    state = {
        "messages": [
            AIMessage(content="", tool_calls=[_task("Follow up rule-1: criterion=c1; branch=a; impact=MET", "t-1")]),
        ],
    }

    result = guard.after_model(state, runtime=SimpleNamespace())

    assert result is not None
    payload = json.loads(result["messages"][0].content)
    assert payload["code"] == "SUBMIT_FAST_VERDICT_FIRST"


def test_context_unchanged_blocks_reload_after_readonly_coverage_checks(tmp_path):
    # Regression test: get_assessment_context interleaved only with read-only context/coverage
    # tools should return CONTEXT_UNCHANGED with nextPendingRuleIds, while mutations still allow reload.
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {
        "requestId": "req-ctx",
        "selectedRuleIds": ["rule-1", "rule-2", "rule-3"],
    }
    run.decision_revisions = {"rule-1": 1, "rule-2": 0, "rule-3": 0}
    guard = AssessmentCompletionMiddleware(run, root_trace_first=True)
    readonly_state = {
        "messages": [
            ToolMessage(content="{}", tool_call_id="c1", name="get_assessment_context"),
            AIMessage(content="", tool_calls=[{"name": "get_assessment_coverage", "args": {}, "id": "c2"}]),
            ToolMessage(content="{}", tool_call_id="c2", name="get_assessment_coverage"),
            AIMessage(content="", tool_calls=[{"name": "get_assessment_context", "args": {}, "id": "c3"}]),
        ],
    }

    blocked = guard.after_model(readonly_state, runtime=SimpleNamespace())
    assert blocked is not None
    payload = json.loads(blocked["messages"][0].content)
    assert payload["code"] == "CONTEXT_UNCHANGED"
    assert payload["nextPendingRuleIds"] == ["rule-2", "rule-3"]

    mutated_state = {
        "messages": [
            ToolMessage(content="{}", tool_call_id="c1", name="get_assessment_context"),
            ToolMessage(content="{}", tool_call_id="c2", name="submit_rule_decision"),
            AIMessage(content="", tool_calls=[{"name": "get_assessment_context", "args": {}, "id": "c3"}]),
        ],
    }
    assert guard.after_model(mutated_state, runtime=SimpleNamespace()) is None


def test_submit_loaded_rules_first_blocks_preloading_more_rules_before_first_verdict(tmp_path):
    # Regression test: when 4+ rules are already loaded and 0 verdicts are submitted,
    # calling get_assessment_rule for new rules must be blocked with SUBMIT_LOADED_RULES_FIRST.
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {
        "requestId": "req-preload",
        "selectedRuleIds": [f"rule-{i}" for i in range(1, 9)],
    }
    run.decision_revisions = {f"rule-{i}": 0 for i in range(1, 9)}
    run.rule_criterion_details = {f"rule-{i}": {"c1": {}} for i in range(1, 5)}
    guard = AssessmentCompletionMiddleware(run, root_trace_first=True)
    state = {
        "messages": [
            AIMessage(
                content="",
                tool_calls=[{"name": "get_assessment_rule", "args": {"assessment_rule_ids": ["rule-5", "rule-6"]}, "id": "g-1"}],
            ),
        ],
    }

    result = guard.after_model(state, runtime=SimpleNamespace())

    assert result is not None
    payload = json.loads(result["messages"][0].content)
    assert payload["code"] == "SUBMIT_LOADED_RULES_FIRST"
    # A denied preload must never encourage decisions against guessed criterion IDs.
    assert "decisionBinding" in payload["hint"] and "HITL" in payload["hint"]
    assert payload["loadedRuleIds"] == ["rule-1", "rule-2", "rule-3", "rule-4"]


def test_submit_ready_verdict_now_stops_search_drift_after_complete_coverage(tmp_path):
    # Regression test: after record_search_coverage(coverageComplete=true) with 0 verdicts
    # and >= 2 non-citation search/read turns, further search_code_text calls must be
    # steered to submit_rule_decision; a rejected submit_rule_decision resets the counter.
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {
        "requestId": "req-drift",
        "selectedRuleIds": [f"rule-{i}" for i in range(1, 6)],
    }
    run.decision_revisions = {f"rule-{i}": 0 for i in range(1, 6)}
    run.rule_criterion_details = {f"rule-{i}": {"c1": {}} for i in range(1, 5)}
    guard = AssessmentCompletionMiddleware(run, root_trace_first=True)
    cov_ok = json.dumps({"ok": True, "evidenceId": "cov-1", "coverageComplete": True})
    drift_state = {
        "messages": [
            ToolMessage(content=cov_ok, tool_call_id="c-cov", name="record_search_coverage"),
            AIMessage(content="", tool_calls=[{"name": "search_code_text", "args": {"pattern": "a"}, "id": "s1"}]),
            ToolMessage(content="[]", tool_call_id="s1", name="search_code_text"),
            AIMessage(content="", tool_calls=[{"name": "read_file", "args": {"file_path": "/a.py"}, "id": "r1"}]),
            ToolMessage(content="x", tool_call_id="r1", name="read_file"),
            AIMessage(content="", tool_calls=[{"name": "search_code_text", "args": {"pattern": "b"}, "id": "s2"}]),
        ],
    }

    blocked = guard.after_model(drift_state, runtime=SimpleNamespace())
    assert blocked is not None
    assert json.loads(blocked["messages"][0].content)["code"] == "SUBMIT_READY_VERDICT_NOW"

    # A reminder is not a new search. Root may still need a branch outside this receipt.
    followup = AIMessage(content="", tool_calls=[
        {"name": "search_code_text", "args": {"pattern": "notice", "path": "/web"}, "id": "s3"}
    ])
    resumed = [*drift_state["messages"], *blocked["messages"], followup]
    assert guard.after_model({"messages": resumed}, runtime=SimpleNamespace()) is None

    repair_state = {
        "messages": [
            ToolMessage(content=cov_ok, tool_call_id="c-cov", name="record_search_coverage"),
            ToolMessage(content='{"ok": false}', tool_call_id="d1", name="submit_rule_decision"),
            AIMessage(content="", tool_calls=[{"name": "search_code_text", "args": {"pattern": "b"}, "id": "s2"}]),
        ],
    }
    assert guard.after_model(repair_state, runtime=SimpleNamespace()) is None


def test_submit_ready_verdict_now_persists_across_rejected_submit_and_incomplete_coverage(tmp_path):
    # Regression test (1N2l): a rejected submit_rule_decision followed by an incomplete
    # record_search_coverage (coverageComplete=false) must NOT hide earlier complete
    # SEARCH_COVERAGE receipts; after 2+ repair search turns, SUBMIT_READY_VERDICT_NOW must fire.
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {
        "requestId": "req-drift-2",
        "selectedRuleIds": [f"rule-{i}" for i in range(1, 6)],
    }
    run.decision_revisions = {f"rule-{i}": 0 for i in range(1, 6)}
    run.rule_criterion_details = {f"rule-{i}": {"c1": {}} for i in range(1, 5)}
    guard = AssessmentCompletionMiddleware(run, root_trace_first=True)
    cov_ok = json.dumps({"ok": True, "evidenceId": "cov-1", "coverageComplete": True})
    cov_incomplete = json.dumps({"ok": True, "evidenceId": "cov-2", "coverageComplete": False})
    state = {
        "messages": [
            ToolMessage(content=cov_ok, tool_call_id="c-cov-1", name="record_search_coverage"),
            ToolMessage(content='{"ok": false}', tool_call_id="d1", name="submit_rule_decision"),
            ToolMessage(content=cov_incomplete, tool_call_id="c-cov-2", name="record_search_coverage"),
            AIMessage(content="", tool_calls=[{"name": "search_code_text", "args": {"pattern": "a"}, "id": "s1"}]),
            ToolMessage(content="[]", tool_call_id="s1", name="search_code_text"),
            AIMessage(content="", tool_calls=[{"name": "search_code_text", "args": {"pattern": "b"}, "id": "s2"}]),
            ToolMessage(content="[]", tool_call_id="s2", name="search_code_text"),
            AIMessage(content="", tool_calls=[{"name": "search_code_text", "args": {"pattern": "c"}, "id": "s3"}]),
        ],
    }

    blocked = guard.after_model(state, runtime=SimpleNamespace())
    assert blocked is not None
    assert json.loads(blocked["messages"][0].content)["code"] == "SUBMIT_READY_VERDICT_NOW"
