"""Regression fixtures for graph-based code impact over an old and a new Graphify export."""
import copy
import json
from pathlib import Path

import pytest

from tools.common.capabilities.platform.graphify_impact import (
    ChangedFile,
    analyze_impact,
    expand_dependencies,
    map_changed_files_to_nodes,
)

FIXTURES = Path(__file__).parent / "fixtures" / "graphify_impact"
RESOLVED, UNRESOLVED = "RESOLVED", "UNRESOLVED"


def load(name):
    return json.loads((FIXTURES / name / "graph.json").read_text(encoding="utf-8"))


@pytest.fixture()
def old_graph():
    return load("old")


@pytest.fixture()
def new_graph():
    return load("new")


def paths(result, key="affectedFiles"):
    return [entry["path"] for entry in result[key]]


def modified(path, *ranges, old_ranges=None, **kwargs):
    return ChangedFile(path=path, status="MODIFIED", old_path=None, ranges=tuple(ranges),
                       old_ranges=tuple(ranges if old_ranges is None else old_ranges), **kwargs)


def test_modified_function_reaches_old_callers_and_both_side_callees(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("app/service.py", (6, 2))])
    assert result["status"] == RESOLVED
    assert result["truncated"] is False
    assert result["unresolvedFiles"] == []
    # Callers (old graph): api, cli. Old-only callee: legacy. New-only callee: newdep. Importer: consumer.
    assert paths(result) == [
        "app/api.py", "app/cli.py", "app/consumer.py", "app/legacy.py", "app/newdep.py", "app/service.py", "app/util.py",
    ]


def test_new_call_path_exists_only_in_new_graph(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("app/service.py", (6, 2))])
    assert "app/newdep.py" in paths(result)
    assert "app/newdep.py" not in paths(analyze_impact(old_graph, old_graph, [modified("app/service.py", (6, 2))]))


def test_deleted_dependency_exists_only_in_old_graph(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("app/service.py", (6, 2))])
    assert "app/legacy.py" in paths(result)
    assert "app/legacy.py" not in paths(analyze_impact(new_graph, new_graph, [modified("app/service.py", (6, 2))]))


def test_ranges_limit_the_changed_nodes_to_the_overlapping_function(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("app/service.py", (34, 2), old_ranges=((30, 2),))])
    assert result["status"] == RESOLVED
    # helper() only calls fmt(); compute() and its callers are untouched. The importer still sees the changed module.
    assert paths(result) == ["app/consumer.py", "app/service.py", "app/util.py"]


def test_old_ranges_map_old_side_lines_even_when_new_ranges_miss_the_node(old_graph, new_graph):
    # New-side lines (6) hit compute() in the new graph; the old side deleted lines inside helper() only.
    result = analyze_impact(old_graph, new_graph, [modified("app/service.py", (34, 1), old_ranges=((31, 1),))])
    assert "app/api.py" not in paths(result)
    only_old = analyze_impact(old_graph, new_graph, [modified("app/service.py", (40, 1), old_ranges=((6, 1),))])
    assert "app/legacy.py" in paths(only_old)


def test_pure_insertion_range_touches_the_enclosing_function(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("app/service.py", (7, 3), old_ranges=((6, 0),))])
    assert "app/api.py" in paths(result)


def test_added_file_without_edges_is_affected(old_graph, new_graph):
    added = ChangedFile(path="app/added.py", status="ADDED", old_path=None, ranges=())
    result = analyze_impact(old_graph, new_graph, [added])
    assert result == {
        "status": RESOLVED, "affectedFiles": [{"path": "app/added.py"}], "unresolvedFiles": [],
        "truncated": False, "digest": result["digest"],
    }
    assert result["digest"].startswith("sha256:")


