"""Quota-bounded recursive delegation through the real Assessment Root graph (LCSP-442)."""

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
    RESEARCHER_QUOTA_ENV,
    RESEARCHER_RECURSION_ENV,
    Allocation,
    ResearcherDelegationMiddleware,
    researchers_per_assessment,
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


def _task(description: str, call_id: str, quota: int | None = None) -> dict[str, Any]:
    args = {"description": description, "subagent_type": RESEARCHER_NAME}
    if quota is not None:
        args["quota"] = quota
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
        calls = self.plan.get(question, [])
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


def test_researchers_delegate_three_levels_deep_inside_their_quota(tmp_path, monkeypatch):
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "20")
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead", 4)]), *complete_root_messages()],
        plan={
            "lead": [_task("middle", "t-middle", 2), _task("leaf-a", "t-a")],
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
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "4")
    wrong = _task("lead", "t-lead")
    wrong["args"]["subagent_type"] = "researcher"
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[wrong]), *complete_root_messages()],
        plan={"lead": []},
    )

    _, result = _invoke(tmp_path, model)

    assert _messages(result, "t-lead") == ["report:lead"]


@pytest.mark.parametrize(("quota", "recursion", "lead_quota", "expect_child"), [
    ("4", "on", 2, True), ("4", "on", 1, False), ("3", "on", 1, False), ("4", "off", 2, False),
])
def test_selected_parallel_batch_preserves_root_quota_choices(
    tmp_path, monkeypatch, quota, recursion, lead_quota, expect_child,
):
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, quota)
    monkeypatch.setenv("LCSP_RESEARCHER_RECURSION", recursion)
    registry = WorkflowMonitor()
    root = registry.start("ASSESSMENT_RUN")

    model = TreeModel(
        plan={"Account creation": [_task("Check alternate account creation", "nested-check")]} if expect_child else {},
        responses=[
            AIMessage(content="", tool_calls=[
                _task("Account creation", "accounts", lead_quota),
                _task("Interaction disclosure", "disclosure", 1),
                _task("Product data flow", "health", 1),
            ]),
            *complete_root_messages(),
        ],
    )
    run = _run(tmp_path, FakeClient())
    run.audit_request = {"requestId": "audit-current", "selectedRuleIds": ["a", "b", "c"]}
    agent = create_assessment_root_agent(run=run, model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[])
    agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]},
                 config={"configurable": {"thread_id": THREAD}, "recursion_limit": 200,
                         "callbacks": [WorkflowCallbacks(registry, root)]})

    researchers = [node for node in registry.snapshot()["nodes"] if node["role"] == "RESEARCH_AGENT"]
    assert len(researchers) == (4 if expect_child else 3)
    if not expect_child:
        assert all(node["quota"] == 1 for node in researchers)
        return
    lead = next(node for node in researchers if node["quota"] == 2)
    assert any(node["parentId"] == lead["id"] and node["quota"] == 1 for node in researchers)
    assert "report:Check alternate account creation" in next(
        entry["results"] for brief, entry in model.seen.items() if brief.startswith("Account creation")
    )


def test_monitor_tree_carries_each_researchers_quota_and_usage(tmp_path, monkeypatch):
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "20")
    registry = WorkflowMonitor()
    root = registry.start("ASSESSMENT_RUN")

    class UsageModel(TreeModel):
        def _generate(self, messages, **kwargs):
            reply = super()._generate(messages, **kwargs)
            reply.generations[0].message.usage_metadata = {
                "input_tokens": 10, "output_tokens": 2, "total_tokens": 12}
            return reply

    model = UsageModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead", 3)]), *complete_root_messages()],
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
    assert (lead["quota"], leaf["quota"]) == (3, 1) and leaf["parentId"] == lead["id"]
    assert (leaf["modelCalls"], leaf["inputTokens"], leaf["outputTokens"]) == (1, 10, 2)
    assert all("quota" not in n for n in registry.snapshot()["nodes"] if n["role"] != "RESEARCH_AGENT")


def test_monitor_shows_a_stopped_researcher_as_waiting_not_failed(tmp_path, monkeypatch):
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "20")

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
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead", 2)]), *complete_root_messages()],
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
    assert [n["status"] for n in researchers] == ["WAITING", "WAITING"]
    assert all("failureReason" not in n for n in researchers)


def test_flat_setup_keeps_every_researcher_a_leaf(tmp_path, monkeypatch):
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "20")
    monkeypatch.setenv(RESEARCHER_RECURSION_ENV, "off")
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead", 4)]), *complete_root_messages()],
        plan={"lead": [_task("leaf", "t-leaf")]},
    )

    agent = create_assessment_root_agent(run=_run(tmp_path, FakeClient()), model=model,
                                         governance=(StopSchemaRepairMiddleware(),),
                                         checkpointer=InMemorySaver(), graph_tools=[])
    result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]},
                          config={"configurable": {"thread_id": THREAD}, "recursion_limit": 200})

    assert "task" not in model.bound_tool_names[1] and "leaf" not in model.seen
    assert _messages(result, "t-lead") == ["report:lead"]


