"""CodeImpactGraphBoundary: hydrate base and target, extract both graphs, analyse, post; failures post FAILED."""

from __future__ import annotations

import copy
import hashlib
import json
import re
import shlex
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from tools.common.capabilities.agent_runtime.boundary import RetryableAgentBoundaryError
from tools.common.capabilities.agent_runtime.invocation import invocation_boundary_manifest
from tools.common.capabilities.platform.api_client import WorkerCallbackError
from tools.common.capabilities.platform.graphify_impact import ChangedFile, analyze_impact
from tools.common.capabilities.platform.graphify_runtime import graphify_extract_paths_command
from tools.common.capabilities.platform.repository_snapshot_client import CodeImpactArchiveRequest
from tools.common.code_impact.boundary import (
    CODE_IMPACT_GRAPH_COMMAND,
    SIDE_ROOTS,
    CodeImpactGraphBoundary,
    InvalidImpactCommand,
    extraction_script,
    omits_code,
    read_command,
    relativize_graph,
)

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).parent / "fixtures" / "graphify_impact"
ANALYSIS_ID = "11111111-1111-4111-8111-111111111111"
BASE_SHA, TARGET_SHA = "a" * 40, "c" * 40


def load(name: str) -> dict:
    return json.loads((FIXTURES / name / "graph.json").read_text(encoding="utf-8"))


def absolute(graph: dict, root: str) -> dict:
    """Simulate a Graphify export that records absolute sandbox paths."""
    moved = copy.deepcopy(graph)
    for node in moved["nodes"]:
        node["source_file"] = f"{root}/{node['source_file']}"
    return moved


def command(**overrides) -> dict:
    message = {
        "analysisId": ANALYSIS_ID,
        "ownerId": "owner-1",
        "repositoryKey": "repo-1",
        "changeSetDigest": "sha256:" + "d" * 64,
        "sourcePathPrefix": None,
        "base": {"commitSha": BASE_SHA},
        "target": {"commitSha": TARGET_SHA},
        "files": [
            {"path": "app/service.py", "status": "MODIFIED", "oldPath": None, "ranges": [[6, 2]], "oldRanges": [[6, 2]]},
            {"path": "docs/readme.md", "status": "MODIFIED", "oldPath": None, "ranges": [], "oldRanges": []},
        ],
        # Envelope fields the outbox adds are ignored.
        "schemaVersion": "outbox.message.v1",
        "correlationId": "corr-1",
        "idempotencyKey": "key",
    }
    message.update(overrides)
    return message


class FakeSandbox:
    """Serves one graph per side after an extraction command naming that side's root."""

    def __init__(self, graphs: dict[str, dict], *, fail_extract: bool = False) -> None:
        self.files: dict[str, bytes] = {}
        self.graphs = graphs
        self.commands: list[str] = []
        self.fail_extract = fail_extract

    def execute(self, command: str, *, timeout: int | None = None):
        self.commands.append(command)
        if self.fail_extract:
            return SimpleNamespace(output="graphify crashed", exit_code=1)
        for side, root in SIDE_ROOTS.items():
            # Cache-enabled comparisons use the same physical path as Root.
            if f" extract {root} " in command or (
                " extract /workspace/repository " in command and f"/graphify/impact/{side} " in command
            ):
                content = json.dumps(self.graphs[side]).encode("utf-8")
                self.files[f"/workspace/runtime/graphify/impact/{side}/graphify-out/graph.json"] = content
                digest = hashlib.sha256(content).hexdigest()
                return SimpleNamespace(output=f"LCSP_GRAPHIFY_IMPACT_EXTRACTED {digest}\n", exit_code=0)
        return SimpleNamespace(output="unknown command", exit_code=1)

    def download_files(self, paths):
        return [SimpleNamespace(path=p, content=self.files.get(p), error=None if p in self.files else "missing")
                for p in paths]


