"""Graphify dispatch context isolation and read-only tool contracts."""
from types import SimpleNamespace

import pytest

from tools.common.capabilities.platform import graphify_index as index
from tools.common.capabilities.platform import repository_sandbox as sandbox
from tools.common.graphify_graph import code as graph


def receipt(pin):
    return index.GraphifyIndexReceipt(index.graphify_identity((pin,), multi=False), False)


def test_nested_dispatch_restores_receipt_and_backend_on_exception():
    one, two = receipt("one"), receipt("two")
    first, second = object(), object()
    assert index.current_graphify_index() is None
    with index.activate_graphify_index(one, first, sandbox.SINGLE_REPOSITORY_LAYOUT) as outer:
        with pytest.raises(RuntimeError):
            with index.activate_graphify_index(two, second, sandbox.SINGLE_REPOSITORY_LAYOUT):
                assert index.current_graphify_index() == two
                raise RuntimeError("failed child")
        assert index.current_graphify_index() == one
        assert sandbox.current_repository_backend() is outer
    assert index.current_graphify_index() is None
    assert sandbox.current_repository_backend() is None


def test_graph_query_cannot_choose_another_index():
    commands = []

    def execute(command, **kwargs):
        commands.append(command)
        return SimpleNamespace(exit_code=4, output="No matching nodes")

    active = receipt("one")
    with index.activate_graphify_index(active, SimpleNamespace(execute=execute), sandbox.SINGLE_REPOSITORY_LAYOUT):
        text = graph.search_code_graph.invoke({"name_pattern": "consent"})
        assert "Graphify status: NO_MATCH" in text
        assert active.identity.graph_path in commands[0]
        assert graph.trace_call_path.invoke({"function_name": "consent"}).startswith("Resolve exact")
    assert len(commands) == 1


def test_graphify_trace_preserves_partial_coverage(monkeypatch):
    active = receipt("pin")
    monkeypatch.setattr(graph, "trace_graphify", lambda *a, **kw: {
        "status": "CANDIDATES", "callers": ["api.py:run"], "callees": ["sdk.py:invoke"], "truncated": True,
    })
    with index.activate_graphify_index(active, SimpleNamespace(), sandbox.SINGLE_REPOSITORY_LAYOUT):
        output = graph.trace_call_path.invoke({"function_name": "app.py:predict", "direction": "inbound"})
    assert 'Graphify trace: {"status": "CANDIDATES"' in output
    assert "api.py:run" in output and "sdk.py:invoke" not in output
    assert "[truncated; narrow the trace]" in output


def test_batch_graph_uses_same_snapshot_cache_as_single_and_isolated_dispatches():
    calls = []

    def execute(command, **kwargs):
        calls.append(command)
        return SimpleNamespace(exit_code=4, output="No matching nodes")

    backend = SimpleNamespace(execute=execute)
    with index.activate_graphify_index(receipt("one"), backend, sandbox.SINGLE_REPOSITORY_LAYOUT):
        single = graph.search_code_graph.invoke({"name_pattern": "consent"})
        batch = graph.search_code_graph_batch.invoke({"queries": [
            {"name_pattern": "consent"}, {"name_pattern": "consent"},
        ]})
        assert batch.count(single) == 2
        assert len(calls) == 1
    with index.activate_graphify_index(receipt("two"), backend, sandbox.SINGLE_REPOSITORY_LAYOUT):
        graph.search_code_graph.invoke({"name_pattern": "consent"})
    assert len(calls) == 2


def test_batch_source_deduplicates_ranges_and_blocks_reserved_paths():
    reads = []

    def read(path, offset, limit):
        reads.append((path, offset, limit))
        return SimpleNamespace(error=None, file_data={"content": "candidate source"})

    backend = SimpleNamespace(read=read)
    target = {"path": "src/service.py", "start_line": 3, "end_line": 5}
    with index.activate_graphify_index(None, backend, sandbox.SINGLE_REPOSITORY_LAYOUT):
        batch = graph.read_source_ranges_batch.invoke({"ranges": [
            target, target, {**target, "path": "../outside"},
            {**target, "path": "/.lcsp/agent/private"},
        ]})
        assert batch.count("candidate source") == 2
        assert batch.count(graph._UNAVAILABLE) == 2
        assert reads == [("/workspace/repository/src/service.py", 2, 3)]


@pytest.mark.asyncio
async def test_native_toolnode_streams_child_event_before_checkpointing_batch():
    import asyncio

    from langchain_core.messages import AIMessage
    from langchain_core.tools import tool
    from langgraph.checkpoint.memory import InMemorySaver
    from langgraph.config import get_stream_writer
    from langgraph.graph import START, END, MessagesState, StateGraph
    from langgraph.prebuilt import ToolNode

    waiting = asyncio.Event()
    release = asyncio.Event()
    received = []

    @tool
    async def fast() -> str:
        """Emit a candidate report while the other task is still running."""
        await waiting.wait()
        get_stream_writer()("candidate-ready")
        return "fast report"

    @tool
    async def slow() -> str:
        """Wait for release from the stream observer."""
        waiting.set()
        await release.wait()
        return "slow report"

    def reconcile(state):
        received.extend(message.content for message in state["messages"][1:])
        return {}

    builder = StateGraph(MessagesState)
    builder.add_node("tools", ToolNode([fast, slow]))
    builder.add_node("reconcile", reconcile)
    builder.add_edge(START, "tools")
    builder.add_edge("tools", "reconcile")
    builder.add_edge("reconcile", END)
    agent = builder.compile(checkpointer=InMemorySaver())
    config = {"configurable": {"thread_id": "native-tool-batch"}}
    message = AIMessage(content="", tool_calls=[
        {"name": name, "args": {}, "id": name} for name in ("fast", "slow")
    ])
    saw_candidate = False
    async with asyncio.timeout(5):
        async for mode, event in agent.astream(
            {"messages": [message]}, config, stream_mode=["custom", "updates"]
        ):
            if mode == "custom" and event == "candidate-ready":
                saw_candidate = True
                assert received == []
                snapshot = await agent.aget_state(config)
                assert len(snapshot.values["messages"]) == 1
                release.set()
    assert saw_candidate
    assert received == ["fast report", "slow report"]
    assert not (await agent.aget_state(config)).next