def test_async_invocation_delegates_through_the_same_quota(tmp_path, monkeypatch):
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "20")
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead", 3)]), *complete_root_messages()],
        plan={"lead": [_task("too-big", "t-big", 3), _task("leaf", "t-leaf")]},
    )
    run = _run(tmp_path, FakeClient())
    agent = create_assessment_root_agent(run=run, model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[])

    result = asyncio.run(agent.ainvoke({"messages": [{"role": "user", "content": "Investigate"}]},
                                       config={"configurable": {"thread_id": THREAD}, "recursion_limit": 200}))

    assert set(model.seen) == {"lead", "leaf"}
    assert any("RESEARCH_QUOTA_EXCEEDED" in item for item in model.seen["lead"]["results"])
    assert _messages(result, "t-lead") == ["report:lead"]


def test_governance_accepts_quota_at_every_depth(tmp_path, monkeypatch):
    # A real model passes ``quota``; the governance argument check must judge the schema it was shown.
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "20")
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead", 3)]), *complete_root_messages()],
        plan={"lead": [_task("leaf", "t-leaf", 2)]},
    )
    agent = create_assessment_root_agent(run=_run(tmp_path, FakeClient()), model=model,
                                         governance=(StopSchemaRepairMiddleware(),),
                                         checkpointer=InMemorySaver(), graph_tools=[])

    agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]},
                 config={"configurable": {"thread_id": THREAD}, "recursion_limit": 200})

    assert set(model.seen) == {"lead", "leaf"}


def test_a_lead_cannot_run_more_children_than_its_quota_allows(tmp_path, monkeypatch):
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "20")
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead", 3)]), *complete_root_messages()],
        plan={"lead": [_task("too-big", "t-big", 3), _task("fits", "t-fits", 2)]},
    )

    _invoke(tmp_path, model)

    assert "too-big" not in model.seen and "fits" in model.seen
    refused = next(r for r in model.seen["lead"]["results"] if "RESEARCH_QUOTA_EXCEEDED" in r)
    assert json.loads(refused)["ok"] is False


def test_leaf_researchers_are_not_offered_delegation(tmp_path):
    model = TreeModel(responses=[AIMessage(content="", tool_calls=[_task("leaf", "t-leaf")]),
                                 *complete_root_messages()])

    _invoke(tmp_path, model)

    root_tools, leaf_tools = model.bound_tool_names[0], model.bound_tool_names[1]
    assert "task" in root_tools and "task" not in leaf_tools


@pytest.mark.parametrize(("quotas", "rejected"), [([3, 1], False), ([3, 2], True)])
def test_root_turn_cannot_request_more_than_the_assessment_quota(tmp_path, quotas, rejected):
    model = TreeModel(responses=[
        AIMessage(content="", tool_calls=[_task(f"q{i}", f"t-{i}", q) for i, q in enumerate(quotas)]),
        *complete_root_messages(),
    ])

    _, result = _invoke(tmp_path, model)

    assert ("INVALID_RESEARCH_BATCH" in _messages(result, "t-0")[0]) is rejected
    assert bool(model.seen) is not rejected


@pytest.mark.parametrize(("setting", "expected"), [(None, 4), ("20", 20), ("99", 20), ("0", 1), ("many", 4)])
def test_assessment_quota_is_clamped_and_defaults_to_four(monkeypatch, setting, expected):
    if setting is None:
        monkeypatch.delenv(RESEARCHER_QUOTA_ENV, raising=False)
    else:
        monkeypatch.setenv(RESEARCHER_QUOTA_ENV, setting)

    assert researchers_per_assessment() == expected


def test_stop_reaches_a_nested_researcher_and_resume_repeats_no_finished_turn(tmp_path, monkeypatch):
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "20")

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
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead", 2)]), *complete_root_messages()],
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
    middleware = ResearcherDelegationMiddleware(SimpleNamespace(), Allocation(0, "root"), permits)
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
    monkeypatch.setenv(RESEARCHER_QUOTA_ENV, "20")
    client = FakeClient()
    model = TreeModel(
        responses=[AIMessage(content="", tool_calls=[_task("lead", "t-lead", 2)]), *complete_root_messages()],
        plan={"lead": [_task("leaf", "t-leaf")]},
    )

    result = run_assessment_root(
        client, ASSESSMENT, model=model, governance=(),
        backend_factory=lambda *_: (FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True), None),
    )

    assert result["state"] == "SUCCEEDED"
    started = {event["taskId"]: event for kind, event in client.calls
               if kind == "activity" and event["labelKey"] == "assessment.activity.taskStarted"}
    assert started["t-lead"]["parentExecutionId"] == EXECUTION
    assert started["t-leaf"]["parentExecutionId"] == started["t-lead"]["executionId"]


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
