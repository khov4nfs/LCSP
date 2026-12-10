"""Real Graphify hybrid retrieval diagnostic against pinned synthetic fixtures."""
import json
import os

import pytest

from evals.repository_retrieval import _FIXTURES, RetrievalCase, _run_snapshot


@pytest.mark.integration
@pytest.mark.e2e
def test_graphify_hybrid_retrieval_reads_original_source():
    if os.environ.get("LCSP_DOCKER_SANDBOX_E2E") != "1":
        pytest.skip("LCSP_DOCKER_SANDBOX_E2E=1 is required for Docker E2E")
    fixture = json.loads((_FIXTURES / "cross_file_cases.json").read_text())
    source = _FIXTURES / "repos" / fixture["fixture"]
    case = RetrievalCase.model_validate(fixture["cases"][0])
    query_only = case.model_copy(update={"id": "query-" + case.id, "symbols": ()})
    image = os.environ.get("LCSP_REPOSITORY_SANDBOX_IMAGE", "lcsp-agent-runtime:dev")
    snapshot, rows = _run_snapshot(source, fixture["fixtureSha256"], source.name, [case, query_only], image)
    assert snapshot["graphReused"]
    assert {row["cohort"] for row in rows} == {"symbolConditioned", "queryOnly"}
    for row in rows:
        assert row["evidence"]
        assert row["graphStatus"] != "UNAVAILABLE"
        assert all(item["commitSha"] == fixture["fixtureSha256"] for item in row["evidence"])
        assert "arms" not in row
