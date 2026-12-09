"""WorkerApiClient legal discovery calls: paths, worker key header, exact payloads and envelope handling."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from tools.common.capabilities.platform.api_client import WORKER_API_KEY_HEADER, WorkerApiClient, WorkerCallbackError

HTTPX = "tools.common.capabilities.platform.api_client.httpx"
TITLE = "Về kinh doanh casino"


@pytest.fixture
def client():
    with patch("tools.common.capabilities.platform.api_client.time.sleep"):
        yield WorkerApiClient(base_url="http://testserver", api_key="test-api-key")


def ok(data) -> MagicMock:
    response = MagicMock()
    response.status_code = 200
    response.json.return_value = {"ok": True, "data": data}
    return response


def test_get_discovery_job_state_reads_the_job_with_the_worker_key(client) -> None:
    with patch(f"{HTTPX}.get", return_value=ok({"cursor": "2026-12-01"})) as get:
        state = client.get_discovery_job_state("CONG_BAO", "DISCOVER")
    assert state == {"cursor": "2026-12-01"}
    assert get.call_args.args[0] == "http://testserver/internal/legal-discovery/job-state"
    assert get.call_args.kwargs["params"] == {"source": "CONG_BAO", "jobKind": "DISCOVER"}
    assert get.call_args.kwargs["headers"][WORKER_API_KEY_HEADER] == "test-api-key"


def test_post_discovery_page_sends_the_exact_payload_without_redaction(client) -> None:
    payload = {"source": "CONG_BAO", "jobKind": "DISCOVER", "candidates": [{"title": TITLE}], "nextCursor": "2026-12-01"}
    with patch(f"{HTTPX}.post", return_value=ok({"created": 1, "merged": 0, "skipped": 0})) as post:
        saved = client.post_discovery_page(payload)
    assert saved == {"created": 1, "merged": 0, "skipped": 0}
    assert post.call_args.args[0] == "http://testserver/internal/legal-discovery/pages"
    assert post.call_args.kwargs["json"] == payload


def test_post_discovery_failure_and_observation_use_their_own_paths(client) -> None:
    with patch(f"{HTTPX}.post", return_value=ok({})) as post:
        client.post_discovery_failure({"source": "VBPL", "jobKind": "CHECK_LIBRARY", "failureCode": "SOURCE_UNAVAILABLE"})
        client.post_document_observation({"documentId": "doc", "source": "VBPL", "effectStatus": "Còn hiệu lực", "contentSha256": "sha256:" + "a" * 64})
    assert [call.args[0] for call in post.call_args_list] == [
        "http://testserver/internal/legal-discovery/failures",
        "http://testserver/internal/legal-discovery/observations",
    ]


def test_post_discovery_success_uses_its_own_path(client) -> None:
    with patch(f"{HTTPX}.post", return_value=ok({})) as post:
        client.post_discovery_success({"source": "VBPL", "jobKind": "CHECK_LIBRARY"})
    assert post.call_args.args[0] == "http://testserver/internal/legal-discovery/successes"
    assert post.call_args.kwargs["json"] == {"source": "VBPL", "jobKind": "CHECK_LIBRARY"}


def test_list_library_documents_for_check_unwraps_the_items(client) -> None:
    items = [{"documentId": "doc", "sourceUrl": "https://vbpl.vn/van-ban/chi-tiet/x--1", "sourceEffectStatus": "Còn hiệu lực", "source": "VBPL"}]
    with patch(f"{HTTPX}.get", return_value=ok({"items": items})) as get:
        assert client.list_library_documents_for_check("VBPL") == items
    assert get.call_args.args[0] == "http://testserver/internal/legal-discovery/library-documents"
    assert get.call_args.kwargs["params"] == {"source": "VBPL"}


def test_list_library_documents_for_check_rejects_a_malformed_response(client) -> None:
    with patch(f"{HTTPX}.get", return_value=ok({"items": "nope"})):
        with pytest.raises(WorkerCallbackError):
            client.list_library_documents_for_check("VBPL")
