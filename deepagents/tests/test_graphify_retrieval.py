"""Graphify retrieval contract and real-shell cache verification tests."""
import shlex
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
                          timeout=timeout, check=False)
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
