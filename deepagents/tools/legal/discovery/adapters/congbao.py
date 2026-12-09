"""Công báo điện tử adapter: discovers newly published documents from the official RSS feed."""

from __future__ import annotations

import html
import json
import re
from datetime import datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from xml.etree.ElementTree import ParseError

from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException
from structlog import get_logger

from tools.legal.discovery.http_client import PoliteHttpClient, SourceError, SourceRejectedError
from tools.legal.discovery.models import DiscoveryPage, RawCandidate, UpdateObservation
from tools.legal.discovery.relevance import normalize_text

logger = get_logger(__name__)

CONGBAO_HOST = "congbao.chinhphu.vn"
RSS_URL = f"https://{CONGBAO_HOST}/cac-van-ban-moi-ban-hanh.rss"
SOURCE = "CONG_BAO"
# Use the same pinned references as the checked-in PDFs to avoid a second list drifting.
BASELINE_MANIFEST = Path(__file__).resolve().parents[4] / "evals" / "corpora" / "vn-cong-bao-v1" / "manifest.json"

_ITEM_URL = re.compile(r"/van-ban/(?P<slug>.+)-(?P<id>\d+)(?:/\d+)?\.htm$")
_TYPED_SLUG = re.compile(r"^(?P<type>[a-z-]+?)-so-(?P<number>.+)$")
_YEAR = re.compile(r"^\d{4}$")
_DOCUMENT_TYPES = {
    "luat": "Luật",
    "bo-luat": "Bộ luật",
    "phap-lenh": "Pháp lệnh",
    "nghi-quyet": "Nghị quyết",
    "nghi-dinh": "Nghị định",
    "thong-tu": "Thông tư",
    "thong-tu-lien-tich": "Thông tư liên tịch",
    "quyet-dinh": "Quyết định",
    "chi-thi": "Chỉ thị",
    "van-ban-hop-nhat": "Văn bản hợp nhất",
}


