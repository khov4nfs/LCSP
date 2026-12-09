"""VBPL (national legal database) adapter: read-only effect-status and content checks for library documents.

VBPL exposes no stable, polite listing of new documents (see the recon note), so `discover` is unsupported and the
Công báo feed is the only discovery source.
"""

from __future__ import annotations

import json
import re
from urllib.parse import urlparse
from xml.etree.ElementTree import ParseError

from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException
from structlog import get_logger

from tools.legal.discovery.http_client import PoliteHttpClient, SourceError, SourceRejectedError, SourceUnavailableError
from tools.legal.discovery.models import BackfillBatch, DiscoveryPage, RawCandidate, UpdateObservation
from tools.legal.discovery.relevance import RelevanceFilter, normalize_text
from tools.legal.sources.scripts.crawl_vbpl_document import extract_text, sha256

logger = get_logger(__name__)

SOURCE = "VBPL"
PORTAL_HOST = "vbpl.vn"
GATEWAY_HOST = "vbpl-bientap-gateway.moj.gov.vn"
GATEWAY_DOC_URL = f"https://{GATEWAY_HOST}/api/qtdc/public/doc/{{document_id}}"

SITEMAP_URL = "https://vbpl.vn/sitemap/{index}.xml"
FIRST_SITEMAP_FILE = 1
LAST_SITEMAP_FILE = 4  # file 0 holds only site pages
_CURSOR = re.compile(r"^([1-4]):(\d+)$")

# Portal links end in `--<gateway id>`: a UUID, or (older documents) a number.
_GATEWAY_ID = re.compile(r"^[0-9A-Za-z][0-9A-Za-z-]{2,}$")


