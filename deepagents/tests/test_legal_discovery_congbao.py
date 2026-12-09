"""Công báo RSS adapter, driven by the recorded feed and detail-page fixtures."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from tools.legal.discovery.adapters.congbao import BASELINE_MANIFEST, CongBaoAdapter
from tools.legal.discovery.http_client import PoliteHttpClient, SourceRejectedError

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "legal_discovery"
RSS_URL = "https://congbao.chinhphu.vn/cac-van-ban-moi-ban-hanh.rss"
RSS = (FIXTURES / "congbao_rss.xml").read_bytes()
DETAIL = (FIXTURES / "congbao_detail.html").read_bytes()
NO_NUMBER_URL = "https://congbao.chinhphu.vn/van-ban/cong-van-trao-doi-999999.htm"


def rss_with_no_number_item() -> bytes:
    item = (
        "<item><title></title><description><![CDATA[Trao đổi về hướng dẫn]]></description>"
        f"<pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate><link>{NO_NUMBER_URL}</link><guid>{NO_NUMBER_URL}</guid></item>"
    )
    return RSS.replace(b"</channel>", item.encode("utf-8") + b"</channel>")


class FakeClient:
    """Stands in for PoliteHttpClient: serves canned bytes by URL and records every URL asked for."""

    def __init__(self, pages: dict[str, bytes | Exception]) -> None:
        self._pages = pages
        self.urls: list[str] = []

    def get(self, url: str, *, expected_content_types: tuple[str, ...]) -> bytes:
        self.urls.append(url)
        page = self._pages[url]
        if isinstance(page, Exception):
            raise page
        return page


def test_baseline_checks_manifest_number_against_gazette_properties(monkeypatch, tmp_path) -> None:
    # The official detail page supplies metadata while the pinned manifest supplies identity.
    url = "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-428-2026-nd-cp-472057.htm"
    manifest = tmp_path / BASELINE_MANIFEST.name
    monkeypatch.setattr("tools.legal.discovery.adapters.congbao.BASELINE_MANIFEST", manifest)
    manifest.write_text(
        f'{{"documents":[{{"number":"428-2026-ND-CP","sourcePage":"{url}"}}]}}', encoding="utf-8"
    )
    adapter = CongBaoAdapter(FakeClient({url: DETAIL.replace(b"Nguy&#x1EC5;n V&#x10", b"Signer")}))
    (candidate,) = adapter.discover_baseline()
    assert candidate.external_id == "472057"
    assert candidate.title == "Về kinh doanh casino"
    assert candidate.issued_date == "2026-11-30"

    manifest.write_text(
        f'{{"documents":[{{"number":"429-2026-ND-CP","sourcePage":"{url}"}}]}}', encoding="utf-8"
    )
    with pytest.raises(SourceRejectedError, match="429-2026-ND-CP") as error:
        adapter.discover_baseline()
    assert error.value.code == "CONGBAO_BASELINE_NUMBER_MISMATCH"


def test_discover_parses_every_item_of_the_recorded_feed() -> None:
    page = CongBaoAdapter(FakeClient({RSS_URL: RSS})).discover(None)
    assert len(page.candidates) == 20
    first = page.candidates[0]
    assert first.source == "CONG_BAO"
    assert first.external_id == "472074"
    assert first.document_number == "120/2026/VBHN-ND-NHNN"
    assert first.document_type == "Văn bản hợp nhất"
    assert first.title.startswith("Hợp nhất Nghị định Quy định chi tiết một số điều của Luật Phòng, chống rửa tiền")
    assert first.source_url.endswith("van-ban-hop-nhat-so-120-2026-vbhn-nd-nhnn-472074.htm")


def test_discover_reads_numbers_without_a_year() -> None:
    page = CongBaoAdapter(FakeClient({RSS_URL: RSS})).discover(None)
    by_id = {c.external_id: c for c in page.candidates}
    decision = next(c for c in page.candidates if "quyet-dinh-so-2335-qd-ttg" in c.source_url)
    assert decision.document_number == "2335/QD-TTG"
    assert decision.document_type == "Quyết định"
    assert by_id[decision.external_id] is decision


def test_discover_sets_the_next_cursor_to_the_newest_pub_date() -> None:
    page = CongBaoAdapter(FakeClient({RSS_URL: RSS})).discover(None)
    assert page.next_cursor == "2026-12-01"


def test_discover_skips_items_older_than_the_cursor_but_keeps_same_day_items() -> None:
    dates = re.findall(rb"<pubDate>\w+, (\d\d) (\w{3}) (\d{4})", RSS)
    months = {b"Nov": 11, b"Dec": 12}
    iso = [f"{int(y)}-{months[m]:02d}-{int(d):02d}" for d, m, y in dates]
    expected = sum(1 for value in iso if value >= "2026-11-30")
    page = CongBaoAdapter(FakeClient({RSS_URL: RSS})).discover("2026-11-30")
    assert len(page.candidates) == expected
    assert 0 < expected < 20
    assert page.next_cursor == "2026-12-01"


def test_discover_keeps_the_cursor_when_nothing_is_newer() -> None:
    page = CongBaoAdapter(FakeClient({RSS_URL: RSS})).discover("2026-12-05")
    assert page.candidates == ()
    assert page.next_cursor == "2026-12-05"


def test_discover_fetches_no_detail_page_when_every_item_has_a_number() -> None:
    client = FakeClient({RSS_URL: RSS})
    CongBaoAdapter(client).discover(None)
    assert client.urls == [RSS_URL]


def test_discover_fetches_the_detail_page_only_for_an_item_without_a_number() -> None:
    client = FakeClient({RSS_URL: rss_with_no_number_item(), NO_NUMBER_URL: DETAIL})
    page = CongBaoAdapter(client).discover(None)
    assert client.urls == [RSS_URL, NO_NUMBER_URL]
    recovered = next(c for c in page.candidates if c.external_id == "999999")
    assert recovered.document_number == "428/2026/NĐ-CP"
    assert recovered.issuing_body == "CHÍNH PHỦ"


def test_discover_keeps_an_item_with_no_number_when_the_detail_page_fails() -> None:
    client = FakeClient({RSS_URL: rss_with_no_number_item(), NO_NUMBER_URL: SourceRejectedError("HTTP_404")})
    page = CongBaoAdapter(client).discover(None)
    kept = next(c for c in page.candidates if c.external_id == "999999")
    assert kept.document_number is None
    assert kept.title == "Trao đổi về hướng dẫn"


def test_discover_raises_source_rejected_when_the_body_is_html_not_rss() -> None:
    class HtmlSession:
        def get(self, url, **kwargs):
            class Response:
                status_code = 200
                headers = {"Content-Type": "text/html; charset=utf-8"}

                def iter_content(self, chunk_size=65536):
                    yield b"<html>blocked</html>"

                def close(self):
                    pass

            return Response()

    client = PoliteHttpClient(
        allowed_hosts=frozenset({"congbao.chinhphu.vn"}),
        max_bytes=1024 * 1024,
        min_interval_seconds=0.0,
        session=HtmlSession(),
    )
    with pytest.raises(SourceRejectedError) as raised:
        CongBaoAdapter(client).discover(None)
    assert raised.value.code == "CONTENT_TYPE_NOT_ALLOWED"


def test_discover_raises_source_rejected_when_the_feed_is_not_valid_xml() -> None:
    with pytest.raises(SourceRejectedError) as raised:
        CongBaoAdapter(FakeClient({RSS_URL: b"<rss><channel>"})).discover(None)
    assert raised.value.code == "RSS_PARSE_FAILED"


def test_check_update_is_unsupported_because_the_site_shows_no_effect_status() -> None:
    with pytest.raises(SourceRejectedError) as raised:
        CongBaoAdapter(FakeClient({})).check_update("https://congbao.chinhphu.vn/van-ban/x-1.htm")
    assert raised.value.code == "CONGBAO_CHECK_UNSUPPORTED"


def test_discover_raises_rss_shape_changed_when_the_xml_is_not_an_rss_feed() -> None:
    body = b"<html><body><channel><item><link>x</link></item></channel></body></html>"
    with pytest.raises(SourceRejectedError) as raised:
        CongBaoAdapter(FakeClient({RSS_URL: body})).discover(None)
    assert raised.value.code == "RSS_SHAPE_CHANGED"


def test_discover_raises_rss_shape_changed_when_items_exist_but_none_can_be_read() -> None:
    body = b"<rss><channel><item><title>x</title></item><item><link>https://congbao.chinhphu.vn/other</link></item></channel></rss>"
    with pytest.raises(SourceRejectedError) as raised:
        CongBaoAdapter(FakeClient({RSS_URL: body})).discover(None)
    assert raised.value.code == "RSS_SHAPE_CHANGED"


def test_discover_accepts_a_feed_with_no_items_as_a_quiet_day() -> None:
    page = CongBaoAdapter(FakeClient({RSS_URL: b"<rss><channel></channel></rss>"})).discover("2026-12-01")
    assert page.candidates == () and page.next_cursor == "2026-12-01"