class CongBaoAdapter:
    """Reads the Công báo "văn bản mới ban hành" feed; number and type come from the item link slug."""

    source = SOURCE

    def __init__(self, client: PoliteHttpClient, *, rss_url: str = RSS_URL) -> None:
        self._client = client
        self._rss_url = rss_url

    def discover_baseline(self) -> tuple[RawCandidate, ...]:
        """Business purpose: Recover the selected baseline laws even after they leave the Gazette feed.

        Business rules:
        - The pinned manifest selects the documents; the Gazette confirms the number and supplies review metadata.
        - A different number or missing official title fails the batch so an incomplete baseline is never marked done.

        Execution flow:
        1. Read the baseline references from the corpus manifest.
        2. Read and verify each reference using the same bounded Gazette client as RSS.

        Failure cases:
        - Reject an invalid manifest or mismatched detail page; propagate source outages for a later retry.

        Side effects:
        - Reads the local manifest and the official detail pages; does not download PDFs or change the library.
        """
        try:
            documents = json.loads(BASELINE_MANIFEST.read_text(encoding="utf-8"))["documents"]
            references = tuple((doc["number"], doc["sourcePage"]) for doc in documents)
            if not references or any(not isinstance(number, str) or not isinstance(url, str) for number, url in references):
                raise ValueError("missing or invalid Gazette references")
        except (OSError, KeyError, TypeError, ValueError) as exc:
            raise SourceRejectedError("CONGBAO_BASELINE_MANIFEST_INVALID") from exc

        return tuple(self._verify_baseline_document(number, url) for number, url in references)

    def _verify_baseline_document(self, expected_number: str, url: str) -> RawCandidate:
        """Business purpose: Use the Gazette's own metadata for a selected document in the review queue.

        Business rules:
        - The detail page must assert the selected number. Diacritics and number separators may differ.
        - The Gazette document ID also identifies the same document when it arrives through RSS.

        Execution flow:
        1. Validate the document URL and load its Gazette properties.
        2. Compare its number to the manifest and map the type, title, issuer and dates.

        Failure cases:
        - Reject an invalid URL, missing properties, invalid dates or a number mismatch.

        Side effects:
        - One bounded HTTPS read from the Gazette; no writes.
        """
        link = _ITEM_URL.search(url)
        if link is None:
            raise SourceRejectedError("CONGBAO_BASELINE_URL_INVALID", expected_number)
        page = self._client.get(url, expected_content_types=("html",))
        text = _page_text(page.decode("utf-8", errors="replace"))
        properties = re.search(
            r"Loại văn bản (.+?) Số, ký hiệu (\S+) Cơ quan ban hành (.+?) "
            r"Ngày ban hành (\S+) Trích yếu (.+?) Người ký ",
            text,
        )
        if properties is None:
            raise SourceRejectedError("CONGBAO_BASELINE_DETAIL_INVALID", expected_number)
        kind, number, issuer, issued, title = properties.groups()
        # The manifest uses hyphens and the page uses the signed document's slash-separated number.
        if re.sub(r"[^a-z0-9]", "", normalize_text(number)) != re.sub(r"[^a-z0-9]", "", normalize_text(expected_number)):
            raise SourceRejectedError("CONGBAO_BASELINE_NUMBER_MISMATCH", expected_number)
        effective = re.search(r"Ngày hiệu lực (\d{2}/\d{2}/\d{4})", text[properties.end():])
        try:
            issued_date = datetime.strptime(issued, "%d/%m/%Y").date().isoformat()
            effective_date = datetime.strptime(effective.group(1), "%d/%m/%Y").date().isoformat() if effective else None
        except ValueError as exc:
            raise SourceRejectedError("CONGBAO_BASELINE_DETAIL_INVALID", expected_number) from exc
        return RawCandidate(SOURCE, link.group("id"), number, title, kind, issuer, issued_date, effective_date, url)

    def discover(self, cursor: str | None) -> DiscoveryPage:
        """Business purpose: Find documents the Công báo has newly published so an administrator can consider
        adding them to the legal library.

        Business rules:
        - The RSS feed is the only page fetched; a document's number and type are read from its link slug.
        - The feed's publication date has day granularity, so only items older than the cursor are skipped and
          same-day items are re-reported (the API upsert is idempotent).
        - An item without a number is kept; its detail page is fetched once to recover the number, and a failed
          detail fetch never drops the item.
        - Items with no link or no title are skipped.

        Execution flow:
        1. Fetch and parse the feed.
        2. For each item skip those older than the cursor, parse slug, type, title and publication date.
        3. Enrich an item lacking a number from its detail page.
        4. Return the candidates and the newest publication date as the next cursor.

        Failure cases:
        - SourceRejectedError RSS_PARSE_FAILED when the body is not valid RSS XML, and RSS_SHAPE_CHANGED when it is
          not an RSS document with a channel or when items exist but none can be read (the layout changed and a
          silent empty result would hide it); an empty channel is a quiet day. Client errors (host, size,
          content type, unavailable source) propagate unchanged and the caller keeps the old cursor.

        Side effects:
        - One HTTP GET for the feed plus one per item lacking a number; read-only, no persistence.
        """
        body = self._client.get(self._rss_url, expected_content_types=("xml",))
        try:
            root = ElementTree.fromstring(body)
        except (ParseError, DefusedXmlException) as exc:
            raise SourceRejectedError("RSS_PARSE_FAILED", "Công báo feed is not valid XML") from exc

        if root.tag != "rss" or root.find("channel") is None:
            raise SourceRejectedError("RSS_SHAPE_CHANGED", "Công báo feed is not an RSS document with a channel")

        candidates: list[RawCandidate] = []
        newest = cursor
        items = root.findall("./channel/item")
        readable = 0
        for item in items:
            candidate = self._read_item(item)
            if candidate is None:
                continue
            readable += 1
            published = candidate.issued_date
            if cursor and published and published < cursor:
                continue
            if candidate.document_number is None:
                candidate = self._enrich_from_detail(candidate)
            candidates.append(candidate)
            if published and (newest is None or published > newest):
                newest = published
        if items and readable == 0:
            raise SourceRejectedError("RSS_SHAPE_CHANGED", "No Công báo feed item could be read; the feed layout changed")
        return DiscoveryPage(candidates=tuple(candidates), next_cursor=newest)

    def check_update(self, document_ref: str) -> UpdateObservation:
        """Business purpose: Report that Công báo documents cannot be re-checked for legal effect, so a library
        document is never given a status the site does not state.

        Business rules:
        - The Công báo detail page shows no legal-effect status, so this source supports discovery only.

        Execution flow:
        1. Always reject the request.

        Failure cases:
        - Raises SourceRejectedError CONGBAO_CHECK_UNSUPPORTED; the scheduler keeps this job disabled.

        Side effects:
        - None: no network or persistence.
        """
        raise SourceRejectedError("CONGBAO_CHECK_UNSUPPORTED", f"{document_ref}: Công báo exposes no effect status")

    def _read_item(self, item) -> RawCandidate | None:
        """Business purpose: Turn one feed item into a candidate using only what the feed states.

        Business rules:
        - The title is the item description because the feed leaves its title empty.
        - Number and type come from the link slug; the publication date stands in for the issue date.

        Execution flow:
        1. Read link, description/title and publication date.
        2. Parse the slug into id, type and number.

        Failure cases:
        - Returns None (item skipped, logged) when the link or title is missing or the link is not a
          Công báo document URL.

        Side effects:
        - Logs a warning for a skipped item; otherwise pure.
        """
        link = (item.findtext("link") or item.findtext("guid") or "").strip()
        title = (item.findtext("description") or item.findtext("title") or "").strip()
        match = _ITEM_URL.search(link)
        if not link or not title or not match:
            logger.warning("CONGBAO_ITEM_SKIPPED", link=link or None)
            return None
        typed = _TYPED_SLUG.match(match.group("slug"))
        document_type = _DOCUMENT_TYPES.get(typed.group("type")) if typed else None
        return RawCandidate(
            source=SOURCE,
            external_id=match.group("id"),
            document_number=_format_number(typed.group("number")) if typed else None,
            title=title,
            document_type=document_type,
            issuing_body=None,
            issued_date=_publication_date(item.findtext("pubDate")),
            effective_date=None,
            source_url=link,
        )

    def _enrich_from_detail(self, candidate: RawCandidate) -> RawCandidate:
        """Business purpose: Recover a document's number, type and issuing body from its detail page when the
        feed link did not state them.

        Business rules:
        - Only used for an item without a number; any failure leaves the candidate unchanged.

        Execution flow:
        1. Fetch the detail page.
        2. Read number, type and issuing body from its property block and return an enriched copy.

        Failure cases:
        - A source error (rejected or unavailable) is swallowed and the original candidate is returned.

        Side effects:
        - One HTTP GET to the candidate's detail URL.
        """
        try:
            page = self._client.get(candidate.source_url, expected_content_types=("html",))
        except SourceError:
            return candidate
        text = _page_text(page.decode("utf-8", errors="replace"))
        number = re.search(r"Số, ký hiệu\s+(\S+)", text)
        body = re.search(r"Cơ quan ban hành\s+(.+?)\s+Ngày ban hành", text)
        kind = re.search(r"Loại văn bản\s+(.+?)\s+Số, ký hiệu", text)
        return RawCandidate(
            source=candidate.source,
            external_id=candidate.external_id,
            document_number=number.group(1) if number else None,
            title=candidate.title,
            document_type=candidate.document_type or (kind.group(1) if kind else None),
            issuing_body=body.group(1) if body else None,
            issued_date=candidate.issued_date,
            effective_date=candidate.effective_date,
            source_url=candidate.source_url,
        )