class VbplAdapter:
    """Re-reads a library document at VBPL through the public gateway; never lists or writes anything."""

    source = SOURCE

    def __init__(self, client: PoliteHttpClient) -> None:
        self._client = client

    def discover(self, cursor: str | None) -> DiscoveryPage:
        """Business purpose: State plainly that VBPL cannot be used to find new documents, so no job is scheduled
        against a listing that does not exist.

        Business rules:
        - VBPL has no stable, polite listing endpoint; only Công báo discovers new documents in this release.

        Execution flow:
        1. Always reject the request.

        Failure cases:
        - Raises SourceRejectedError VBPL_DISCOVERY_UNSUPPORTED; the scheduler never enables this job.

        Side effects:
        - None: no network or persistence.
        """
        raise SourceRejectedError("VBPL_DISCOVERY_UNSUPPORTED", "VBPL has no stable listing endpoint")

    def backfill_batch(self, cursor: str | None, *, max_gateway_reads: int, relevance: RelevanceFilter) -> BackfillBatch:
        """Business purpose: Scan one slice of VBPL's published document list for existing laws on the tracked
        subjects, so an administrator can offer them to the legal library without uploading any file.

        Business rules:
        - The cursor is `<sitemap file 1..4>:<offset>` into that file's document URLs (start `1:0`); a batch reads
          one sitemap file and ends at the file's end or when its gateway budget is spent.
        - A document is read from the gateway only when its URL slug carries a tracked subject, so almost all URLs
          cost no request. Local-authority documents (configured number suffixes), documents the gateway answers
          badly (not JSON, no title, no effect status, no text) and documents that fail to read are skipped and
          counted; every other document becomes a candidate whose real metadata the caller scores.
        - A file that now holds fewer URLs than the saved offset has nothing left to scan: the batch moves on to the
          next file (or finishes) with zero scanned, never a negative count.
        - Consecutive read failures beyond the configured limit stop the batch, because the source is down or
          blocking; a read that returns any answer resets the run.

        Execution flow:
        1. Parse the cursor, download the sitemap file and keep its document URLs.
        2. From the cursor offset, skip URLs whose slug matches no subject; read the gateway for the rest until the
           budget is spent, building a candidate from each good document.
        3. Return the candidates, the cursor to resume from (the next file at a file's end), whether the last
           file is done, and what was scanned, read and skipped.

        Failure cases:
        - SourceRejectedError BACKFILL_CURSOR_INVALID for an unreadable cursor and SITEMAP_SHAPE_CHANGED when a file
          is not a sitemap with document URLs; SourceUnavailableError BACKFILL_TOO_MANY_FAILURES after too many
          consecutive failed reads; client errors on the sitemap itself propagate unchanged.

        Side effects:
        - One HTTP GET for the sitemap file and one per gateway read; read-only, no persistence.
        """
        file_index, offset = _parse_cursor(cursor)
        urls = _document_urls(self._client.get(SITEMAP_URL.format(index=file_index), expected_content_types=("xml",)))
        settings = relevance.backfill
        candidates: list[RawCandidate] = []
        gateway_reads = skipped = failures = 0
        position = offset
        while position < len(urls):
            url = urls[position]
            gateway_id, slug = _id_and_slug(url)
            if not relevance.matches_slug(slug):
                position += 1
                continue
            if gateway_reads >= max_gateway_reads:
                return BackfillBatch(tuple(candidates), f"{file_index}:{position}", False, position - offset, gateway_reads, skipped)
            gateway_reads += 1
            try:
                raw = self._client.get(GATEWAY_DOC_URL.format(document_id=gateway_id), expected_content_types=("json",))
            except SourceError as exc:
                failures += 1
                skipped += 1
                logger.warning("VBPL_BACKFILL_READ_FAILED", url=url, code=exc.code)
                if failures >= settings.max_consecutive_failures:
                    raise SourceUnavailableError("BACKFILL_TOO_MANY_FAILURES", "VBPL gateway kept failing") from exc
                position += 1
                continue
            failures = 0
            candidate = _candidate_from_gateway(url, gateway_id, raw, settings.excluded_number_suffixes)
            if candidate is None:
                skipped += 1
            else:
                candidates.append(candidate)
            position += 1
        finished = file_index == LAST_SITEMAP_FILE
        next_cursor = f"{file_index}:{max(offset, len(urls))}" if finished else f"{file_index + 1}:0"
        # A file that shrank below the saved offset has nothing left; counts never go negative.
        return BackfillBatch(tuple(candidates), next_cursor, finished, max(0, len(urls) - offset), gateway_reads, skipped)

    def check_update(self, document_ref: str) -> UpdateObservation:
        """Business purpose: Learn the current legal-effect status and content fingerprint of a library document
        from VBPL so an administrator is told when the law changed.

        Business rules:
        - `document_ref` is the library document's VBPL portal URL; its trailing gateway id selects the document.
        - The status is VBPL's own effect-status name; the fingerprint is a SHA-256 of the extracted plain text, so
          a markup-only change does not look like a change of law.
        - Read-only: the result feeds an informational alert and never alters the library.

        Execution flow:
        1. Validate the portal URL and extract the gateway id.
        2. Fetch the gateway document JSON and read its effect status and HTML content.
        3. Hash the extracted text and return the observation.

        Failure cases:
        - SourceRejectedError VBPL_REF_INVALID (not a vbpl.vn document URL), VBPL_RESPONSE_INVALID (not a
          document or no content), VBPL_EFFECT_STATUS_MISSING; client errors propagate unchanged.

        Side effects:
        - One HTTP GET to the VBPL gateway; no persistence.
        """
        gateway_id = _gateway_id(document_ref)
        raw = self._client.get(GATEWAY_DOC_URL.format(document_id=gateway_id), expected_content_types=("json",))
        try:
            payload = json.loads(raw).get("data")
        except (ValueError, AttributeError) as exc:
            raise SourceRejectedError("VBPL_RESPONSE_INVALID", "VBPL gateway did not return JSON") from exc
        if not isinstance(payload, dict):
            raise SourceRejectedError("VBPL_RESPONSE_INVALID", "VBPL gateway response has no document payload")
        status = payload.get("effStatus")
        status_name = status.get("name") if isinstance(status, dict) else None
        if not isinstance(status_name, str) or not status_name.strip():
            raise SourceRejectedError("VBPL_EFFECT_STATUS_MISSING", f"{document_ref}: no effect status")
        content = payload.get("documentContent")
        html = content.get("content") if isinstance(content, dict) else None
        if not isinstance(html, str) or not html.strip():
            raise SourceRejectedError("VBPL_RESPONSE_INVALID", f"{document_ref}: no document content")
        return UpdateObservation(
            document_id=document_ref,
            effect_status=status_name.strip(),
            content_sha256=sha256(extract_text(html).encode("utf-8")),
        )


