"""Exercise the actual offline Graphify engine in the built sandbox image."""
from __future__ import annotations

import os
import io
import tarfile
from uuid import uuid4

import pytest

from tools.common.capabilities.platform.docker_sandbox import REPOSITORY_ROOT, DockerSandboxBackend, DockerSandboxSpec
from tools.common.capabilities.platform.graphify_cache import shared_graph_path
from tools.common.capabilities.platform.graphify_index import ensure_graphify_index
from tools.common.capabilities.platform.graphify_retrieval import query_graphify, trace_graphify, trace_graphify_batch
from tools.common.capabilities.platform.repository_sandbox import hydrate_repository_at, repository_database_backend
from tools.common.capabilities.platform.repository_snapshot_client import RepositoryArchiveDownload
from tools.common.code_impact.boundary import extract_graph


@pytest.mark.integration
@pytest.mark.e2e
def test_graphify_indexes_searches_and_reports_coverage_for_repository() -> None:
    if os.environ.get("LCSP_DOCKER_SANDBOX_E2E") != "1":
        pytest.skip("LCSP_DOCKER_SANDBOX_E2E=1 is required for Docker E2E")
    image = os.environ.get("LCSP_REPOSITORY_SANDBOX_IMAGE", "lcsp-agent-runtime:dev")
    backend = DockerSandboxBackend(DockerSandboxSpec(f"graphify-e2e-{uuid4()}", image=image))
    try:
        backend.ensure_running()
        repository = repository_database_backend(backend)
        repository.write("app.py", "def greet(name):\n    return name\n\ndef main():\n    return greet('LCSP')\n")
        repository.write(".lcsp/repository.json", '{"snapshotId":"fixture","commitSha":"fixture"}')
        version = repository.execute("/opt/lcsp-graphify/bin/graphify --version", timeout=20)
        assert version.exit_code == 0 and "0.9.129" in version.output
        legacy = repository.execute("command -v codebase-memory-graph || command -v codebase-memory-mcp", timeout=10)
        assert legacy.exit_code != 0
        receipt = ensure_graphify_index(backend, ("repository",))
        assert not receipt.reused
        result = query_graphify(backend, receipt, "greet")
        assert result.status == "CANDIDATES"
        assert "greet" in result.text and "app.py" in result.text
        trace = trace_graphify(backend, receipt, "app.py", "greet")
        assert trace is not None and trace["status"] == "CANDIDATES"
        assert "app.py:main" in trace["callers"]
        batch = trace_graphify_batch(backend, receipt, [("app.py", "greet"), ("app.py", "missing")], depth=3, limit=100)
        assert batch == [trace, {"status": "NO_MATCH", "callers": [], "callees": [], "truncated": False}]
        reused = ensure_graphify_index(backend, ("repository",))
        assert reused.reused and reused.identity == receipt.identity
    finally:
        backend.cleanup()


@pytest.mark.integration
@pytest.mark.e2e
def test_shared_graph_survives_sandbox_cleanup_and_is_reused_across_commits(tmp_path, monkeypatch):
    if os.environ.get("LCSP_DOCKER_SANDBOX_E2E") != "1":
        pytest.skip("LCSP_DOCKER_SANDBOX_E2E=1 is required for Docker E2E")
    monkeypatch.setenv("LCSP_GRAPHIFY_CACHE_DIR", str(tmp_path / "graphs"))
    image = os.environ.get("LCSP_REPOSITORY_SANDBOX_IMAGE", "lcsp-agent-runtime:dev")
    first, impact, last = [DockerSandboxBackend(DockerSandboxSpec(f"graph-cache-e2e-{uuid4()}", image=image))
                           for _ in range(3)]
    base_commit, target_commit = "a" * 40, "b" * 40
    owner = "test-owner"

    def hydrate(backend, commit, snapshot, symbol):
        archive = io.BytesIO()
        data = f"def {symbol}():\n    return 42\n".encode()
        with tarfile.open(fileobj=archive, mode="w:gz") as tar:
            member = tarfile.TarInfo("app.py")
            member.size = len(data)
            tar.addfile(member, io.BytesIO(data))
        download = RepositoryArchiveDownload(archive.getvalue(), None, None, "none", None)
        return hydrate_repository_at(backend, repository_root=REPOSITORY_ROOT, archive_identity=snapshot,
                                     download=lambda: download, commit_sha=commit, owner_tag=snapshot)

    try:
        hydrate(first, base_commit, "root-a", "base_symbol")
        assert not ensure_graphify_index(first, ("repository",), owner_id=owner).reused
        first.cleanup()

        base = hydrate(impact, base_commit, "impact-a", "base_symbol")
        # A backend without execution can only succeed here by reading the
        # graph published by Root before its sandbox was deleted.
        base_graph, _ = extract_graph(object(), REPOSITORY_ROOT, "/workspace/runtime/graphify/impact/base",
                                      cache_path=shared_graph_path(owner, base_commit, base))
        assert "base_symbol" in str(base_graph)

        target = hydrate(impact, target_commit, "impact-b", "target_symbol")
        target_graph, _ = extract_graph(impact, REPOSITORY_ROOT, "/workspace/runtime/graphify/impact/target",
                                        cache_path=shared_graph_path(owner, target_commit, target))
        assert "target_symbol" in str(target_graph)
        impact.cleanup()

        hydrate(last, target_commit, "root-b", "target_symbol")
        restored = ensure_graphify_index(last, ("repository",), owner_id=owner)
        assert restored.reused
        assert query_graphify(last, restored, "target_symbol").status == "CANDIDATES"
        # Fuzzy graph search may return near matches. Exact path+symbol tracing
        # proves the restored B graph has B's symbol and no stale symbol from A.
        assert trace_graphify(last, restored, "app.py", "target_symbol")["status"] == "CANDIDATES"
        assert trace_graphify(last, restored, "app.py", "base_symbol")["status"] == "NO_MATCH"
    finally:
        for backend in (first, impact, last):
            backend.cleanup()