class Harness:
    def __init__(self, sandbox: FakeSandbox, *, hydrate_error: Exception | None = None, coverage: dict | None = None,
                 analyzer=None) -> None:
        self.sandbox = sandbox
        self.api = MagicMock()
        self.api.post_code_impact_result.return_value = {"status": "RESOLVED"}
        self.hydrations: list[dict] = []
        self.threads: list[str] = []
        self.disposed: list[str] = []
        self.analyzer_calls: list[tuple] = []
        self.hydrate_error = hydrate_error
        self.coverage = coverage if coverage is not None else {"coverageLimited": False, "skippedEntries": []}
        real = analyzer or analyze_impact
        # Fake analysis-scoped archive endpoint: records each request and returns a marker per side.
        self.archives = MagicMock()
        self.archives.download_code_impact_archive.side_effect = lambda request: f"archive:{request.side}"
        self.downloaded: list[str] = []

        def analyzer_spy(old, new, files, **kwargs):
            self.analyzer_calls.append((old, new, files, kwargs))
            return real(old, new, files, **kwargs)

        def hydrate(backend, **kwargs):
            assert backend is sandbox
            self.hydrations.append(kwargs)
            if self.hydrate_error:
                raise self.hydrate_error
            # The real hydration calls the supplied download exactly once.
            self.downloaded.append(kwargs["download"]())
            return self.coverage(kwargs) if callable(self.coverage) else self.coverage

        def factory(thread_id):
            self.threads.append(thread_id)
            return sandbox

        self.boundary = CodeImpactGraphBoundary(
            SimpleNamespace(), api_client=self.api, sandbox_factory=factory,
            sandbox_disposer=self.disposed.append, hydrate=hydrate, analyzer=analyzer_spy,
            archive_client=self.archives,
        )

    def posted(self) -> tuple[str, dict]:
        assert self.api.post_code_impact_result.call_count == 1
        analysis_id, payload = self.api.post_code_impact_result.call_args.args
        return analysis_id, payload


def standard_graphs() -> dict[str, dict]:
    return {"base": absolute(load("old"), SIDE_ROOTS["base"]), "target": absolute(load("new"), SIDE_ROOTS["target"])}


def test_different_commit_comparisons_reuse_the_previous_target(tmp_path, monkeypatch):
    monkeypatch.setenv("LCSP_GRAPHIFY_CACHE_DIR", str(tmp_path / "cache"))

    def coverage_for_commit(kwargs):
        # Distinct source trees in this test correspond to distinct commit SHAs.
        digest = hashlib.sha256(kwargs["commit_sha"].encode()).hexdigest()
        return {"coverageLimited": False, "skippedEntries": [], "retainedTreeDigest": digest}

    def make_harness():
        return Harness(FakeSandbox({side: absolute(load(name), "/workspace/repository")
                                    for side, name in (("base", "old"), ("target", "new"))}), coverage=coverage_for_commit)

    first = make_harness()
    first.boundary.handle(command(), "corr-1")
    assert len(first.sandbox.commands) == 2
    assert first.posted()[1]["outcome"] == "COMPLETED"

    # Simulate a fresh sandbox with B now serving as BASE. The exact graph
    # produced for B as TARGET must be retained, while C needs extraction.
    second = make_harness()
    second.boundary.handle(command(base={"commitSha": TARGET_SHA}, target={"commitSha": "b" * 40}), "corr-2")
    assert len(second.hydrations) == 2
    assert len(second.sandbox.commands) == 1
    assert second.analyzer_calls[0][0] == first.analyzer_calls[0][1]
    assert second.posted()[1]["outcome"] == "COMPLETED"

    # Identical commit and source from a different owner must rebuild.
    foreign = make_harness()
    foreign.boundary.handle(command(ownerId="other-owner"), "corr-3")
    assert len(foreign.sandbox.commands) == 2


