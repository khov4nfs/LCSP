"""PoliteHttpClient: allowlist, size cap, content type, rate limit and backoff, with no live network."""

from __future__ import annotations

import pytest
import requests

from tools.legal.discovery.http_client import (
    PoliteHttpClient,
    SourceRejectedError,
    SourceUnavailableError,
)

RSS_URL = "https://congbao.chinhphu.vn/cac-van-ban-moi-ban-hanh.rss"


class FakeResponse:
    def __init__(self, status: int = 200, body: bytes = b"<rss/>", content_type: str = "text/xml; charset=utf-8") -> None:
        self.status_code = status
        self.headers = {"Content-Type": content_type}
        self._body = body

    def iter_content(self, chunk_size: int = 65536):
        for start in range(0, len(self._body), chunk_size):
            yield self._body[start : start + chunk_size]

    def close(self) -> None:
        pass


class FakeSession:
    """Returns queued responses in order (the last one repeats); an Exception in the queue is raised."""

    def __init__(self, *responses: object) -> None:
        self._responses = list(responses)
        self.calls: list[dict] = []

    def get(self, url: str, **kwargs):
        self.calls.append({"url": url, **kwargs})
        item = self._responses.pop(0) if len(self._responses) > 1 else self._responses[0]
        if isinstance(item, Exception):
            raise item
        return item


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0
        self.sleeps: list[float] = []

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


def make_client(session: FakeSession, clock: FakeClock | None = None, **overrides) -> PoliteHttpClient:
    clock = clock or FakeClock()
    options = dict(
        allowed_hosts=frozenset({"congbao.chinhphu.vn"}),
        max_bytes=1024,
        min_interval_seconds=0.0,
        session=session,
        clock=clock.monotonic,
        sleep=clock.sleep,
    )
    options.update(overrides)
    return PoliteHttpClient(**options)


def test_get_rejects_a_host_outside_the_allowlist() -> None:
    session = FakeSession(FakeResponse())
    with pytest.raises(SourceRejectedError) as raised:
        make_client(session).get("https://evil.example/feed.rss", expected_content_types=("xml",))
    assert raised.value.code == "HOST_NOT_ALLOWED"
    assert session.calls == []


def test_get_rejects_http() -> None:
    session = FakeSession(FakeResponse())
    with pytest.raises(SourceRejectedError) as raised:
        make_client(session).get("http://congbao.chinhphu.vn/feed.rss", expected_content_types=("xml",))
    assert raised.value.code == "SCHEME_NOT_ALLOWED"
    assert session.calls == []


def test_get_rejects_a_body_over_max_bytes() -> None:
    session = FakeSession(FakeResponse(body=b"x" * 2048))
    with pytest.raises(SourceRejectedError) as raised:
        make_client(session).get(RSS_URL, expected_content_types=("xml",))
    assert raised.value.code == "RESPONSE_TOO_LARGE"


def test_get_rejects_an_unexpected_content_type() -> None:
    session = FakeSession(FakeResponse(content_type="text/html; charset=utf-8"))
    with pytest.raises(SourceRejectedError) as raised:
        make_client(session).get(RSS_URL, expected_content_types=("xml",))
    assert raised.value.code == "CONTENT_TYPE_NOT_ALLOWED"


def test_get_never_follows_redirects() -> None:
    session = FakeSession(FakeResponse(status=302))
    with pytest.raises(SourceRejectedError) as raised:
        make_client(session).get(RSS_URL, expected_content_types=("xml",))
    assert raised.value.code == "REDIRECT_NOT_ALLOWED"
    assert session.calls[0]["allow_redirects"] is False


def test_get_sends_the_generic_user_agent() -> None:
    session = FakeSession(FakeResponse())
    make_client(session).get(RSS_URL, expected_content_types=("xml",))
    assert session.calls[0]["headers"]["User-Agent"] == "legal-discovery/1.0"


def test_get_retries_a_503_with_backoff_then_raises_source_unavailable() -> None:
    clock = FakeClock()
    session = FakeSession(FakeResponse(status=503))
    with pytest.raises(SourceUnavailableError):
        make_client(session, clock).get(RSS_URL, expected_content_types=("xml",))
    assert len(session.calls) == 4
    assert clock.sleeps == [1.0, 2.0, 4.0]


def test_get_retries_a_connection_error_then_succeeds() -> None:
    session = FakeSession(requests.ConnectionError("boom"), FakeResponse(body=b"<rss>ok</rss>"))
    assert make_client(session).get(RSS_URL, expected_content_types=("xml",)) == b"<rss>ok</rss>"
    assert len(session.calls) == 2


def test_get_does_not_retry_a_404() -> None:
    session = FakeSession(FakeResponse(status=404))
    with pytest.raises(SourceRejectedError) as raised:
        make_client(session).get(RSS_URL, expected_content_types=("xml",))
    assert raised.value.code == "HTTP_404"
    assert len(session.calls) == 1


def test_get_enforces_min_interval_between_calls() -> None:
    clock = FakeClock()
    session = FakeSession(FakeResponse())
    client = make_client(session, clock, min_interval_seconds=2.0)
    client.get(RSS_URL, expected_content_types=("xml",))
    client.get(RSS_URL, expected_content_types=("xml",))
    assert clock.sleeps == [2.0]
