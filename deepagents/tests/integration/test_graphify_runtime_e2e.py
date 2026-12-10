"""Exercise the actual offline Graphify engine in the built sandbox image."""
from __future__ import annotations

import os
from uuid import uuid4

import pytest

from tools.common.capabilities.platform.docker_sandbox import DockerSandboxBackend, DockerSandboxSpec
from tools.common.capabilities.platform.graphify_index import ensure_graphify_index
from tools.common.capabilities.platform.graphify_retrieval import query_graphify, trace_graphify
from tools.common.capabilities.platform.repository_sandbox import repository_database_backend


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
        reused = ensure_graphify_index(backend, ("repository",))
        assert reused.reused and reused.identity == receipt.identity
    finally:
        backend.cleanup()
