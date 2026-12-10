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
