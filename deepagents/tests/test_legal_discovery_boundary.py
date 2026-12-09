"""LegalDiscoveryBoundary: runs one scheduled job through an adapter and the relevance filter, posting to the API."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from tools.common.capabilities.agent_runtime.boundary import NonRetryableAgentBoundaryError
from tools.common.capabilities.agent_runtime.rabbitmq_consumer import boundary_bindings
from tools.legal.discovery.boundary import LEGAL_DISCOVERY_RUN_COMMAND, LegalDiscoveryBoundary
from tools.legal.discovery.http_client import SourceRejectedError, SourceUnavailableError
from tools.legal.discovery.models import DiscoveryPage, RawCandidate, UpdateObservation
from tools.legal.discovery.relevance import RelevanceFilter

from pathlib import Path

CONFIG_PATH = Path(__file__).resolve().parents[1] / "config" / "legal_discovery_relevance.json"
HEX = "sha256:" + "a" * 64


def raw(external_id: str, title: str, *, document_type: str = "Nghị định") -> RawCandidate:
    return RawCandidate(
        source="CONG_BAO",
        external_id=external_id,
        document_number=None,
        title=title,
        document_type=document_type,
        issuing_body=None,
        issued_date="2026-12-01",
        effective_date=None,
        source_url=f"https://congbao.chinhphu.vn/van-ban/x-{external_id}.htm",
    )


class FakeAdapter:
    source = "CONG_BAO"

    def __init__(self, page: DiscoveryPage | Exception | None = None, observations: dict | None = None) -> None:
        self._page = page
        self._observations = observations or {}
        self.cursors: list[str | None] = []

    def discover(self, cursor):
        self.cursors.append(cursor)
        if isinstance(self._page, Exception):
            raise self._page
        return self._page

    def check_update(self, document_ref):
        result = self._observations[document_ref]
        if isinstance(result, Exception):
            raise result
        return result


def make_boundary(adapter: FakeAdapter, api: MagicMock) -> LegalDiscoveryBoundary:
    return LegalDiscoveryBoundary(
        SimpleNamespace(),
        api_client=api,
        adapter_factory=lambda source: adapter,
        relevance=RelevanceFilter.from_file(CONFIG_PATH),
    )


def api_with_state(cursor: str | None = None) -> MagicMock:
    api = MagicMock()
    api.get_discovery_job_state.return_value = {"cursor": cursor}
    api.post_discovery_page.return_value = {"created": 1, "merged": 0, "skipped": 0}
    return api


def discover_message() -> dict:
    return {"source": "CONG_BAO", "jobKind": "DISCOVER"}


def test_discover_posts_candidates_and_next_cursor_in_one_call() -> None:
    api = api_with_state(cursor="2026-11-30")
    adapter = FakeAdapter(DiscoveryPage((raw("1", "Luật Trí tuệ nhân tạo", document_type="Luật"),), "2026-12-01"))
    result = make_boundary(adapter, api).handle(discover_message(), "corr-1")
    assert adapter.cursors == ["2026-11-30"]
    api.post_discovery_page.assert_called_once()
    payload = api.post_discovery_page.call_args.args[0]
    assert payload["source"] == "CONG_BAO" and payload["jobKind"] == "DISCOVER"
    assert payload["nextCursor"] == "2026-12-01"
    assert len(payload["candidates"]) == 1
    assert result["status"] == "COMPLETED"


def test_discover_maps_snake_case_to_the_contract_shape() -> None:
    api = api_with_state()
    adapter = FakeAdapter(DiscoveryPage((raw("7", "Luật Trí tuệ nhân tạo", document_type="Luật"),), "2026-12-01"))
    make_boundary(adapter, api).handle(discover_message(), "corr-1")
    candidate = api.post_discovery_page.call_args.args[0]["candidates"][0]
    assert candidate["externalId"] == "7"
    assert candidate["sourceUrl"].endswith("x-7.htm")
    assert candidate["passedFilter"] is True
    assert "artificial_intelligence" in candidate["matchedReasons"]
    assert 0 < candidate["relevanceScore"] <= 1


def test_discover_posts_passed_filter_false_for_a_candidate_below_threshold() -> None:
    api = api_with_state()
    adapter = FakeAdapter(DiscoveryPage((raw("2", "Quy định về trồng lúa"),), "2026-12-01"))
    make_boundary(adapter, api).handle(discover_message(), "corr-1")
    assert api.post_discovery_page.call_args.args[0]["candidates"][0]["passedFilter"] is False


def test_discover_on_a_rejected_source_posts_a_failure_and_raises_non_retryable() -> None:
    api = api_with_state()
    adapter = FakeAdapter(SourceRejectedError("RSS_PARSE_FAILED"))
    with pytest.raises(NonRetryableAgentBoundaryError):
        make_boundary(adapter, api).handle(discover_message(), "corr-1")
    api.post_discovery_failure.assert_called_once_with(
        {"source": "CONG_BAO", "jobKind": "DISCOVER", "failureCode": "RSS_PARSE_FAILED"}
    )
    api.post_discovery_page.assert_not_called()


def test_discover_on_an_unavailable_source_posts_a_failure_and_leaves_the_cursor_alone() -> None:
    api = api_with_state(cursor="2026-11-30")
    adapter = FakeAdapter(SourceUnavailableError("SOURCE_UNAVAILABLE"))
    result = make_boundary(adapter, api).handle(discover_message(), "corr-1")
    assert result["status"] == "FAILED"
    assert result["failureCode"] == "SOURCE_UNAVAILABLE"
    api.post_discovery_failure.assert_called_once()
    api.post_discovery_page.assert_not_called()


def test_check_library_skips_a_document_whose_check_fails_and_still_posts_the_others() -> None:
    api = MagicMock()
    api.list_library_documents_for_check.return_value = [
        {"documentId": "doc-a", "sourceUrl": "https://vbpl.vn/van-ban/chi-tiet/a--111", "sourceEffectStatus": "Còn hiệu lực", "source": "VBPL"},
        {"documentId": "doc-b", "sourceUrl": "https://vbpl.vn/van-ban/chi-tiet/b--222", "sourceEffectStatus": "Còn hiệu lực", "source": "VBPL"},
    ]
    adapter = FakeAdapter(
        observations={
            "https://vbpl.vn/van-ban/chi-tiet/a--111": SourceRejectedError("VBPL_RESPONSE_INVALID"),
            "https://vbpl.vn/van-ban/chi-tiet/b--222": UpdateObservation("ignored", "Hết hiệu lực toàn bộ", HEX),
        }
    )
    adapter.source = "VBPL"
    result = make_boundary(adapter, api).handle({"source": "VBPL", "jobKind": "CHECK_LIBRARY"}, "corr-2")
    api.post_document_observation.assert_called_once_with(
        {"documentId": "doc-b", "source": "VBPL", "effectStatus": "Hết hiệu lực toàn bộ", "contentSha256": HEX}
    )
    assert result["checked"] == 1 and result["skipped"] == 1


def test_check_library_records_a_failure_when_every_document_check_fails() -> None:
    api = MagicMock()
    api.list_library_documents_for_check.return_value = [
        {"documentId": "doc-a", "sourceUrl": "https://vbpl.vn/van-ban/chi-tiet/a--111", "sourceEffectStatus": "Còn hiệu lực", "source": "VBPL"},
    ]
    adapter = FakeAdapter(observations={"https://vbpl.vn/van-ban/chi-tiet/a--111": SourceUnavailableError("SOURCE_UNAVAILABLE")})
    adapter.source = "VBPL"
    result = make_boundary(adapter, api).handle({"source": "VBPL", "jobKind": "CHECK_LIBRARY"}, "corr-3")
    assert result["status"] == "FAILED"
    api.post_discovery_failure.assert_called_once()
    api.post_document_observation.assert_not_called()


def test_handle_rejects_an_invalid_command_payload() -> None:
    with pytest.raises(NonRetryableAgentBoundaryError):
        make_boundary(FakeAdapter(), MagicMock()).handle({"source": "EUR_LEX", "jobKind": "DISCOVER"}, "corr-4")


def test_boundary_is_bound_to_the_discovery_command_and_queue() -> None:
    assert LegalDiscoveryBoundary.source_event == LEGAL_DISCOVERY_RUN_COMMAND == "cron.legal-discovery.run.v1"
    bindings = {binding.boundary_name: binding for binding in boundary_bindings()}
    assert bindings["legal_discovery_requested"].source_event == "cron.legal-discovery.run.v1"
    assert bindings["legal_discovery_requested"].retry_delays_seconds == (60.0, 300.0, 1800.0)
