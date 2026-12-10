"""LegalDiscoveryBoundary: runs one scheduled job through an adapter and the relevance filter, posting to the API."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from tools.common.capabilities.platform.api_client import WorkerCallbackError
from tools.common.capabilities.agent_runtime.boundary import NonRetryableAgentBoundaryError
from tools.common.capabilities.agent_runtime.rabbitmq_consumer import boundary_bindings
from tools.legal.discovery.adapters.congbao import CongBaoAdapter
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


def test_discover_bootstraps_an_existing_rss_cursor_once() -> None:
    # An installation may already have read RSS before the baseline was introduced.
    api = api_with_state("2026-12-01")
    api.get_discovery_job_state.return_value["bootstrapCompletedAt"] = None
    adapter = MagicMock(spec=CongBaoAdapter)
    adapter.discover.return_value = DiscoveryPage((), "2026-12-01")
    baseline = raw("old", "Chương trình chuyên ngành")
    adapter.discover_baseline = MagicMock(return_value=(baseline,))

    make_boundary(adapter, api).handle(discover_message(), "corr-1")

    rss, bootstrap = (call.args[0] for call in api.post_discovery_page.call_args_list)
    assert rss["nextCursor"] == "2026-12-01"
    assert bootstrap["nextCursor"] is None
    assert bootstrap["bootstrapCompleted"] is True
    assert bootstrap["candidates"][0]["passedFilter"] is True
    assert bootstrap["candidates"][0]["externalId"] == baseline.external_id

    api.get_discovery_job_state.return_value["bootstrapCompletedAt"] = "2026-12-09T00:00:00.000Z"
    make_boundary(adapter, api).handle(discover_message(), "corr-2")
    adapter.discover_baseline.assert_called_once()
    assert api.post_discovery_page.call_count == 3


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


VBPL_DOC = {"documentId": "doc-a", "sourceUrl": "https://vbpl.vn/van-ban/chi-tiet/a--111", "sourceEffectStatus": "Còn hiệu lực", "source": "VBPL"}
CHECK_MESSAGE = {"source": "VBPL", "jobKind": "CHECK_LIBRARY"}


def vbpl_adapter(observations: dict) -> FakeAdapter:
    adapter = FakeAdapter(observations=observations)
    adapter.source = "VBPL"
    return adapter


def test_check_library_records_a_success_when_documents_were_checked() -> None:
    api = MagicMock()
    api.list_library_documents_for_check.return_value = [VBPL_DOC]
    adapter = vbpl_adapter({VBPL_DOC["sourceUrl"]: UpdateObservation("ignored", "Còn hiệu lực", HEX)})
    make_boundary(adapter, api).handle(CHECK_MESSAGE, "corr-s1")
    api.post_discovery_success.assert_called_once_with({"source": "VBPL", "jobKind": "CHECK_LIBRARY"})


def test_check_library_records_a_success_when_the_library_has_nothing_to_check() -> None:
    api = MagicMock()
    api.list_library_documents_for_check.return_value = []
    make_boundary(vbpl_adapter({}), api).handle(CHECK_MESSAGE, "corr-s2")
    api.post_discovery_success.assert_called_once()


def test_check_library_records_no_success_when_every_check_failed() -> None:
    api = MagicMock()
    api.list_library_documents_for_check.return_value = [VBPL_DOC]
    adapter = vbpl_adapter({VBPL_DOC["sourceUrl"]: SourceUnavailableError("SOURCE_UNAVAILABLE")})
    make_boundary(adapter, api).handle(CHECK_MESSAGE, "corr-s3")
    api.post_discovery_success.assert_not_called()


def test_discover_trims_an_overlong_title_and_drops_an_overlong_number() -> None:
    api = api_with_state()
    long_candidate = RawCandidate("CONG_BAO", "1", "9" * 201, "Luật " + "x" * 2500, "Luật", None, "2026-12-01", None, "https://congbao.chinhphu.vn/van-ban/a-1.htm")
    make_boundary(FakeAdapter(DiscoveryPage((long_candidate,), "2026-12-01")), api).handle(discover_message(), "corr-n1")
    posted = api.post_discovery_page.call_args.args[0]["candidates"][0]
    assert len(posted["title"]) == 2000
    assert posted["documentNumber"] is None


def test_discover_skips_candidates_the_api_would_reject_and_still_posts_the_rest() -> None:
    api = api_with_state()
    good = raw("1", "Luật Trí tuệ nhân tạo", document_type="Luật")
    http_url = RawCandidate("CONG_BAO", "2", None, "Luật A", "Luật", None, None, None, "http://congbao.chinhphu.vn/van-ban/a-2.htm")
    long_id = RawCandidate("CONG_BAO", "7" * 201, None, "Luật B", "Luật", None, None, None, "https://congbao.chinhphu.vn/van-ban/b-3.htm")
    make_boundary(FakeAdapter(DiscoveryPage((good, http_url, long_id), "2026-12-01")), api).handle(discover_message(), "corr-n2")
    posted = api.post_discovery_page.call_args.args[0]["candidates"]
    assert [item["externalId"] for item in posted] == ["1"]


def test_a_rejected_api_callback_records_api_rejected_and_fails_loudly() -> None:
    api = api_with_state()
    api.post_discovery_page.side_effect = WorkerCallbackError("rejected", status_code=422)
    adapter = FakeAdapter(DiscoveryPage((raw("1", "Luật Trí tuệ nhân tạo", document_type="Luật"),), "2026-12-01"))
    with pytest.raises(NonRetryableAgentBoundaryError):
        make_boundary(adapter, api).handle(discover_message(), "corr-c1")
    api.post_discovery_failure.assert_called_once_with({"source": "CONG_BAO", "jobKind": "DISCOVER", "failureCode": "API_REJECTED"})


def test_an_unavailable_api_records_api_unavailable_and_retries_on_the_next_tick() -> None:
    api = api_with_state()
    api.post_discovery_page.side_effect = WorkerCallbackError("down")
    adapter = FakeAdapter(DiscoveryPage((raw("1", "Luật Trí tuệ nhân tạo", document_type="Luật"),), "2026-12-01"))
    result = make_boundary(adapter, api).handle(discover_message(), "corr-c2")
    assert result["status"] == "FAILED" and result["failureCode"] == "API_UNAVAILABLE"
    api.post_discovery_failure.assert_called_once_with({"source": "CONG_BAO", "jobKind": "DISCOVER", "failureCode": "API_UNAVAILABLE"})


# --- VBPL backfill --------------------------------------------------------------------------------------------

from tools.legal.discovery.models import BackfillBatch  # noqa: E402

BACKFILL_MESSAGE = {"source": "VBPL", "jobKind": "BACKFILL"}


def vbpl_candidate(external_id: str, title: str = "Luật Trí tuệ nhân tạo", status: str = "Còn hiệu lực") -> RawCandidate:
    return RawCandidate(
        source="VBPL",
        external_id=external_id,
        document_number="134/2025/QH15",
        title=title,
        document_type="Luật",
        issuing_body="Quốc hội",
        issued_date="2025-06-01",
        effective_date="2026-01-01",
        source_url=f"https://vbpl.vn/van-ban/chi-tiet/luat-tri-tue-nhan-tao--{external_id}",
        effect_status=status,
    )


class FakeBackfillAdapter:
    source = "VBPL"

    def __init__(self, result: BackfillBatch | Exception) -> None:
        self._result = result
        self.calls: list[tuple[str | None, int]] = []

    def backfill_batch(self, cursor, *, max_gateway_reads, relevance):
        self.calls.append((cursor, max_gateway_reads))
        if isinstance(self._result, Exception):
            raise self._result
        return self._result


def backfill_api(run_state: str | None = "RUNNING", cursor: str | None = "1:100") -> MagicMock:
    api = MagicMock()
    api.get_discovery_job_state.return_value = {"cursor": cursor, "runState": run_state}
    api.post_discovery_page.return_value = {"created": 1, "merged": 0, "skipped": 0}
    return api


def one_batch() -> BackfillBatch:
    return BackfillBatch((vbpl_candidate("7001"),), "1:300", False, 200, 3, 1)


def test_backfill_is_only_accepted_for_vbpl() -> None:
    with pytest.raises(NonRetryableAgentBoundaryError):
        make_boundary(FakeAdapter(), MagicMock()).handle({"source": "CONG_BAO", "jobKind": "BACKFILL"}, "corr-b0")


def test_a_running_backfill_posts_the_batch_the_cursor_progress_and_the_finished_flag_in_one_call() -> None:
    api = backfill_api()
    adapter = FakeBackfillAdapter(one_batch())
    result = make_boundary(adapter, api).handle(BACKFILL_MESSAGE, "corr-b1")
    assert adapter.calls == [("1:100", 100)]
    api.post_discovery_page.assert_called_once()
    payload = api.post_discovery_page.call_args.args[0]
    assert payload["source"] == "VBPL" and payload["jobKind"] == "BACKFILL"
    assert payload["nextCursor"] == "1:300"
    assert payload["finished"] is False
    assert payload["progress"] == {"scannedUrls": 200, "gatewayReads": 3, "skippedDocuments": 1}
    assert [item["externalId"] for item in payload["candidates"]] == ["7001"]
    assert result["status"] == "COMPLETED"


def test_a_candidate_payload_carries_the_effect_status() -> None:
    api = backfill_api()
    make_boundary(FakeBackfillAdapter(one_batch()), api).handle(BACKFILL_MESSAGE, "corr-b2")
    assert api.post_discovery_page.call_args.args[0]["candidates"][0]["effectStatus"] == "Còn hiệu lực"


def test_the_last_batch_posts_finished_true() -> None:
    api = backfill_api()
    batch = BackfillBatch((), "4:5000", True, 5000, 0, 0)
    make_boundary(FakeBackfillAdapter(batch), api).handle(BACKFILL_MESSAGE, "corr-b3")
    assert api.post_discovery_page.call_args.args[0]["finished"] is True


@pytest.mark.parametrize("run_state", ["STOPPED", "FINISHED", None])
def test_a_backfill_that_is_not_running_does_no_work(run_state) -> None:
    api = backfill_api(run_state)
    adapter = FakeBackfillAdapter(one_batch())
    result = make_boundary(adapter, api).handle(BACKFILL_MESSAGE, "corr-b4")
    assert adapter.calls == []
    api.post_discovery_page.assert_not_called()
    api.post_discovery_failure.assert_not_called()
    assert result["status"] == "STOPPED"


def test_too_many_gateway_failures_record_the_failure_and_return_failed() -> None:
    api = backfill_api()
    adapter = FakeBackfillAdapter(SourceUnavailableError("BACKFILL_TOO_MANY_FAILURES"))
    result = make_boundary(adapter, api).handle(BACKFILL_MESSAGE, "corr-b5")
    assert result["status"] == "FAILED"
    api.post_discovery_failure.assert_called_once_with(
        {"source": "VBPL", "jobKind": "BACKFILL", "failureCode": "BACKFILL_TOO_MANY_FAILURES"}
    )
    api.post_discovery_page.assert_not_called()


def test_a_changed_sitemap_records_its_failure_and_fails_loudly() -> None:
    api = backfill_api()
    adapter = FakeBackfillAdapter(SourceRejectedError("SITEMAP_SHAPE_CHANGED"))
    with pytest.raises(NonRetryableAgentBoundaryError):
        make_boundary(adapter, api).handle(BACKFILL_MESSAGE, "corr-b6")
    api.post_discovery_failure.assert_called_once_with(
        {"source": "VBPL", "jobKind": "BACKFILL", "failureCode": "SITEMAP_SHAPE_CHANGED"}
    )


def test_a_candidate_the_api_would_reject_is_skipped_without_blocking_the_batch() -> None:
    api = backfill_api()
    bad = vbpl_candidate("7002")
    bad = RawCandidate(**{**bad.__dict__, "source_url": "http://vbpl.vn/insecure"})
    batch = BackfillBatch((vbpl_candidate("7001"), bad), "1:300", False, 10, 2, 0)
    make_boundary(FakeBackfillAdapter(batch), api).handle(BACKFILL_MESSAGE, "corr-b7")
    assert [item["externalId"] for item in api.post_discovery_page.call_args.args[0]["candidates"]] == ["7001"]


RUN_STARTED = "2026-12-09T08:00:00.000Z"


def running_api(cursor: str | None = "1:100", run_started: str | None = RUN_STARTED) -> MagicMock:
    api = backfill_api("RUNNING", cursor)
    api.get_discovery_job_state.return_value = {"cursor": cursor, "runState": "RUNNING", "runStartedAt": run_started}
    return api


def test_the_posted_page_names_the_cursor_its_batch_started_from() -> None:
    api = running_api("1:100")
    make_boundary(FakeBackfillAdapter(one_batch()), api).handle(BACKFILL_MESSAGE, "corr-s1")
    assert api.post_discovery_page.call_args.args[0]["fromCursor"] == "1:100"


def test_the_first_batch_posts_a_null_starting_cursor() -> None:
    api = running_api(None)
    make_boundary(FakeBackfillAdapter(one_batch()), api).handle(BACKFILL_MESSAGE, "corr-s2")
    assert "fromCursor" in api.post_discovery_page.call_args.args[0]
    assert api.post_discovery_page.call_args.args[0]["fromCursor"] is None


def test_a_command_for_a_position_that_has_moved_on_does_nothing() -> None:
    api = running_api("1:300")
    adapter = FakeBackfillAdapter(one_batch())
    message = {**BACKFILL_MESSAGE, "runStartedAt": RUN_STARTED, "fromCursor": "1:100"}
    result = make_boundary(adapter, api).handle(message, "corr-s3")
    assert adapter.calls == []
    api.post_discovery_page.assert_not_called()
    assert result["status"] == "STALE"


def test_a_command_from_an_earlier_run_does_nothing() -> None:
    api = running_api("1:100", run_started="2026-12-09T09:00:00.000Z")
    adapter = FakeBackfillAdapter(one_batch())
    message = {**BACKFILL_MESSAGE, "runStartedAt": RUN_STARTED, "fromCursor": "1:100"}
    result = make_boundary(adapter, api).handle(message, "corr-s4")
    assert adapter.calls == []
    assert result["status"] == "STALE"


def test_a_command_that_matches_the_run_and_position_runs_the_batch() -> None:
    api = running_api("1:100")
    adapter = FakeBackfillAdapter(one_batch())
    message = {**BACKFILL_MESSAGE, "runStartedAt": RUN_STARTED, "fromCursor": "1:100"}
    result = make_boundary(adapter, api).handle(message, "corr-s5")
    assert adapter.calls == [("1:100", 100)]
    assert result["status"] == "COMPLETED"


def test_a_first_command_with_a_null_cursor_matches_a_job_that_has_not_moved() -> None:
    api = running_api(None)
    adapter = FakeBackfillAdapter(one_batch())
    message = {**BACKFILL_MESSAGE, "runStartedAt": RUN_STARTED, "fromCursor": None}
    assert make_boundary(adapter, api).handle(message, "corr-s6")["status"] == "COMPLETED"