def test_handler_hydrates_both_roots_and_posts_the_analysis_of_both_graphs():
    harness = Harness(FakeSandbox(standard_graphs()))

    summary = harness.boundary.handle(command(), "corr-1")

    # Both revisions, each into its own directory, through the analysis-scoped archive endpoint; whole repository.
    assert [(h["repository_root"], h["archive_identity"], h["commit_sha"], h["source_path_prefix"])
            for h in harness.hydrations] == [
        (SIDE_ROOTS["base"], f"code-impact:{ANALYSIS_ID}:BASE", BASE_SHA, None),
        (SIDE_ROOTS["target"], f"code-impact:{ANALYSIS_ID}:TARGET", TARGET_SHA, None),
    ]
    assert SIDE_ROOTS["base"] != SIDE_ROOTS["target"]
    # Each side is requested by analysis, owner and side; the expected commit lets the client verify the delivery.
    assert [call.args[0] for call in harness.archives.download_code_impact_archive.call_args_list] == [
        CodeImpactArchiveRequest(ANALYSIS_ID, "owner-1", "BASE", BASE_SHA, "corr-1"),
        CodeImpactArchiveRequest(ANALYSIS_ID, "owner-1", "TARGET", TARGET_SHA, "corr-1"),
    ]
    assert harness.downloaded == ["archive:BASE", "archive:TARGET"]
    # One extraction per side with explicit source and output paths.
    assert len(harness.sandbox.commands) == 2
    assert f" extract {SIDE_ROOTS['base']} --out /workspace/runtime/graphify/impact/base " in harness.sandbox.commands[0]
    assert f" extract {SIDE_ROOTS['target']} --out /workspace/runtime/graphify/impact/target " in harness.sandbox.commands[1]
    # analyze_impact got base as old graph, target as new graph (relativized), and the change list.
    old, new, files, kwargs = harness.analyzer_calls[0]
    assert old == load("old") and new == load("new")
    assert files == [
        ChangedFile("app/service.py", "MODIFIED", None, ((6, 2),), ((6, 2),)),
        ChangedFile("docs/readme.md", "MODIFIED", None, (), ()),
    ]
    assert kwargs["old_graph_hash"].startswith("sha256:") and kwargs["new_graph_hash"].startswith("sha256:")
    analysis_id, payload = harness.posted()
    assert analysis_id == ANALYSIS_ID
    assert payload["ownerId"] == "owner-1" and payload["outcome"] == "COMPLETED"
    expected = analyze_impact(load("old"), load("new"), files, old_graph_hash=kwargs["old_graph_hash"],
                              new_graph_hash=kwargs["new_graph_hash"])
    assert payload["result"] == expected
    assert payload["result"]["status"] == "RESOLVED"
    assert "app/api.py" in [entry["path"] for entry in payload["result"]["affectedFiles"]]
    assert payload["graphIdentity"].startswith("graphify-")
    assert summary == {"status": "COMPLETED", "analysisId": ANALYSIS_ID, "resultStatus": "RESOLVED"}
    # A sandbox of its own, erased afterwards.
    assert harness.threads == [f"code-impact-graph:{ANALYSIS_ID}"]
    assert harness.disposed == harness.threads


def test_hydration_failure_posts_failed_and_does_not_raise():
    harness = Harness(FakeSandbox(standard_graphs()), hydrate_error=RuntimeError("archive 409"))

    summary = harness.boundary.handle(command(), "corr-1")

    assert harness.posted() == (ANALYSIS_ID, {"ownerId": "owner-1", "outcome": "FAILED",
                                              "failureCode": "HYDRATION_FAILED"})
    assert summary == {"status": "FAILED", "analysisId": ANALYSIS_ID, "failureCode": "HYDRATION_FAILED"}
    assert harness.analyzer_calls == []
    assert harness.disposed == [f"code-impact-graph:{ANALYSIS_ID}"]


def test_sandbox_start_failure_posts_failed_and_does_not_raise():
    harness = Harness(FakeSandbox(standard_graphs()))
    harness.boundary._sandbox_factory = MagicMock(side_effect=RuntimeError("docker down"))

    harness.boundary.handle(command(), "corr-1")

    assert harness.posted()[1]["failureCode"] == "HYDRATION_FAILED"


def test_extraction_failure_posts_failed():
    harness = Harness(FakeSandbox(standard_graphs(), fail_extract=True))

    harness.boundary.handle(command(), "corr-1")

    assert harness.posted()[1] == {"ownerId": "owner-1", "outcome": "FAILED", "failureCode": "GRAPH_EXTRACTION_FAILED"}


def test_omitted_code_file_makes_the_graph_unprovable():
    coverage = {"coverageLimited": True, "skippedEntries": [{"path": "app/huge.py", "reason": "FILE_TOO_LARGE"}]}
    harness = Harness(FakeSandbox(standard_graphs()), coverage=coverage)

    harness.boundary.handle(command(), "corr-1")

    assert harness.posted()[1]["failureCode"] == "SOURCE_COVERAGE_LIMITED"
    assert omits_code({"coverageLimited": True, "skippedEntries": [{"path": "assets/video.mp4"}]}) is False
    assert omits_code({"coverageLimited": True}) is True


def test_analysis_failure_posts_failed():
    def broken(*_args, **_kwargs):
        raise KeyError("nodes")

    harness = Harness(FakeSandbox(standard_graphs()), analyzer=broken)

    harness.boundary.handle(command(), "corr-1")

    assert harness.posted()[1]["failureCode"] == "ANALYSIS_FAILED"


def test_checksum_mismatch_is_an_extraction_failure():
    sandbox = FakeSandbox(standard_graphs())
    original = sandbox.download_files
    sandbox.download_files = lambda paths: [SimpleNamespace(content=r.content + b" ", error=None) for r in original(paths)]
    harness = Harness(sandbox)

    harness.boundary.handle(command(), "corr-1")

    assert harness.posted()[1]["failureCode"] == "GRAPH_EXTRACTION_FAILED"


