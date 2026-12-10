from uuid import uuid4
import asyncio

import pytest
from langgraph.errors import GraphRecursionError

from orchestration.workflow_monitor import (
    WorkflowCallbacks,
    WorkflowMonitor,
    delegation_observation,
    record_queue_wait,
)


def test_observation_events_distinguish_parallel_callback_round_trips():
    registry = WorkflowMonitor()
    root = registry.start("ASSESSMENT_RUN")
    callbacks = WorkflowCallbacks(registry, root)
    agent, first, second = [uuid4() for _ in range(3)]
    callbacks.on_chain_start(None, {}, run_id=agent, name="lcsp-assessment-root")
    callbacks.on_chat_model_start(None, ["private"], run_id=first, parent_run_id=agent)
    callbacks.on_tool_start(None, "private", run_id=second, parent_run_id=agent)
    callbacks.on_llm_error(ValueError("private"), run_id=first)
    callbacks.on_tool_end("private", run_id=second)
    callbacks.on_tool_end("duplicate", run_id=second)
    callbacks.on_tool_start(None, "duplicate", run_id=second, parent_run_id=agent)
    timeline = registry.snapshot()["timeline"]
    round_trips = [event for event in timeline["events"] if event["channel"] != "AGENT"]
    assert [(event["channel"], event["phase"]) for event in round_trips] == [
        ("MODEL", "REQUEST"), ("TOOL", "REQUEST"), ("MODEL", "ERROR"), ("TOOL", "RESPONSE")
    ]
    assert round_trips[0]["invocationId"] == round_trips[2]["invocationId"]
    assert round_trips[1]["invocationId"] == round_trips[3]["invocationId"]
    assert round_trips[0]["invocationId"] != round_trips[1]["invocationId"]
    assert len({event["id"] for event in timeline["events"]}) == timeline["sequence"]
    assert "private" not in str(timeline)


def test_parallel_instances_and_nested_lineage_are_real_callbacks():
    registry = WorkflowMonitor()
    first = registry.start("ASSESSMENT_RUN")
    second = registry.start("ASSESSMENT_RUN")
    callback = WorkflowCallbacks(registry, first)
    root_chain, tool, researcher, nested, other = [uuid4() for _ in range(5)]
    callback.on_chain_start(None, {}, run_id=root_chain, name="lcsp-assessment-root")
    callback.on_tool_start({"name": "task"}, "PRIVATE", run_id=tool, parent_run_id=root_chain)
    # An attempted task alone is not counted as an agent.
    assert len(registry.snapshot()["nodes"]) == 3
    callback.on_chain_start(None, {}, run_id=researcher, parent_run_id=tool, name="repository-researcher")
    callback.on_chain_start(None, {}, run_id=nested, parent_run_id=researcher, name="general-purpose")
    callback.on_chain_start(None, {}, run_id=other, parent_run_id=tool, name="repository-researcher")
    nodes = registry.snapshot()["nodes"]
    root = nodes[2]
    research = nodes[3]
    assert nodes[4]["parentId"] == research["id"]
    assert nodes[5]["parentId"] == root["id"]
    assert nodes[5]["id"] != research["id"]
    assert nodes[1]["id"] == second
    callback.on_chain_end({"__interrupt__": ["private"]}, run_id=researcher)
    callback.on_chain_error(ValueError("SECRET"), run_id=other)
    registry.finish(first, "COMPLETED")
    rows = registry.snapshot()["nodes"]
    assert rows[3]["status"] == "WAITING"
    assert rows[4]["status"] == "UNKNOWN"
    assert rows[5]["status"] == "FAILED"
    assert rows[1]["status"] == "RUNNING"
    assert "PRIVATE" not in str(rows) and "SECRET" not in str(rows)


def test_capacity_preserves_live_ancestry_and_evicts_whole_completed_tree():
    registry = WorkflowMonitor(limit=3)
    first = registry.start("ASSESSMENT_RUN")
    child = registry.start("RESEARCH_AGENT", first)
    second = registry.start("ASSESSMENT_RUN")
    assert registry.start("RESEARCH_AGENT", second) is None
    assert registry.snapshot()["truncated"]
    registry.finish(first, "COMPLETED")
    assert registry.start("RESEARCH_AGENT", second)
    ids = {node["id"] for node in registry.snapshot()["nodes"]}
    assert first not in ids and child not in ids and second in ids


def test_real_langgraph_invocation_emits_named_agent_instance():
    from langgraph.graph import StateGraph, START, END
    from typing_extensions import TypedDict

    class State(TypedDict):
        value: int

    registry = WorkflowMonitor()
    root = registry.start("ASSESSMENT_RUN")
    observer = WorkflowCallbacks(registry, root)
    graph = StateGraph(State)
    graph.add_node("step", lambda state: {"value": state["value"] + 1})
    graph.add_edge(START, "step")
    graph.add_edge("step", END)
    compiled = graph.compile(name="lcsp-assessment-root")
    assert compiled.invoke({"value": 1}, config={"callbacks": [observer]}) == {"value": 2}
    nodes = registry.snapshot()["nodes"]
    assert len(nodes) == 2
    assert nodes[1]["parentId"] == root
    assert nodes[1]["status"] == "COMPLETED"


