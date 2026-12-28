"""Offline probe: can native ``task`` recurse through a lazily self-referencing subagent? (LCSP-442)"""

import threading
import time
from typing import Any

import pytest
from deepagents.backends import StateBackend
from deepagents.middleware.subagents import SubAgentMiddleware
from langchain.agents import create_agent
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import RunnableLambda
from langchain_core.tools import tool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command, interrupt
from pydantic import Field

from evals.timing_recorder import TimingRecorder


class TreeModel(BaseChatModel):
    """Stateless scripted model: the task text ``<node>:<depth>`` decides the turn, so it is thread-safe."""

    turns: list[str] = Field(default_factory=list)
    fanout: int = 2

    @property
    def _llm_type(self) -> str:
        return "offline-recursive-task-probe"

    def bind_tools(self, tools: Any, **kwargs: Any) -> "TreeModel":
        return self

    def _generate(self, messages: list[Any], **kwargs: Any) -> ChatResult:
        node, depth = next(m.content for m in messages if isinstance(m, HumanMessage)).split(":")
        results = [m.content for m in messages if isinstance(m, ToolMessage)]
        self.turns.append(f"{node}/{len(results)}")
        if results:
            reply = AIMessage(content=f"{node}({','.join(results)})")
        elif int(depth):
            reply = AIMessage(content="", tool_calls=[
                {"name": "task", "id": f"{node}.{i}",
                 "args": {"description": f"{node}.{i}:{int(depth) - 1}", "subagent_type": "researcher"}}
                for i in range(self.fanout)
            ])
        else:
            reply = AIMessage(content="", tool_calls=[{"name": "probe", "id": f"{node}.p", "args": {"node": node}}])
        return ChatResult(generations=[ChatGeneration(message=reply)])


class Probe:
    """Leaf tool that counts executions and peak overlap, and can pause one leaf."""

    def __init__(self, pause_at: str | None = None) -> None:
        self.pause_at = pause_at
        self.runs: list[str] = []
        self.running = self.peak = 0
        self.lock = threading.Lock()

        @tool("probe")
        def probe(node: str) -> str:
            """Visit a leaf after delegation and return its node identifier."""
            self.runs.append(node)
            if node == self.pause_at:
                interrupt({"controlRequestId": "stop-1"})
            with self.lock:
                self.running += 1
                self.peak = max(self.peak, self.running)
            time.sleep(0.05)
            with self.lock:
                self.running -= 1
            return node

        self.tool = probe


def _recursive_agent(model: TreeModel, probe: Probe, checkpointer: Any = None):
    graph: dict[str, Any] = {}

    def spec() -> dict[str, Any]:
        # RunnableLambda defers the self-reference until a task call actually runs.
        return {"name": "researcher", "description": "Recursive read-only researcher.",
                "runnable": RunnableLambda(lambda state, config: graph["child"].invoke(state, config))}

    def build(name: str, checkpointer: Any = None):
        # Only the root owns persistence. Pass each graph identity explicitly.
        return create_agent(model, [probe.tool], middleware=[
            SubAgentMiddleware(backend=StateBackend(), subagents=[spec()])], name=name, checkpointer=checkpointer)

    graph["child"] = build(name="researcher")
    return build(name="root", checkpointer=checkpointer)


def _run(agent: Any, task: str, **config: Any):
    return agent.invoke({"messages": [HumanMessage(content=task)]}, {"recursion_limit": 100, **config})


@pytest.mark.parametrize("depth", [1, 3])
def test_native_task_recurses_to_any_depth(depth: int) -> None:
    probe = Probe()
    result = _run(_recursive_agent(TreeModel(), probe), f"r:{depth}")

    assert len(probe.runs) == 2**depth
    assert result["messages"][-1].content.startswith("r(r.0")


def test_max_concurrency_limits_each_graph_not_the_whole_tree() -> None:
    probe = Probe()
    recorder = TimingRecorder()
    _run(_recursive_agent(TreeModel(fanout=3), probe), "r:2", max_concurrency=3, callbacks=[recorder])

    assert len(probe.runs) == 9
    assert probe.peak > 3

    report = recorder.report()
    spans = {span["id"]: span for span in report["spans"]}
    assert report["totals"]["TOOL:task"]["count"] == 12
    assert report["totals"]["TOOL:probe"]["count"] == 9
    assert all(span["status"] == "OK" for span in spans.values())
    assert {s["agent"] for s in spans.values() if s["name"] == "probe"} == {"researcher"}
    # Every delegated call hangs under the task call that spawned it.
    assert all(spans[s["parentId"]]["name"] == "task" for s in spans.values() if s["name"] == "probe" and s["parentId"])
    assert sum(s["parentId"] is None for s in spans.values() if s["name"] == "task") == 3


def test_waiting_parents_do_not_deadlock_at_concurrency_one() -> None:
    probe = Probe()
    _run(_recursive_agent(TreeModel(), probe), "r:3", max_concurrency=1)

    assert len(probe.runs) == 8


def test_interrupt_in_a_grandchild_resumes_without_repeating_finished_work() -> None:
    model = TreeModel()
    probe = Probe(pause_at="r.1.0")
    agent = _recursive_agent(model, probe, InMemorySaver())
    config = {"configurable": {"thread_id": "t1"}}

    paused = _run(agent, "r:2", **config)
    assert [item.value for item in paused["__interrupt__"]] == [{"controlRequestId": "stop-1"}]
    turns_before = list(model.turns)

    probe.pause_at = None
    done = agent.invoke(Command(resume=True), {"recursion_limit": 100, **config})

    assert "__interrupt__" not in done
    # No model turn that completed before the pause is invoked again.
    assert not set(turns_before) & set(model.turns[len(turns_before):])
    assert sorted(probe.runs) == ["r.0.0", "r.0.1", "r.1.0", "r.1.0", "r.1.1"]