def _gateway_id(document_ref: str) -> str:
    """Business purpose: Make sure a library document really points at VBPL before any request is made for it.

    Business rules:
    - Only https://vbpl.vn document URLs qualify; the gateway id is the text after the last `--` of the path.

    Execution flow:
    1. Parse the URL and require https and the vbpl.vn host.
    2. Take the suffix after the last `--` and require an id-shaped token.

    Failure cases:
    - Raises SourceRejectedError VBPL_REF_INVALID for any other host, scheme or a path without an id.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    parsed = urlparse(document_ref)
    if parsed.scheme != "https" or (parsed.hostname or "").lower() != PORTAL_HOST:
        raise SourceRejectedError("VBPL_REF_INVALID", f"{document_ref}: not a vbpl.vn document URL")
    slug, separator, candidate = parsed.path.rstrip("/").rpartition("--")
    if not separator or not slug or not _GATEWAY_ID.match(candidate):
        raise SourceRejectedError("VBPL_REF_INVALID", f"{document_ref}: no gateway id in the URL")
    return candidate


def _parse_cursor(cursor: str | None) -> tuple[int, int]:
    """Business purpose: Read the backfill position so a batch resumes exactly where the last one ended.

    Business rules:
    - No cursor means the start (`1:0`); otherwise it must be `<file 1..4>:<non-negative offset>`.

    Execution flow:
    1. Default a missing cursor, then match the `<file>:<offset>` shape.

    Failure cases:
    - Raises SourceRejectedError BACKFILL_CURSOR_INVALID for anything else, which stops the run for a person to look at.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    match = _CURSOR.match(cursor if cursor is not None else f"{FIRST_SITEMAP_FILE}:0")
    if not match:
        raise SourceRejectedError("BACKFILL_CURSOR_INVALID", f"unreadable backfill cursor: {cursor!r}")
    return int(match.group(1)), int(match.group(2))


def _document_urls(sitemap: bytes) -> list[str]:
    """Business purpose: Read the document addresses from one VBPL sitemap file, and notice when the site changed
    its layout instead of quietly finding nothing.

    Business rules:
    - Only `<urlset>` files count; only https://vbpl.vn/van-ban/chi-tiet/<slug>--<id> entries are documents, in
      file order (site pages are ignored). A file with no document at all is treated as a changed layout.

    Execution flow:
    1. Parse the XML safely and require a `urlset` root.
    2. Collect each `url/loc` that is a document address, then require at least one.

    Failure cases:
    - Raises SourceRejectedError SITEMAP_SHAPE_CHANGED for non-XML, a different root or no document URLs.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    try:
        root = ElementTree.fromstring(sitemap)
    except (ParseError, DefusedXmlException) as exc:
        raise SourceRejectedError("SITEMAP_SHAPE_CHANGED", "VBPL sitemap is not valid XML") from exc
    if root.tag.rsplit("}", 1)[-1] != "urlset":
        raise SourceRejectedError("SITEMAP_SHAPE_CHANGED", "VBPL sitemap is not a urlset")
    urls: list[str] = []
    for entry in root:
        if entry.tag.rsplit("}", 1)[-1] != "url":
            continue
        for child in entry:
            if child.tag.rsplit("}", 1)[-1] == "loc" and child.text:
                address = child.text.strip()
                try:
                    _gateway_id(address)
                except SourceRejectedError:
                    continue
                if urlparse(address).path.startswith("/van-ban/chi-tiet/"):
                    urls.append(address)
    if not urls:
        raise SourceRejectedError("SITEMAP_SHAPE_CHANGED", "VBPL sitemap lists no document URLs")
    return urls


def _id_and_slug(url: str) -> tuple[str, str]:
    """Business purpose: Split a document address into the gateway id and the title slug used for matching.

    Business rules:
    - The id is the text after the last `--`; the slug is the last path segment before it.

    Execution flow:
    1. Take the validated id, then the segment of the path that precedes `--<id>`.

    Failure cases:
    - Raises SourceRejectedError VBPL_REF_INVALID for an address `_gateway_id` rejects (callers pass addresses
      already validated).

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    gateway_id = _gateway_id(url)
    head = urlparse(url).path.rstrip("/").rpartition("--")[0]
    return gateway_id, head.rsplit("/", 1)[-1]


