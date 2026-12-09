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


@dataclass(frozen=True)
class DiscoveryPage:
    """Candidates from one adapter run and the opaque cursor to resume after them."""

    candidates: tuple[RawCandidate, ...]
    next_cursor: str | None


@dataclass(frozen=True)
class UpdateObservation:
    """Current official state of a document already in the library."""

    document_id: str
    effect_status: str
    content_sha256: str
