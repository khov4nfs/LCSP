"""VBPL backfill adapter: sitemap reading, slug pre-filter, gateway reads, cursor and failure rules."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tools.legal.discovery.adapters.vbpl import VbplAdapter
from tools.legal.discovery.factory import SOURCE_SETTINGS
from tools.legal.discovery.http_client import SourceRejectedError, SourceUnavailableError
from tools.legal.discovery.relevance import RelevanceFilter

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "legal_discovery"
CONFIG_PATH = Path(__file__).resolve().parents[1] / "config" / "legal_discovery_relevance.json"
SITEMAP_1 = (FIXTURES / "vbpl_sitemap_1.xml").read_bytes()
SITEMAP_HTML = (FIXTURES / "vbpl_sitemap_not_xml.html").read_bytes()

PORTAL = "https://vbpl.vn/van-ban/chi-tiet/"
GATEWAY = "https://vbpl-bientap-gateway.moj.gov.vn/api/qtdc/public/doc/"
NUMERIC_URL = f"{PORTAL}nghi-dinh-so-13-2023-nd-cp-ve-bao-ve-du-lieu-ca-nhan--7001"
UUID_ID = "a1b2c3d4-e982-11f1-a8a2-ef59769cc750"
UUID_URL = f"{PORTAL}luat-tri-tue-nhan-tao--{UUID_ID}"
ENCODED_URL = f"{PORTAL}thong-tu-quy-dinh-ve-an-to%C3%A0n-th%C3%B4ng-tin--7002"
LOCAL_URL = f"{PORTAL}quyet-dinh-so-12-2023-qd-ubnd-ve-chuyen-doi-so--7003"
DOCUMENT_URLS_IN_FIXTURE = 28  # the fixture also holds 3 site pages that are not documents
FIXTURE_SIZE_INDEX = {NUMERIC_URL: 12, UUID_URL: 13, ENCODED_URL: 26, LOCAL_URL: 27}


def sitemap_url(index: int) -> str:
    return f"https://vbpl.vn/sitemap/{index}.xml"


def gateway_json(
    title: str,
    *,
    number: str | None = "13/2023/ND-CP",
    status: str | None = "Còn hiệu lực",
    content: str | None = "<html><body><p>Nội dung văn bản</p></body></html>",
    doc_type: str = "Nghị định",
    agency: str = "Chính phủ",
) -> bytes:
    data: dict = {
        "title": title,
        "docNum": number,
        "docType": {"name": doc_type},
        "agencyName": agency,
        "issueDate": "2023-04-17T00:00:00",
        "effFrom": "2023-07-01T00:00:00",
    }
    if status is not None:
        data["effStatus"] = {"name": status}
    if content is not None:
        data["documentContent"] = {"content": content}
    return json.dumps({"data": data}).encode("utf-8")


class FakeClient:
    """Serves canned bytes by URL, records every URL asked for, and raises the stored exception when given one."""

    def __init__(self, pages: dict[str, bytes | Exception]) -> None:
        self._pages = pages
        self.urls: list[str] = []

    def get(self, url: str, *, expected_content_types: tuple[str, ...]) -> bytes:
        self.urls.append(url)
        page = self._pages[url]
        if isinstance(page, Exception):
            raise page
        return page

    @property
    def gateway_urls(self) -> list[str]:
        return [url for url in self.urls if url.startswith(GATEWAY)]


def default_pages() -> dict[str, bytes | Exception]:
    return {
        sitemap_url(1): SITEMAP_1,
        f"{GATEWAY}7001": gateway_json("Nghị định về bảo vệ dữ liệu cá nhân"),
        f"{GATEWAY}{UUID_ID}": gateway_json("Luật Trí tuệ nhân tạo", number="134/2025/QH15", doc_type="Luật", agency="Quốc hội"),
        f"{GATEWAY}7002": gateway_json("Thông tư quy định về an toàn thông tin", number="09/2024/TT-BTTTT", doc_type="Thông tư", agency="Bộ Thông tin và Truyền thông"),
        f"{GATEWAY}7003": gateway_json("Quyết định về chuyển đổi số", number="12/2023/QĐ-UBND", doc_type="Quyết định", agency="Ủy ban nhân dân tỉnh"),
    }


def relevance(**backfill: int) -> RelevanceFilter:
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    config["backfill"] = {**config["backfill"], **backfill}
    return RelevanceFilter(config)


def run(client: FakeClient, cursor: str | None = None, *, budget: int = 100, filt: RelevanceFilter | None = None):
    return VbplAdapter(client).backfill_batch(cursor, max_gateway_reads=budget, relevance=filt or relevance())


def test_matches_only_document_slugs_before_any_gateway_request() -> None:
    client = FakeClient(default_pages())
    batch = run(client)
    # Only the four slugs that carry a tracked subject cost a gateway request; every other URL costs nothing.
    assert sorted(client.gateway_urls) == sorted([f"{GATEWAY}7001", f"{GATEWAY}{UUID_ID}", f"{GATEWAY}7002", f"{GATEWAY}7003"])
    assert batch.gateway_reads == 4
    assert batch.scanned_urls == DOCUMENT_URLS_IN_FIXTURE


def test_reads_numeric_and_uuid_ids_and_a_percent_encoded_slug() -> None:
    batch = run(FakeClient(default_pages()))
    assert {candidate.external_id for candidate in batch.candidates} == {"7001", UUID_ID, "7002"}


def test_a_candidate_carries_the_gateways_facts_and_the_portal_address() -> None:
    batch = run(FakeClient(default_pages()))
    candidate = next(item for item in batch.candidates if item.external_id == UUID_ID)
    assert candidate.source == "VBPL"
    assert candidate.source_url == UUID_URL
    assert candidate.document_number == "134/2025/QH15"
    assert candidate.title == "Luật Trí tuệ nhân tạo"
    assert candidate.document_type == "Luật"
    assert candidate.issuing_body == "Quốc hội"
    assert candidate.issued_date == "2023-04-17"
    assert candidate.effective_date == "2023-07-01"
    assert candidate.effect_status == "Còn hiệu lực"


def test_a_local_authority_document_is_skipped_and_counted() -> None:
    batch = run(FakeClient(default_pages()))
    assert all(candidate.external_id != "7003" for candidate in batch.candidates)
    assert batch.skipped_documents == 1


@pytest.mark.parametrize(
    ("label", "payload"),
    [
        ("not JSON", b"<html>blocked</html>"),
        ("no title", gateway_json("", number="1/2023/ND-CP")),
        ("no effect status", gateway_json("Nghị định A", status=None)),
        ("no content", gateway_json("Nghị định A", content=None)),
        ("blank content", gateway_json("Nghị định A", content="  ")),
    ],
)
def test_a_malformed_gateway_document_is_skipped_and_counted(label: str, payload: bytes) -> None:
    pages = default_pages()
    pages[f"{GATEWAY}7001"] = payload
    batch = run(FakeClient(pages))
    assert all(candidate.external_id != "7001" for candidate in batch.candidates), label
    assert batch.skipped_documents == 2  # the malformed document and the local-authority one


def test_the_batch_stops_at_its_budget_and_the_next_batch_resumes_without_repeats() -> None:
    pages = default_pages()
    first = run(FakeClient(pages), budget=2)
    assert not first.finished
    assert first.gateway_reads == 2
    # The budget ran out on reaching the third match, so the cursor points at it and nothing before it repeats.
    assert first.next_cursor == f"1:{FIXTURE_SIZE_INDEX[ENCODED_URL]}"
    rest = run(FakeClient(pages), first.next_cursor, budget=100)
    ids = [candidate.external_id for candidate in (*first.candidates, *rest.candidates)]
    assert sorted(ids) == sorted({"7001", UUID_ID, "7002"})
    assert len(ids) == len(set(ids))


def test_a_cursor_inside_the_file_starts_after_the_urls_already_examined() -> None:
    client = FakeClient(default_pages())
    batch = run(client, f"1:{FIXTURE_SIZE_INDEX[ENCODED_URL]}")
    assert client.gateway_urls == [f"{GATEWAY}7002", f"{GATEWAY}7003"]
    assert batch.scanned_urls == DOCUMENT_URLS_IN_FIXTURE - FIXTURE_SIZE_INDEX[ENCODED_URL]


def test_the_end_of_a_file_moves_the_cursor_to_the_next_file() -> None:
    batch = run(FakeClient(default_pages()))
    assert batch.next_cursor == "2:0"
    assert not batch.finished


def test_the_end_of_the_last_file_finishes_the_backfill() -> None:
    client = FakeClient({sitemap_url(4): SITEMAP_1, **default_pages()})
    batch = run(client, "4:0")
    assert batch.finished
    assert batch.next_cursor == f"4:{DOCUMENT_URLS_IN_FIXTURE}"


def test_starting_without_a_cursor_reads_the_first_file() -> None:
    client = FakeClient(default_pages())
    run(client, None)
    assert client.urls[0] == sitemap_url(1)


def test_a_run_of_consecutive_gateway_failures_stops_the_batch() -> None:
    pages = default_pages()
    for gateway_id in ("7001", UUID_ID, "7002", "7003"):
        pages[f"{GATEWAY}{gateway_id}"] = SourceUnavailableError("SOURCE_UNAVAILABLE", "down")
    with pytest.raises(SourceUnavailableError) as raised:
        run(FakeClient(pages), filt=relevance(maxConsecutiveFailures=2))
    assert raised.value.code == "BACKFILL_TOO_MANY_FAILURES"


def test_a_success_between_failures_resets_the_failure_run() -> None:
    pages = default_pages()
    pages[f"{GATEWAY}7001"] = SourceUnavailableError("SOURCE_UNAVAILABLE", "blip")
    pages[f"{GATEWAY}7002"] = SourceUnavailableError("SOURCE_UNAVAILABLE", "blip")
    batch = run(FakeClient(pages), filt=relevance(maxConsecutiveFailures=2))
    assert {candidate.external_id for candidate in batch.candidates} == {UUID_ID}


@pytest.mark.parametrize(
    "body",
    [
        SITEMAP_HTML,
        b'<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
        b'<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://vbpl.vn/gioi-thieu</loc></url></urlset>',
        b'<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://vbpl.vn/sitemap/9.xml</loc></sitemap></sitemapindex>',
    ],
)
def test_a_sitemap_that_is_not_a_document_list_stops_with_its_own_failure_code(body: bytes) -> None:
    with pytest.raises(SourceRejectedError) as raised:
        run(FakeClient({sitemap_url(1): body}))
    assert raised.value.code == "SITEMAP_SHAPE_CHANGED"


@pytest.mark.parametrize("cursor", ["", "abc", "5:0", "0:0", "1:-1", "1:x"])
def test_an_unreadable_cursor_is_rejected(cursor: str) -> None:
    with pytest.raises(SourceRejectedError) as raised:
        run(FakeClient(default_pages()), cursor)
    assert raised.value.code == "BACKFILL_CURSOR_INVALID"


def test_slug_matching_ignores_accents_case_and_percent_encoding_and_needs_a_whole_phrase() -> None:
    filt = relevance()
    assert filt.matches_slug("luat-tri-tue-nhan-tao")
    assert filt.matches_slug("thong-tu-quy-dinh-ve-an-to%C3%A0n-th%C3%B4ng-tin")
    assert filt.matches_slug("Nghi-Dinh-Ve-Bao-Ve-Du-Lieu-Ca-Nhan")
    assert not filt.matches_slug("quyet-dinh-ve-viec-phe-chuan-hang-dat")
    assert not filt.matches_slug("thong-tu-ve-phan-memory")  # "phan mem" is only the start of a longer word


def test_the_relevance_config_carries_the_backfill_settings() -> None:
    settings = RelevanceFilter.from_file(CONFIG_PATH).backfill
    assert settings.max_gateway_reads == 100
    assert settings.max_consecutive_failures == 10
    assert set(settings.excluded_number_suffixes) >= {"UBND", "HDND"}


def test_vbpl_may_read_the_portal_sitemaps_and_the_gateway_only() -> None:
    assert SOURCE_SETTINGS["VBPL"].allowed_hosts == frozenset({"vbpl.vn", "vbpl-bientap-gateway.moj.gov.vn"})


def test_a_cursor_past_the_end_of_a_file_that_shrank_moves_on_without_negative_counts() -> None:
    client = FakeClient(default_pages())
    batch = run(client, "1:99999")
    assert batch.scanned_urls == 0
    assert batch.gateway_reads == 0
    assert batch.next_cursor == "2:0"
    assert not batch.finished


def test_a_shrunk_last_file_still_finishes_the_backfill() -> None:
    client = FakeClient({sitemap_url(4): SITEMAP_1, **default_pages()})
    batch = run(client, "4:99999")
    assert batch.finished
    assert batch.scanned_urls == 0
