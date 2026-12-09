"""A deliberately polite HTTP client for official legal sources: allowlisted, bounded, rate-limited, no redirects."""

from __future__ import annotations

import time
from typing import Callable
from urllib.parse import urlparse

import requests

DEFAULT_USER_AGENT = "legal-discovery/1.0"
DEFAULT_TIMEOUT_SECONDS = (5, 30)
MAX_RETRIES = 3
BACKOFF_SECONDS = 1.0
RETRYABLE_STATUS_CODES = frozenset({429})


class SourceError(RuntimeError):
    """A source interaction failed; `code` is the stable failure code recorded against the job."""

    def __init__(self, code: str, message: str | None = None) -> None:
        super().__init__(message or code)
        self.code = code


class SourceUnavailableError(SourceError):
    """The source could not be reached or kept failing; the whole job may be retried later."""


class SourceRejectedError(SourceError):
    """The request or response violated policy or shape; retrying the same call will not help."""


class PoliteHttpClient:
    """GET-only client that honours a host allowlist, response cap, request pacing and exponential backoff."""

    def __init__(
        self,
        *,
        allowed_hosts: frozenset[str],
        max_bytes: int,
        min_interval_seconds: float,
        user_agent: str = DEFAULT_USER_AGENT,
        session: requests.Session | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        max_retries: int = MAX_RETRIES,
        backoff_seconds: float = BACKOFF_SECONDS,
    ) -> None:
        self._allowed_hosts = frozenset(host.lower() for host in allowed_hosts)
        self._max_bytes = max_bytes
        self._min_interval = min_interval_seconds
        self._user_agent = user_agent
        self._session = session or requests.Session()
        self._clock = clock
        self._sleep = sleep
        self._max_retries = max_retries
        self._backoff = backoff_seconds
        self._last_request_at: float | None = None

    def get(self, url: str, *, expected_content_types: tuple[str, ...]) -> bytes:
        """Business purpose: Fetch one official page or feed without overloading or being redirected away from
        the government source the discovery job is allowed to read.

        Business rules:
        - Only HTTPS URLs on the adapter's allowlisted hosts are fetched; redirects are never followed.
        - Requests are spaced by the configured minimum interval and identify with a generic User-Agent.
        - A transient failure (timeout, connection error, 429, 5xx) is retried with exponential backoff; any
          other 4xx fails at once.
        - The body must have an expected content type and stay within the byte cap.

        Execution flow:
        1. Validate scheme and host before any network call.
        2. Wait for the pacing interval, send the request, and classify the status.
        3. Retry transient failures with 1s, 2s, 4s backoff, then read the capped body and check its type.

        Failure cases:
        - SourceRejectedError with a stable code (SCHEME_NOT_ALLOWED, HOST_NOT_ALLOWED, REDIRECT_NOT_ALLOWED,
          HTTP_<status>, CONTENT_TYPE_NOT_ALLOWED, RESPONSE_TOO_LARGE): not retried.
        - SourceUnavailableError (SOURCE_UNAVAILABLE) after the retry budget is spent.

        Side effects:
        - Outbound HTTP GET requests and sleeping for pacing/backoff; no persistence.
        """
        self._validate(url)
        for attempt in range(self._max_retries + 1):
            self._wait_turn()
            response = None
            try:
                response = self._session.get(
                    url,
                    headers={"User-Agent": self._user_agent, "Accept": "*/*"},
                    timeout=DEFAULT_TIMEOUT_SECONDS,
                    allow_redirects=False,
                    stream=True,
                )
                status = response.status_code
                if 300 <= status < 400:
                    raise SourceRejectedError("REDIRECT_NOT_ALLOWED")
                if status in RETRYABLE_STATUS_CODES or status >= 500:
                    transient = True
                elif status >= 400:
                    raise SourceRejectedError(f"HTTP_{status}")
                else:
                    return self._read_body(response, expected_content_types)
            except requests.RequestException:
                transient = True
            finally:
                if response is not None:
                    response.close()
            if transient and attempt < self._max_retries:
                self._sleep(self._backoff * (2**attempt))
        raise SourceUnavailableError("SOURCE_UNAVAILABLE", f"{url} kept failing after {self._max_retries} retries")

    def _validate(self, url: str) -> None:
        """Business purpose: Stop discovery from ever contacting a host the product owner has not approved.

        Business rules:
        - The scheme must be https and the hostname must be on the allowlist; nothing else is fetched.

        Execution flow:
        1. Parse the URL.
        2. Reject a non-https scheme, then a host outside the allowlist.

        Failure cases:
        - SourceRejectedError SCHEME_NOT_ALLOWED or HOST_NOT_ALLOWED before any network call.

        Side effects:
        - Pure: no I/O, persistence or network.
        """
        parsed = urlparse(url)
        if parsed.scheme != "https":
            raise SourceRejectedError("SCHEME_NOT_ALLOWED")
        if (parsed.hostname or "").lower() not in self._allowed_hosts:
            raise SourceRejectedError("HOST_NOT_ALLOWED")

    def _wait_turn(self) -> None:
        """Business purpose: Keep request pressure on a government site below the agreed rate.

        Business rules:
        - At least the configured minimum interval separates two request starts, retries included.

        Execution flow:
        1. Compute how long since the previous request started.
        2. Sleep for the remainder of the interval, then stamp this request's start.

        Failure cases:
        - No rejection path: before the first request there is no previous timestamp, so no wait is needed.

        Side effects:
        - May sleep; updates the client's last-request time.
        """
        if self._last_request_at is not None:
            wait = self._min_interval - (self._clock() - self._last_request_at)
            if wait > 0:
                self._sleep(wait)
        self._last_request_at = self._clock()

    def _read_body(self, response: requests.Response, expected_content_types: tuple[str, ...]) -> bytes:
        """Business purpose: Accept only the kind of document the adapter asked for, within a safe size.

        Business rules:
        - The Content-Type must contain one of the expected tokens; the body may not exceed the byte cap.

        Execution flow:
        1. Check the Content-Type header.
        2. Stream the body in chunks, stopping with an error as soon as the cap is crossed.

        Failure cases:
        - SourceRejectedError CONTENT_TYPE_NOT_ALLOWED or RESPONSE_TOO_LARGE.

        Side effects:
        - Reads the response stream into memory (bounded by the cap).
        """
        content_type = (response.headers.get("Content-Type") or "").lower()
        if not any(token.lower() in content_type for token in expected_content_types):
            raise SourceRejectedError("CONTENT_TYPE_NOT_ALLOWED")
        chunks: list[bytes] = []
        size = 0
        for chunk in response.iter_content(chunk_size=64 * 1024):
            if not chunk:
                continue
            size += len(chunk)
            if size > self._max_bytes:
                raise SourceRejectedError("RESPONSE_TOO_LARGE")
            chunks.append(chunk)
        return b"".join(chunks)