def test_deleted_file_reaches_its_old_callers(old_graph, new_graph):
    removed = ChangedFile(path="app/legacy.py", status="REMOVED", old_path=None, ranges=())
    result = analyze_impact(old_graph, new_graph, [removed])
    assert result["status"] == RESOLVED
    assert paths(result) == ["app/api.py", "app/cli.py", "app/legacy.py", "app/service.py"]


def test_renamed_file_reports_old_and_new_paths(old_graph, new_graph):
    renamed = ChangedFile(path="app/legacy2.py", status="RENAMED", old_path="app/legacy.py", ranges=())
    result = analyze_impact(old_graph, new_graph, [renamed])
    assert result["status"] == RESOLVED
    assert {"app/legacy.py", "app/legacy2.py", "app/service.py"} <= set(paths(result))


def test_changed_code_file_without_nodes_is_unresolved(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("app/broken.py")])
    assert result["status"] == UNRESOLVED
    assert [entry["path"] for entry in result["unresolvedFiles"]] == ["app/broken.py"]
    assert result["unresolvedFiles"][0]["reason"]
    assert "app/broken.py" not in paths(result)


def test_non_code_files_are_not_graph_candidates(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("docs/README.md")])
    assert result["status"] == RESOLVED
    assert result["affectedFiles"] == [] and result["unresolvedFiles"] == []


@pytest.mark.parametrize("path", ["legacy/report.cob", "db/migrate.sql", "scripts/deploy.sh", "views/page.vue", "Makefile"])
def test_changed_file_in_an_uncovered_language_is_unresolved(old_graph, new_graph, path):
    result = analyze_impact(old_graph, new_graph, [modified(path)])
    assert result["status"] == UNRESOLVED
    assert [entry["path"] for entry in result["unresolvedFiles"]] == [path]
    assert "language" in result["unresolvedFiles"][0]["reason"]


def test_renaming_documentation_to_uncovered_language_is_unresolved(old_graph, new_graph):
    renamed = ChangedFile(path="scripts/run.sh", status="RENAMED", old_path="docs/run.md")
    result = analyze_impact(old_graph, new_graph, [renamed])
    assert result["status"] == UNRESOLVED


@pytest.mark.parametrize("path", ["docs/guide.mdx", "assets/logo.png", "docs/spec.pdf", "NOTES.txt"])
def test_documentation_and_media_stay_outside_the_graph(old_graph, new_graph, path):
    result = analyze_impact(old_graph, new_graph, [modified(path)])
    assert result["status"] == RESOLVED
    assert result["unresolvedFiles"] == []


def test_indirect_call_target_is_unresolved(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("app/plugin.py", (3, 1))])
    assert result["status"] == UNRESOLVED
    assert [entry["path"] for entry in result["unresolvedFiles"]] == ["app/plugin.py"]
    assert "indirect" in result["unresolvedFiles"][0]["reason"]
    # The changed file and its callers stay reported as candidates: unresolved only widens, never narrows.
    assert {"app/plugin.py", "app/loader.py"} <= set(paths(result))


def test_unresolved_dispatch_marker_is_unresolved(old_graph, new_graph):
    marked = copy.deepcopy(new_graph)
    next(node for node in marked["nodes"] if node["id"] == "service_helper")["unresolved_dispatch"] = True
    result = analyze_impact(old_graph, marked, [modified("app/service.py", (34, 1), old_ranges=((30, 1),))])
    assert result["status"] == UNRESOLVED
    assert "dispatch" in result["unresolvedFiles"][0]["reason"]


def test_depth_exceeded_is_truncated_and_unresolved(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("app/service.py", (6, 2))], depth=1)
    assert result["truncated"] is True
    assert result["status"] == UNRESOLVED
    assert "app/cli.py" not in paths(result)
    assert "app/api.py" in paths(result)


def test_limit_exceeded_is_truncated_and_unresolved(old_graph, new_graph):
    result = analyze_impact(old_graph, new_graph, [modified("app/service.py", (6, 2))], limit=1)
    assert result["truncated"] is True
    assert result["status"] == UNRESOLVED