def test_invalid_command_with_identity_posts_invalid_command():
    harness = Harness(FakeSandbox(standard_graphs()))

    harness.boundary.handle(command(files=[{"path": "a.py", "status": "WHATEVER"}]), "corr-1")

    assert harness.posted()[1] == {"ownerId": "owner-1", "outcome": "FAILED", "failureCode": "INVALID_COMMAND"}
    assert harness.hydrations == [] and harness.threads == []


def test_invalid_command_without_identity_is_dropped_without_raising():
    harness = Harness(FakeSandbox(standard_graphs()))

    summary = harness.boundary.handle(command(analysisId="not-a-uuid"), "corr-1")

    assert summary["status"] == "REJECTED"
    harness.api.post_code_impact_result.assert_not_called()


def test_api_rejection_ends_the_run_and_api_outage_is_retried():
    harness = Harness(FakeSandbox(standard_graphs()))
    harness.api.post_code_impact_result.side_effect = WorkerCallbackError("conflict", status_code=409)
    assert harness.boundary.handle(command(), "corr-1")["status"] == "REJECTED"

    harness = Harness(FakeSandbox(standard_graphs()))
    harness.api.post_code_impact_result.side_effect = WorkerCallbackError("unavailable")
    with pytest.raises(RetryableAgentBoundaryError):
        harness.boundary.handle(command(), "corr-1")


def test_read_command_rejects_oversized_and_malformed_change_lists():
    file = {"path": "a.py", "status": "ADDED", "oldPath": None, "ranges": [], "oldRanges": []}
    with pytest.raises(InvalidImpactCommand):
        read_command(command(files=[file] * 301))
    with pytest.raises(InvalidImpactCommand):
        read_command(command(files=[{**file, "ranges": [[1, True]]}]))
    with pytest.raises(InvalidImpactCommand):
        read_command(command(base={"commitSha": "zz"}))
    with pytest.raises(InvalidImpactCommand):
        read_command(command(target={}))
    # Snapshot pins are no longer needed: a commit is enough.
    assert read_command(command()).target.commit_sha == TARGET_SHA
    parsed = read_command(command(files=[{**file, "status": "RENAMED", "oldPath": "b.py", "ranges": [[1, 0]]}]))
    assert parsed.files == (ChangedFile("a.py", "RENAMED", "b.py", ((1, 0),), ()),)


def test_relativize_graph_strips_only_the_revision_root():
    graph = {"nodes": [{"id": "a", "source_file": f"{SIDE_ROOTS['base']}/app/a.py"},
                       {"id": "b", "source_file": "app/b.py"}], "links": []}
    assert [n["source_file"] for n in relativize_graph(graph, SIDE_ROOTS["base"])["nodes"]] == ["app/a.py", "app/b.py"]
    assert graph["nodes"][0]["source_file"].startswith("/workspace/")


def test_explicit_path_extraction_is_offline_and_rejects_unsafe_paths():
    command_text = graphify_extract_paths_command(SIDE_ROOTS["base"], "/workspace/runtime/graphify/impact/base")
    argv = shlex.split(command_text.split(" && ", 1)[1])
    assert argv[:2] == ["env", "-i"]
    assert argv[argv.index("extract") + 1] == SIDE_ROOTS["base"]
    assert "--code-only" in argv and "--no-cluster" in argv
    for root, out in (("/etc", "/workspace/runtime/x"), ("/workspace/repositories/a/../b", "/workspace/runtime/x"),
                      ("/workspace/repositories/a", "/workspace/repositories/a/out"),
                      ("/workspace/repositories/a;rm", "/workspace/runtime/x")):
        with pytest.raises(ValueError):
            graphify_extract_paths_command(root, out)
    assert "LCSP_GRAPHIFY_IMPACT_EXTRACTED" in extraction_script(SIDE_ROOTS["base"], "/workspace/runtime/graphify/impact/base")


def test_boundary_is_registered_for_the_contract_command():
    contract = (REPOSITORY_ROOT / "packages/contracts/src/assessment-domain/code-impact-graph.ts").read_text(encoding="utf-8")
    match = re.search(r'CODE_IMPACT_GRAPH_COMMAND =\s*"([^"]+)"', contract)
    assert match and match.group(1) == CODE_IMPACT_GRAPH_COMMAND == CodeImpactGraphBoundary.source_event
    assert {
        "name": "code_impact_graph_requested",
        "target": "tools.common.code_impact.boundary:CodeImpactGraphBoundary",
        "boundary_source": "assessment.code-impact-graph",
        "source_event": CODE_IMPACT_GRAPH_COMMAND,
    } in invocation_boundary_manifest()