def test_parallel_real_graphs_keep_nested_callback_ancestry_through_thread_handoff():
    from langgraph.graph import StateGraph, START, END
    from typing_extensions import TypedDict

    class State(TypedDict):
        value: int

    # A real worker thread and nested async graph exercise the native callback propagation.
    nested = StateGraph(State)
    nested.add_node("increment", lambda state: {"value": state["value"] + 1})
    nested.add_edge(START, "increment")
    nested.add_edge("increment", END)
    worker = nested.compile(name="repository-researcher")

    async def delegate(state):
        return await asyncio.to_thread(worker.invoke, state)

    parent = StateGraph(State)
    parent.add_node("delegate", delegate)
    parent.add_edge(START, "delegate")
    parent.add_edge("delegate", END)
    graph = parent.compile(name="lcsp-assessment-root")
    registry = WorkflowMonitor()

    async def run_pair():
        roots = [registry.start("ASSESSMENT_RUN") for _ in range(2)]
        result = await asyncio.gather(*[
            graph.ainvoke({"value": index}, config={"callbacks": [WorkflowCallbacks(registry, root)]})
            for index, root in enumerate(roots)
        ])
        assert result == [{"value": 1}, {"value": 2}]
        rows = registry.snapshot()["nodes"]
        for root in roots:
            own = [row for row in rows if row["rootId"] == root]
            assert [row["role"] for row in own] == ["ASSESSMENT_RUN", "ASSESSMENT_AGENT", "RESEARCH_AGENT"]
            assert own[2]["parentId"] == own[1]["id"]

    asyncio.run(run_pair())


def test_timings_queue_wait_and_failure_reason_are_content_free(monkeypatch):
    clock = iter([10.0, 10.5, 20.0, 20.25])
    monkeypatch.setattr("orchestration.workflow_monitor.monotonic", lambda: next(clock))
    registry = WorkflowMonitor()
    root = registry.start("ASSESSMENT_RUN")
    callbacks = WorkflowCallbacks(registry, root)
    agent, graph, evidence = [uuid4() for _ in range(3)]
    token = delegation_observation.set({"quota": 2})
    try:
        callbacks.on_chain_start(None, {}, run_id=agent, name="repository-researcher")
        record_queue_wait(1.5)
    finally:
        delegation_observation.reset(token)
    for run_id, name in ((graph, "search_code_graph"), (evidence, "cite_repository_source")):
        callbacks.on_tool_start({"name": name}, "PRIVATE", run_id=run_id, parent_run_id=agent)
        callbacks.on_tool_end("PRIVATE", run_id=run_id)
    callbacks.on_chain_error(GraphRecursionError("SECRET"), run_id=agent)
    node = registry.snapshot()["nodes"][1]
    assert (node["quota"], node["queueMs"], node["graphMs"], node["evidenceMs"]) == (2, 1500, 500, 250)
    assert (node["status"], node["failureReason"]) == ("FAILED", "STEP_LIMIT")
    assert "SECRET" not in str(node) and "PRIVATE" not in str(node)


@pytest.mark.production_instruction_bundle
def test_selected_rule_preparation_reports_rule_prep_agent_to_workflow_monitor(monkeypatch):
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage
    from langchain_core.outputs import ChatGeneration, ChatResult
    from orchestration.workflow_monitor import active_workflow_callback
    import rule_set_preparation.selected_rule as selected_rule

    class _FixtureModel(BaseChatModel):
        profile: dict[str, int] = {"max_output_tokens": 65536}

        @property
        def _llm_type(self):
            return "workflow-monitor-selected-fixture"

        def bind_tools(self, tools, **kwargs):
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            return ChatResult(generations=[ChatGeneration(message=AIMessage(content="", tool_calls=[{
                "name": "SelectedPreparationRuleResult",
                "id": "fixture-result",
                "args": {
                    "analysis": "Fixture result for monitoring verification",
                    "legalRequirements": [],
                    "assessmentRules": [],
                },
            }]))])

    class _FixtureApi:
        def claim_selected_rule_preparation(self, run_id):
            return {
                "preparationRunId": run_id,
                "resultId": f"result-{run_id}",
                "revision": 1,
                "input": {"ruleId": "selected-rule", "title": "Rule", "citations": []},
            }

        def record_selected_rule_instructions(self, run_id, receipt):
            return {"recorded": True}

        def validate_selected_rule_output(self, run_id, output):
            return {"valid": True}

        def complete_selected_rule_preparation(self, run_id, state, output, failure_code):
            return {"recorded": True}

    monkeypatch.setattr(selected_rule, "MODEL_GOVERNANCE_MIDDLEWARE", [])
    monkeypatch.setattr(selected_rule, "publish_agent_stream_event", lambda *a, **k: None)

    registry = WorkflowMonitor()
    root = registry.start("NATIVE_RUN")
    token = active_workflow_callback.set(WorkflowCallbacks(registry, root))
    try:
        result = selected_rule.run_selected_rule_preparation(_FixtureApi(), "prep-run-1", model=_FixtureModel())
        assert result["state"] == "SUCCEEDED"
    finally:
        active_workflow_callback.reset(token)

    roles = [node["role"] for node in registry.snapshot()["nodes"]]
    assert "RULE_PREPARATION_AGENT" in roles