def _format_number(slug_number: str) -> str | None:
    """Business purpose: Rebuild a readable document number from a Công báo slug (`428-2026-nd-cp`).

    Business rules:
    - The number starts with digits, may carry a 4-digit year, and must end with an issuer suffix; numbers
      without a year (Prime Minister decisions) are valid. Diacritics are not recoverable from a slug, so the
      suffix is upper-cased ASCII; the API normalizes both forms to the same key.

    Execution flow:
    1. Split on dashes, require a numeric first token.
    2. Take an optional year token, then join the remaining tokens as the suffix.

    Failure cases:
    - Returns None when there is no numeric start or no suffix.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    tokens = slug_number.split("-")
    if not tokens or not tokens[0].isdigit():
        return None
    rest = tokens[1:]
    year = rest.pop(0) if rest and _YEAR.match(rest[0]) else None
    if not rest:
        return None
    suffix = "-".join(token.upper() for token in rest)
    return f"{tokens[0]}/{year}/{suffix}" if year else f"{tokens[0]}/{suffix}"


def _publication_date(value: str | None) -> str | None:
    """Business purpose: Normalize the feed's RFC 822 publication date to a sortable ISO date for the cursor.

    Business rules:
    - Only the calendar date is kept, because the feed has day granularity.

    Execution flow:
    1. Parse the date text and return its ISO date.

    Failure cases:
    - Returns None when the value is missing or unparseable; such an item is never skipped by the cursor.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    if not value:
        return None
    try:
        return parsedate_to_datetime(value.strip()).date().isoformat()
    except (TypeError, ValueError):
        return None


def _page_text(page_html: str) -> str:
    """Business purpose: Reduce a detail page to plain text so its labelled properties can be read.

    Business rules:
    - Scripts and styles are dropped; entities are decoded; whitespace is collapsed.

    Execution flow:
    1. Remove script/style blocks and tags, decode entities, collapse whitespace.

    Failure cases:
    - No exception for malformed markup: unparseable HTML degrades to whatever text survives tag removal.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    without_code = re.sub(r"<(script|style).*?</\1>", " ", page_html, flags=re.S | re.I)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", without_code))).strip()
