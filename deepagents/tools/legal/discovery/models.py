"""Value objects shared by discovery adapters, the relevance filter and the worker boundary."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class RawCandidate:
    """One document a source adapter found, before relevance scoring."""

    source: str
    external_id: str
    document_number: str | None
    title: str
    document_type: str | None
    issuing_body: str | None
    issued_date: str | None
    effective_date: str | None
    source_url: str
    # The effect status as the source states it (VBPL backfill); None when the source does not say.
    effect_status: str | None = None


@dataclass(frozen=True)
class DiscoveryPage:
    """Candidates from one adapter run and the opaque cursor to resume after them."""

    candidates: tuple[RawCandidate, ...]
    next_cursor: str | None


@dataclass(frozen=True)
class BackfillBatch:
    """One backfill batch: the candidates found, where to resume, and what the batch scanned."""

    candidates: tuple[RawCandidate, ...]
    next_cursor: str
    finished: bool
    scanned_urls: int
    gateway_reads: int
    skipped_documents: int


@dataclass(frozen=True)
class UpdateObservation:
    """Current official state of a document already in the library."""

    document_id: str
    effect_status: str
    content_sha256: str