@pytest.mark.parametrize("which", ["old", "new"])
@pytest.mark.parametrize("broken", [None, {}, {"nodes": [], "links": []}, {"nodes": "x", "links": []}])
def test_missing_or_empty_graph_is_unresolved(old_graph, new_graph, which, broken):
    args = (broken, new_graph) if which == "old" else (old_graph, broken)
    result = analyze_impact(*args, [modified("app/service.py", (6, 2))])
    assert result["status"] == UNRESOLVED
    assert result["truncated"] is False
    assert [entry["path"] for entry in result["unresolvedFiles"]] == ["app/service.py"]
    assert which in result["unresolvedFiles"][0]["reason"]
    assert result["digest"].startswith("sha256:")


def test_output_is_deterministic_and_digest_covers_inputs(old_graph, new_graph):
    files = [modified("app/service.py", (6, 2)), ChangedFile(path="app/added.py", status="ADDED", old_path=None, ranges=())]
    first = analyze_impact(old_graph, new_graph, files)
    assert analyze_impact(copy.deepcopy(old_graph), copy.deepcopy(new_graph), files) == first
    assert analyze_impact(old_graph, new_graph, list(reversed(files))) == first
    assert paths(first) == sorted(paths(first))
    assert analyze_impact(old_graph, new_graph, files[:1])["digest"] != first["digest"]
    changed = copy.deepcopy(new_graph)
    changed["nodes"].append({"id": "x", "label": "x()", "source_file": "app/x.py", "source_location": "L1"})
    assert analyze_impact(old_graph, changed, files)["digest"] != first["digest"]
    receipts = analyze_impact(old_graph, new_graph, files, old_graph_hash="a" * 64, new_graph_hash="b" * 64)
    other = analyze_impact(old_graph, new_graph, files, old_graph_hash="c" * 64, new_graph_hash="b" * 64)
    assert receipts["digest"] != other["digest"]
    assert receipts["digest"] != first["digest"]


def test_multi_repository_entries_carry_repository_keys():
    def node(key, file, label, loc="L1"):
        return {"id": key, "source_file": file, "label": label, "source_location": loc}

    graph = {"nodes": [node("a_file", "/workspace/repositories/alpha/src/a.py", "a.py"),
                       node("a_fn", "/workspace/repositories/alpha/src/a.py", "run()", "L3"),
                       node("b_fn", "beta/src/b.py", "serve()", "L3")],
             "links": [{"source": "b_fn", "target": "a_fn", "relation": "calls"}]}
    files = [ChangedFile(path="src/a.py", status="MODIFIED", old_path=None, ranges=((3, 1),), old_ranges=((3, 1),),
                         repository_key="alpha"),
             ChangedFile(path="src/gone.py", status="MODIFIED", old_path=None, ranges=(), repository_key="alpha")]
    result = analyze_impact(graph, graph, files)
    assert result["status"] == UNRESOLVED
    assert result["affectedFiles"] == [{"repositoryKey": "alpha", "path": "src/a.py"},
                                       {"repositoryKey": "beta", "path": "src/b.py"}]
    assert result["unresolvedFiles"] == [{"repositoryKey": "alpha", "path": "src/gone.py",
                                          "reason": result["unresolvedFiles"][0]["reason"]}]


def test_staged_api_exposes_changed_nodes_and_expansion(old_graph, new_graph):
    changed = map_changed_files_to_nodes(old_graph, new_graph, [modified("app/service.py", (6, 2))])
    assert "service_compute" in changed.old_ids and "service_compute" in changed.new_ids
    assert "service_helper" not in changed.old_ids
    expansion = expand_dependencies(old_graph, new_graph, changed)
    assert expansion.truncated is False
    assert {"api_handle", "cli_main", "legacy_audit"} <= expansion.old_ids
    assert {"api_handle", "newdep_fresh"} <= expansion.new_ids
