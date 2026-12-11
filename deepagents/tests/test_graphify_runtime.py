"""Deterministic Graphify command contract tests; no upstream installation required."""
import shlex

import pytest

from tools.common.capabilities.platform.graphify_runtime import (
    GRAPHIFY_BINARY,
    GraphifyIndexIdentity,
    graphify_extract_command,
    graphify_identity,
    graphify_query_command,
)


def test_identity_is_stable_and_changes_with_pin_or_order():
    first = graphify_identity(("a", "b"), multi=True)
    assert first == graphify_identity(("a", "b"), multi=True)
    assert first != graphify_identity(("a", "c"), multi=True)
    assert first != graphify_identity(("b", "a"), multi=True)
    assert graphify_identity(("a",), multi=False) != first


@pytest.mark.parametrize("markers,multi", [((), False), (("",), False), (("a",), True), (("a", "b"), False)])
def test_missing_or_mismatched_pins_fail_closed(markers, multi):
    with pytest.raises(ValueError):
        graphify_identity(markers, multi=multi)


@pytest.mark.parametrize("multi,root", [(False, "/workspace/repository"), (True, "/workspace/repositories")])
def test_extraction_is_offline_unbounded_and_outside_source(multi, root):
    identity = graphify_identity(("a", "b") if multi else ("a",), multi=multi)
    argv = shlex.split(graphify_extract_command(identity).split(" && ", 1)[1])
    assert argv[:2] == ["env", "-i"]
    assert "GRAPHIFY_BACKEND=none" in argv
    # Indexing time grows with the repository, so no time limit wraps it.
    assert "timeout" not in argv
    assert argv[argv.index(GRAPHIFY_BINARY) + 1:] == [
        "extract", root, "--out", identity.output_dir, "--code-only", "--no-dedup", "--no-cluster", "--max-workers", "2",
    ]
    assert identity.graph_path == identity.output_dir + "/graphify-out/graph.json"
    assert identity.output_dir.startswith("/workspace/runtime/graphify/")


def test_query_keeps_shell_metacharacters_as_one_literal_argument():
    identity = graphify_identity(("a",), multi=False)
    question = "auth'; $(touch /tmp/unwanted); --graph /other.json"
    argv = shlex.split(graphify_query_command(identity, question).split(" && ", 1)[1])
    assert argv[:2] == ["env", "-i"]
    assert "GRAPHIFY_QUERY_LOG_DISABLE=1" in argv
    assert "timeout" not in argv
    assert argv[argv.index(GRAPHIFY_BINARY) + 1:] == [
        "query", question, "--graph", identity.graph_path, "--budget", "2000", "--depth", "2",
    ]


@pytest.mark.parametrize("question", ["", "--dfs", "a\nb", "a" * 2001])
def test_invalid_question_rejected(question):
    with pytest.raises(ValueError):
        graphify_query_command(graphify_identity(("a",), multi=False), question)


@pytest.mark.parametrize("depth", [0, 7, True, 2.5])
def test_invalid_depth_rejected(depth):
    with pytest.raises(ValueError):
        graphify_query_command(graphify_identity(("a",), multi=False), "auth", depth=depth)


def test_path_injection_rejected():
    with pytest.raises(ValueError):
        graphify_extract_command(GraphifyIndexIdentity("../../etc", False))
