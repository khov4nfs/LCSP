"""Graphify retrieval contract and real-shell cache verification tests."""
import shlex
import fcntl
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from tools.common.capabilities.platform import graphify_index, graphify_retrieval, graphify_runtime


@pytest.fixture
def prepared(tmp_path, monkeypatch):
    monkeypatch.setattr(graphify_runtime, "RUNTIME_ROOT", str(tmp_path / "runtime"))
    identity = graphify_runtime.graphify_identity(("pin",), multi=False)
    path = Path(identity.graph_path)
    path.parent.mkdir(parents=True)
    path.write_text('{"nodes":[],"links":[]}')
    Path(identity.output_dir).parent.joinpath(".index.lock").touch()
    receipt = Path(identity.output_dir, "lcsp-graph.sha256")
    receipt.write_bytes(subprocess.check_output(["sha256sum", str(path)]))
    return graphify_index.GraphifyIndexReceipt(identity, reused=True)


def shell_backend(command, *, timeout):
    proc = subprocess.run(["bash", "-c", command], capture_output=True, text=True,
                          timeout=timeout or None, check=False)  # 0 means no limit, as in the sandbox
    return SimpleNamespace(exit_code=proc.returncode, output=proc.stdout + proc.stderr)


@pytest.mark.parametrize("code,expected", [(0, "CANDIDATES"), (3, "AMBIGUOUS"), (4, "NO_MATCH"), (1, "UNAVAILABLE")])
def test_query_classifies_engine_exit(prepared, monkeypatch, code, expected):
    monkeypatch.setattr(graphify_retrieval, "graphify_query_command", lambda *a, **kw: f"echo candidate; exit {code}")
    result = graphify_retrieval.query_graphify(SimpleNamespace(execute=shell_backend), prepared, "review")
    assert result.status == expected
    assert result.text == ("candidate" if code in (0, 3) else "")


def test_corrupt_graph_never_reaches_query(prepared, monkeypatch):
    Path(prepared.identity.graph_path).write_text("corrupt")
    marker = Path(prepared.identity.output_dir, "called")
    monkeypatch.setattr(graphify_retrieval, "graphify_query_command", lambda *a, **kw: f"touch {shlex.quote(str(marker))}")
    assert graphify_retrieval.query_graphify(SimpleNamespace(execute=shell_backend), prepared, "review").status == "UNAVAILABLE"
    assert not marker.exists()


def test_missing_receipt_fails_closed(prepared):
    Path(prepared.identity.output_dir, "lcsp-graph.sha256").unlink()
    assert graphify_retrieval.query_graphify(SimpleNamespace(execute=shell_backend), prepared, "review").status == "UNAVAILABLE"


def test_query_falls_back_immediately_while_writer_holds_lock(prepared, monkeypatch):
    # Even a previously published graph must not be read or waited on while
    # another process holds the cache writer lock.
    lock_path = Path(prepared.identity.output_dir).parent / ".index.lock"
    monkeypatch.setattr(graphify_retrieval, "graphify_query_command", lambda *a, **kw: "echo candidate")
    backend = SimpleNamespace(execute=lambda command, **_: shell_backend(command, timeout=2))
    with lock_path.open("r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert graphify_retrieval.query_graphify(backend, prepared, "review").status == "UNAVAILABLE"
    assert graphify_retrieval.query_graphify(backend, prepared, "review").status == "CANDIDATES"


def test_missing_backend(prepared):
    assert graphify_retrieval.query_graphify(object(), prepared, "review").status == "UNAVAILABLE"


def test_large_result_is_bounded(prepared):
    backend = SimpleNamespace(execute=lambda *a, **kw: SimpleNamespace(exit_code=0, output="a" * 13000))
    result = graphify_retrieval.query_graphify(backend, prepared, "review")
    assert result.truncated and len(result.text) == 12000


def test_invalid_query_never_executes(prepared):
    backend = SimpleNamespace(execute=lambda *a, **kw: pytest.fail("unexpected execute"))
    with pytest.raises(ValueError):
        graphify_retrieval.query_graphify(backend, prepared, "--graph /other.json")


def test_structured_trace_runs_projection_against_verified_cache(prepared, monkeypatch):
    import json
    import sys

    graph = Path(prepared.identity.graph_path)
    graph.write_text(json.dumps({"nodes": [{"id": "a", "source_file": "a.py", "label": "run()"},
                                           {"id": "b", "source_file": "b.py", "label": "predict()"}],
                                 "links": [{"source": "a", "target": "b", "relation": "calls"}]}))
    Path(prepared.identity.output_dir, "lcsp-graph.sha256").write_bytes(subprocess.check_output(["sha256sum", str(graph)]))
    script = Path(graphify_retrieval.__file__).with_name("graphify_trace.py")

    def execute(command, *, timeout):
        command = command.replace("python3 -I /app/deepagents/tools/common/capabilities/platform/graphify_trace.py",
                                  shlex.join([sys.executable, "-I", str(script)]))
        return shell_backend(command, timeout=timeout)

    result = graphify_retrieval.trace_graphify(SimpleNamespace(execute=execute), prepared, "b.py", "predict")
    assert result == {"status": "CANDIDATES", "callers": ["a.py:run"], "callees": [], "truncated": False}
    graph.write_text("corrupt")
    assert graphify_retrieval.trace_graphify(SimpleNamespace(execute=execute), prepared, "b.py", "predict") is None


def test_structured_trace_rejects_path_before_execution(prepared):
    backend = SimpleNamespace(execute=lambda *a, **kw: pytest.fail("unexpected execute"))
    with pytest.raises(ValueError):
        graphify_retrieval.trace_graphify(backend, prepared, "../secret.py", "predict")


def test_structured_trace_rejects_malformed_result(prepared):
    backend = SimpleNamespace(execute=lambda *a, **kw: SimpleNamespace(exit_code=0, output='{"status":"CANDIDATES","truncated":false,"callers":[1],"callees":[]}'))
    assert graphify_retrieval.trace_graphify(backend, prepared, "b.py", "predict") is None


def test_trace_batch_keeps_valid_coordinates_when_another_is_rejected(prepared):
    commands = []

    def execute(command, *, timeout):
        commands.append(command)
        return SimpleNamespace(exit_code=0, output='[{"status":"NO_MATCH","truncated":false,"callers":[],"callees":[]}]')

    traces = graphify_retrieval.trace_graphify_batch(
        SimpleNamespace(execute=execute), prepared, [("../secret.py", "predict"), ("b.py", "predict")], depth=2, limit=3,
    )
    assert traces == [None, {"status": "NO_MATCH", "truncated": False, "callers": [], "callees": []}]
    assert len(commands) == 1
    assert "../secret.py" not in commands[0]


def test_graph_timeout_falls_back_for_search_and_trace(prepared):
    limits = []

    def execute(command, *, timeout):
        limits.append(timeout)
        raise subprocess.TimeoutExpired(command, timeout)

    backend = SimpleNamespace(execute=execute)
    assert graphify_retrieval.query_graphify(backend, prepared, "symbol").status == "UNAVAILABLE"
    assert graphify_retrieval.trace_graphify(backend, prepared, "a.py", "run") is None
    assert all(limit > 0 for limit in limits)
