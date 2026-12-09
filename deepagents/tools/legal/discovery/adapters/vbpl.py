"""VBPL (national legal database) adapter: read-only effect-status and content checks for library documents.

VBPL exposes no stable, polite listing of new documents (see the recon note), so `discover` is unsupported and the
Công báo feed is the only discovery source.
"""

from __future__ import annotations

import json
import re
from urllib.parse import urlparse

from tools.legal.discovery.http_client import PoliteHttpClient, SourceRejectedError
from tools.legal.discovery.models import DiscoveryPage, UpdateObservation
from tools.legal.sources.scripts.crawl_vbpl_document import extract_text, sha256

SOURCE = "VBPL"
PORTAL_HOST = "vbpl.vn"
GATEWAY_HOST = "vbpl-bientap-gateway.moj.gov.vn"
GATEWAY_DOC_URL = f"https://{GATEWAY_HOST}/api/qtdc/public/doc/{{document_id}}"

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
