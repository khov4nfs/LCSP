"""A response stream cut by the peer is a transient provider interruption, not an exhausted route.

T35-11 run B (production, 2026-12-16): after 14 minutes of work the model stream ended with
``httpx.RemoteProtocolError: peer closed connection without sending complete message body``.
The classifier did not recognise the raw transport error, so every route counted as a hard
failure and the run ended FAILED with "All configured LLM provider routes exhausted".
"""

from __future__ import annotations

import httpx
import pytest

from middleware.failure_policy import is_retryable_provider_interruption, is_terminal_task_error
from middleware.provider_fallback import _exhaustion_error


@pytest.mark.parametrize(
    "error",
    [
        httpx.RemoteProtocolError("peer closed connection without sending complete message body (incomplete chunked read)"),
        httpx.ReadError("connection reset"),
        httpx.ConnectError("connection refused"),
    ],
)
def test_a_stream_transport_drop_is_a_retryable_interruption(error: BaseException) -> None:
    assert is_retryable_provider_interruption(error)
    assert not is_terminal_task_error(error)


def test_a_wrapped_stream_drop_is_still_recognised() -> None:
    try:
        try:
            raise httpx.RemoteProtocolError("incomplete chunked read")
        except httpx.RemoteProtocolError as cause:
            raise RuntimeError("model call failed") from cause
    except RuntimeError as wrapped:
        assert is_retryable_provider_interruption(wrapped)


def test_when_every_route_dropped_the_stream_the_last_error_is_returned_for_retry() -> None:
    errors = [httpx.RemoteProtocolError("incomplete chunked read")]
    assert _exhaustion_error(errors) is errors[-1]
