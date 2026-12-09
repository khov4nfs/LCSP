"""The contract every legal source adapter implements."""

from __future__ import annotations

from typing import Protocol

from tools.legal.discovery.models import DiscoveryPage, UpdateObservation


class LegalSourceAdapter(Protocol):
    """A source adapter finds new documents and re-reads documents already in the library; it never writes."""

    source: str

    def discover(self, cursor: str | None) -> DiscoveryPage:
        """Business purpose: Find official documents published since the last run so an administrator can review them.

        Business rules:
        - Read-only: an adapter never writes to the legal library; `cursor` None means from the start.
        - The returned cursor is opaque to the caller and only advances once the page is persisted.

        Execution flow:
        1. Read the source's listing newer than the cursor.
        2. Return normalized candidates and the cursor to resume from.

        Failure cases:
        - SourceRejectedError for a policy or shape violation (not retried), SourceUnavailableError when the
          source cannot be reached (retried by the scheduler).

        Side effects:
        - Outbound read requests to the official source only; no persistence.
        """
        ...

    def check_update(self, document_ref: str) -> UpdateObservation:
        """Business purpose: Learn whether a document already in the library changed legal effect or content.

        Business rules:
        - Read-only: the result feeds an informational alert and never modifies the library document.
        - The content hash is taken from the same representation on every call so two observations compare.

        Execution flow:
        1. Locate the document at the source from `document_ref`.
        2. Return its current effect status and content hash.

        Failure cases:
        - SourceRejectedError when the source cannot state an effect status or the reference is not its own,
          SourceUnavailableError when the source cannot be reached.

        Side effects:
        - Outbound read requests to the official source only; no persistence.
        """
        ...
