from uuid import uuid4

from orchestration.workflow_monitor import WorkflowCallbacks, WorkflowMonitor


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