@pytest.mark.integration
@pytest.mark.e2e
@pytest.mark.production_instruction_bundle
def test_native_researcher_uses_graphify_and_root_cites_original_source(monkeypatch) -> None:
    """Run the real graph/native task and citation path with a scripted model and fake API."""
    if os.environ.get("LCSP_DOCKER_SANDBOX_E2E") != "1":
        pytest.skip("LCSP_DOCKER_SANDBOX_E2E=1 is required for Docker E2E")

    import hashlib
    import json
    from pathlib import Path

    from langchain_core.messages import AIMessage
    from langgraph.checkpoint.memory import InMemorySaver
    from assessment_root.agent import create_assessment_root_agent
    from assessment_root.researcher import RESEARCHER_NAME
    from assessment_root.tools import RootRun, ROOT_TOOL_NAMES
    from tools.common.capabilities.platform.graphify_index import activate_graphify_index
    from tools.common.capabilities.platform.repository_sandbox import (
        RuntimeRepositoryFilesystemBackend,
        SINGLE_REPOSITORY_LAYOUT,
    )

    # Reuse the maintained offline Root fixture, not a provider or real API.
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1]))
    from test_assessment_root_agent import (
        ASSESSMENT, COMMIT, EXECUTION, THREAD, PINS, FakeClient, RootScriptedModel,
        _call, complete_root_messages,
    )

    image = os.environ.get("LCSP_REPOSITORY_SANDBOX_IMAGE", "lcsp-agent-runtime:dev")
    backend = DockerSandboxBackend(DockerSandboxSpec(f"graphify-root-e2e-{uuid4()}", image=image))
    source = "def retention_days():\n    return 7\n\ndef purge_after_days():\n    return retention_days()\n"
    try:
        backend.ensure_running()
        repository = repository_database_backend(backend)
        assert not repository.write("src/retention.py", source).error
        from test_repository_document_markdown import sample_docx, sample_pdf
        document, pdf = sample_docx(), sample_pdf()
        assert not repository.upload_files([("/docs/policy.docx", document)])[0].error
        assert not repository.upload_files([("/docs/policy.pdf", pdf)])[0].error
        assert not repository.write(".lcsp/repository.json", json.dumps({"snapshotId": PINS["repositorySnapshotId"], "commitSha": COMMIT, "assessmentId": ASSESSMENT, "sourcePathPrefix": None})).error
        receipt = ensure_graphify_index(backend, ("repository",))
        client = FakeClient()
        model = RootScriptedModel(responses=[
            _call("task", {"description": "Find the retention function and its caller.", "subagent_type": RESEARCHER_NAME}, "delegate"),
            _call("search_code_graph", {"name_pattern": "retention_days"}, "child-search"),
            _call("trace_call_path", {"function_name": "src/retention.py:retention_days"}, "child-trace"),
            _call("read_file", {"file_path": "/docs/policy.docx"}, "child-doc"),
            AIMessage(content="Candidate only: src/retention.py:1-2, caller purge_after_days. Verify original source."),
            _call("read_file", {"file_path": "/src/retention.py"}, "root-read"),
            _call("read_file", {"file_path": "/docs/policy.pdf"}, "root-doc"),
            _call("cite_repository_source", {"path": "docs/policy.pdf", "start_line": 1, "end_line": 1}, "bad-doc-cite"),
            _call("cite_repository_document", {"path": "docs/policy.pdf", "locator": {"kind": "PDF_PAGE", "page": 1}}, "root-pdf-cite"),
            _call("cite_repository_document", {"path": "docs/policy.docx", "locator": {"kind": "DOCX_TABLE_CELL", "block": 2, "row": 1, "cell": 1}}, "root-docx-cite"),
            _call("cite_repository_document", {"path": "docs/policy.pdf", "locator": {"kind": "PDF_PAGE", "page": 2}}, "blank-page-cite"),
            _call("cite_repository_source", {"path": "src/retention.py", "start_line": 1, "end_line": 2}, "root-cite"),
            _call("cite_repository_source", {"path": "src/nonexistent.py", "start_line": 1, "end_line": 1}, "bad-cite"),
            *complete_root_messages(),
        ])
        with activate_graphify_index(receipt, backend, SINGLE_REPOSITORY_LAYOUT):
            run = RootRun(client=client, assessment_id=ASSESSMENT, thread_id=THREAD, execution_id=EXECUTION,
                          backend=RuntimeRepositoryFilesystemBackend(read_only_repository=True))
            run.adopt_context(client.context())
            agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver())
            agent.invoke({"messages": [{"role": "user", "content": "Investigate the fixture"}]},
                         config={"configurable": {"thread_id": THREAD}})
        prompts = "\n".join(str(message.content) for prompt in model.prompts for message in prompt)
        assert "Graphify status: CANDIDATES" in prompts
        assert "src/retention.py:purge_after_days" in prompts
        assert "FILE_NOT_FOUND" in prompts
        assert "Microsoft MarkItDown/0.1.10" in prompts
        assert "MarkItDown output SHA-256" in prompts
        # Check the upstream retrieval section itself, not just the independently
        # extracted original-coordinate section or the engine version label.
        for original, required in ((document, "Retention policy 7 days"), (pdf, "PDF retention policy")):
            original_sha = "sha256:" + hashlib.sha256(original).hexdigest()
            command = (
                "grep -lF " + original_sha + " /workspace/runtime/document-markdown/*.md | "
                "xargs -r cat"
            )
            artifact = backend.execute(command, timeout=10)
            assert artifact.exit_code == 0
            retrieval = artifact.output.split("## Microsoft MarkItDown — document-wide retrieval view", 1)[1]
            retrieval = retrieval.split("## Original-coordinate verification view", 1)[0]
            assert required in retrieval

        assert "DOCX body block 2 table row 1 cell 1" in prompts
        assert "PDF page 1" in prompts and "PDF retention policy" in prompts
        assert "sha256:" + hashlib.sha256(document).hexdigest() in prompts
        assert "sha256:" + hashlib.sha256(pdf).hexdigest() in prompts
        assert "DOCUMENT_LOCATOR_REQUIRED" in prompts
        cache = backend.execute("find /workspace/runtime/document-markdown -maxdepth 1 -type f -name '*.md' | wc -l", timeout=10)
        assert cache.exit_code == 0 and cache.output.strip() == "2"
        receipts = backend.execute("find /workspace/runtime/document-markdown -maxdepth 1 -type f -name '*.json' | wc -l", timeout=10)
        assert receipts.exit_code == 0 and receipts.output.strip() == "2"
        upstream = backend.execute("grep -lF 'Microsoft MarkItDown/0.1.10' /workspace/runtime/document-markdown/*.md | wc -l", timeout=10)
        assert upstream.exit_code == 0 and upstream.output.strip() == "2"
        assert repository.download_files(["/docs/policy.docx", "/docs/policy.pdf"])[0].content == document
        assert repository.download_files(["/docs/policy.pdf"])[0].content == pdf
        assert "search_code_graph" in model.bound_tool_names[1]
        assert not set(model.bound_tool_names[1]).intersection(ROOT_TOOL_NAMES)
        all_evidence = [body for kind, body in client.calls if kind == "evidence"]
        docs = [body for body in all_evidence if body["type"] == "REPOSITORY_DOCUMENT"]
        assert len(docs) == 2
        assert docs[0]["locator"] == {"kind": "PDF_PAGE", "page": 1}
        assert docs[1]["locator"] == {"kind": "DOCX_TABLE_CELL", "block": 2, "row": 1, "cell": 1}
        assert docs[0]["originalSha256"] == "sha256:" + hashlib.sha256(pdf).hexdigest()
        assert docs[1]["originalSha256"] == "sha256:" + hashlib.sha256(document).hexdigest()
        assert docs[1]["excerptSha256"] == "sha256:" + hashlib.sha256(b"Approval required").hexdigest()
        assert all(body["snapshotId"] == PINS["repositorySnapshotId"] and "excerpt" not in body for body in docs)
        assert "DOCUMENT_EVIDENCE_UNAVAILABLE" in prompts
        evidence = [body for body in all_evidence if body["type"] == "REPOSITORY_SOURCE"]
        assert len(evidence) == 1
        assert evidence[0]["repositoryCommit"] == COMMIT
        assert evidence[0]["path"] == "src/retention.py"
        assert evidence[0]["excerptSha256"] == "sha256:" + hashlib.sha256(
            b"def retention_days():\n    return 7"
        ).hexdigest()
        assert repository.download_files(["src/retention.py"])[0].content == source.encode()
    finally:
        backend.cleanup()
