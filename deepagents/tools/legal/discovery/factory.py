"""Builds the source adapter and its polite HTTP client from per-source settings."""

from __future__ import annotations

from dataclasses import dataclass

from tools.legal.discovery.adapters.base import LegalSourceAdapter
from tools.legal.discovery.adapters.congbao import CONGBAO_HOST, CongBaoAdapter
from tools.legal.discovery.adapters.vbpl import GATEWAY_HOST, PORTAL_HOST, VbplAdapter
from tools.legal.discovery.http_client import PoliteHttpClient, SourceRejectedError

SOURCE_CONG_BAO = "CONG_BAO"
SOURCE_VBPL = "VBPL"


@dataclass(frozen=True)
class SourceSettings:
    """Politeness limits for one official source; at most one request per `min_interval_seconds`."""

    allowed_hosts: frozenset[str]
    max_bytes: int
    min_interval_seconds: float


SOURCE_SETTINGS: dict[str, SourceSettings] = {
    SOURCE_CONG_BAO: SourceSettings(frozenset({CONGBAO_HOST}), 5 * 1024 * 1024, 2.0),
    SOURCE_VBPL: SourceSettings(frozenset({GATEWAY_HOST, PORTAL_HOST}), 20 * 1024 * 1024, 2.0),
}


def build_adapter(source: str) -> LegalSourceAdapter:
    """Business purpose: Give each scheduled job the one adapter that knows its official source, with that
    source's agreed request limits.

    Business rules:
    - Only the configured sources have an adapter; the host allowlist, size cap and request spacing come from
      `SOURCE_SETTINGS`, so a source's structure or limits change in one place.

    Execution flow:
    1. Look up the source's settings.
    2. Build a polite HTTP client from them and wrap it in the matching adapter.

    Failure cases:
    - Raises SourceRejectedError UNKNOWN_SOURCE for a source without settings.

    Side effects:
    - Constructs objects only; no network calls are made.
    """
    settings = SOURCE_SETTINGS.get(source)
    if settings is None:
        raise SourceRejectedError("UNKNOWN_SOURCE", f"no discovery adapter for {source}")
    client = PoliteHttpClient(
        allowed_hosts=settings.allowed_hosts,
        max_bytes=settings.max_bytes,
        min_interval_seconds=settings.min_interval_seconds,
    )
    return CongBaoAdapter(client) if source == SOURCE_CONG_BAO else VbplAdapter(client)