@pytest.mark.asyncio
async def test_concurrent_researchers_share_one_pinned_query():
    import asyncio
    import threading

    entered = threading.Event()
    release = threading.Event()
    calls = []

    def execute(command, **kwargs):
        calls.append(command)
        entered.set()
        assert release.wait(3)
        return SimpleNamespace(exit_code=4, output="No matching nodes")

    backend = SimpleNamespace(execute=execute)
    with index.activate_graphify_index(receipt("shared"), backend, sandbox.SINGLE_REPOSITORY_LAYOUT):
        async def search():
            return await asyncio.to_thread(graph.search_code_graph.invoke, {"name_pattern": "consent"})

        first = asyncio.create_task(search())
        assert await asyncio.to_thread(entered.wait, 3)
        second = asyncio.create_task(search())
        release.set()
        assert (await first) == (await second)
    assert len(calls) == 1


@pytest.mark.parametrize("tool_name, field, items", [
    ("search_code_graph_batch", "queries", [{"name_pattern": value} for value in [f"candidate-{number:02d}" for number in range(12)]]),
    ("trace_call_paths_batch", "targets", [{"function_name": f"{value}.py:run"} for value in [f"candidate-{number:02d}" for number in range(12)]]),
    ("read_source_ranges_batch", "ranges", [{"path": f"{value}.py", "start_line": 1, "end_line": 1}
                                          for value in [f"candidate-{number:02d}" for number in range(12)]]),
])
def test_batch_starts_independent_reads_before_waiting_for_any(tool_name, field, items, monkeypatch):
    from threading import Barrier

    active = receipt("parallel")
    overlap = Barrier(2)

    def synchronize():
        assert index.current_graphify_index() == active
        overlap.wait(timeout=2)

    def query(_backend, _receipt, question):
        synchronize()
        return SimpleNamespace(status="CANDIDATES", text=question, truncated=False)

    def trace(_backend, _receipt, path, *_args, **_kwargs):
        synchronize()
        return {"status": "CANDIDATES", "callers": [path], "callees": [], "truncated": False}

    def read(path, **_kwargs):
        synchronize()
        return SimpleNamespace(error=None, file_data={"content": path})

    monkeypatch.setattr(graph, "query_graphify", query)
    monkeypatch.setattr(graph, "trace_graphify", trace)
    with index.activate_graphify_index(active, SimpleNamespace(read=read), sandbox.SINGLE_REPOSITORY_LAYOUT):
        output = getattr(graph, tool_name).invoke({field: items})
    positions = [output.index(f"candidate-{number:02d}") for number in range(12)]
    assert positions == sorted(positions)


def test_search_code_text_scopes_to_bounded_relative_path_and_blocks_reserved_paths():
    grep_calls = []

    def grep(pattern, path=None, glob=None, *, max_count=None):
        grep_calls.append((pattern, path, glob, max_count))
        return SimpleNamespace(
            error=None,
            matches=[{"path": "/workspace/repository/facefusion/jobs/job_manager.py", "line": 12}],
            truncated=False,
        )

    backend = SimpleNamespace(grep=grep)
    with index.activate_graphify_index(None, backend, sandbox.SINGLE_REPOSITORY_LAYOUT):
        scoped = graph.search_code_text.invoke({"pattern": "delete_job", "path": "facefusion/jobs", "limit": 5})
        assert "facefusion/jobs/job_manager.py" in scoped
        blocked_traversal = graph.search_code_text.invoke({"pattern": "delete_job", "path": "../outside"})
        blocked_reserved = graph.search_code_text.invoke({"pattern": "delete_job", "path": "/.lcsp/agent"})
        assert blocked_traversal == graph._UNAVAILABLE
        assert blocked_reserved == graph._UNAVAILABLE
    assert grep_calls == [("delete_job", "/workspace/repository/facefusion/jobs", None, 5)]


def test_mixed_source_search_defers_test_noise_with_explicit_coverage_warning():
    # Test-only and explicitly scoped searches must still surface their evidence.
    matches = [{"path": "/workspace/repository/api/tests/test_handler.py", "line": 3}]
    backend = SimpleNamespace(grep=lambda *a, **kw: SimpleNamespace(matches=matches, truncated=False, error=None))
    with index.activate_graphify_index(None, backend, sandbox.SINGLE_REPOSITORY_LAYOUT):
        assert "test_handler.py" in graph.search_code_text.invoke({"pattern": "handler", "path": "api/tests"})
        assert "test_handler.py" in graph.search_code_text.invoke({"pattern": "handler"})
        matches.append({"path": "/workspace/repository/api/handler.py", "line": 12})
        # A module-wide search can still contain test subtrees.
        output = graph.search_code_text.invoke({"pattern": "handler", "path": "/api"})
        assert "api/handler.py" in output and "test_handler.py" not in output
        assert "[truncated" in output and "test" in output