def _candidate_from_gateway(url: str, gateway_id: str, raw: bytes, excluded_suffixes: frozenset[str]) -> RawCandidate | None:
    """Business purpose: Turn one gateway answer into a candidate, or reject it quietly when it cannot be offered to
    an administrator.

    Business rules:
    - A document needs a title, an effect status and text; without them it cannot be judged or imported.
    - A document whose number carries a local-authority suffix is not a national law and is left out.
    - The source address stays the portal URL, so the library re-check and import recognize it.

    Execution flow:
    1. Parse the JSON and read title, number, type, agency, dates and effect status.
    2. Reject missing essentials and local-authority numbers; otherwise build the candidate.

    Failure cases:
    - Returns None (the caller counts it as skipped) for malformed or excluded documents; nothing is raised.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    try:
        data = json.loads(raw).get("data")
    except (ValueError, AttributeError):
        return None
    if not isinstance(data, dict):
        return None
    title = _text(data.get("title"))
    status = _text((data.get("effStatus") or {}).get("name") if isinstance(data.get("effStatus"), dict) else None)
    content = data.get("documentContent")
    body = content.get("content") if isinstance(content, dict) else None
    if not title or not status or not isinstance(body, str) or not body.strip():
        return None
    number = _text(data.get("docNum"))
    if number and {token.upper() for token in re.split(r"[^A-Za-z0-9]+", normalize_text(number)) if token} & excluded_suffixes:
        return None
    doc_type = data.get("docType")
    return RawCandidate(
        source=SOURCE,
        external_id=gateway_id,
        document_number=number,
        title=title,
        document_type=_text(doc_type.get("name")) if isinstance(doc_type, dict) else None,
        issuing_body=_text(data.get("agencyName")),
        issued_date=_day(data.get("issueDate")),
        effective_date=_day(data.get("effFrom")),
        source_url=url,
        effect_status=status,
    )


def _text(value: object) -> str | None:
    """Business purpose: Read an optional text field from the source, treating blank as missing.

    Business rules:
    - Only non-blank strings count, trimmed.

    Execution flow:
    1. Return the trimmed string, or None for anything else.

    Failure cases:
    - None raised; non-strings yield None.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    return value.strip() or None if isinstance(value, str) else None


def _day(value: object) -> str | None:
    """Business purpose: Reduce the gateway's date-time values to the calendar date the candidate stores.

    Business rules:
    - Only a `YYYY-MM-DD` prefix counts.

    Execution flow:
    1. Take the first ten characters and check their shape.

    Failure cases:
    - None raised; anything else yields None.

    Side effects:
    - Pure: no I/O, persistence or network.
    """
    return value[:10] if isinstance(value, str) and re.match(r"^\d{4}-\d{2}-\d{2}", value) else None
