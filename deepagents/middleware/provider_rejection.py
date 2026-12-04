"""Narrow authenticated-adapter evidence for provider quota refusals, separate from transport uncertainty."""
from __future__ import annotations

from typing import Any

# Mirrors the canonical billing contract; a message mentioning quota is never this evidence.
QUOTA_REJECTION = {"providerCompletionState": "FAILED", "responseStatus": "402", "finishReason": "QUOTA_EXCEEDED"}


def quota_rejection_evidence(error: BaseException) -> dict[str, str] | None:
    """Business purpose: Recognize a provider refusing inference because its prepaid quota is exhausted.

    Business rules:

    - Only SDK HTTP status errors with structured 402/quota_exceeded and no usage-bearing response qualify.
    Execution flow: 1. Verify SDK exception and HTTP status. 2. Parse the response body. 3. Normalize the exact refusal.
    Failure cases:
    - Timeouts, stream errors, messages alone, other codes or usage metadata return None.
    Side effects:
    - Reads an already received response in memory; performs no network I/O.
    """
    from anthropic import APIStatusError as AnthropicStatusError
    from openai import APIStatusError as OpenAIStatusError

    # The SDK status error is raised before a successful response stream; arbitrary worker exception text is insufficient.
    if not isinstance(error, (AnthropicStatusError, OpenAIStatusError)) or error.status_code != 402:
        return None
    try:
        body = error.response.json()
    except (ValueError, AttributeError):
        return None
    if (not isinstance(body, dict) or not set(body).issubset({"type", "error"})
            or not isinstance(body.get("error"), dict) or body["error"].get("type") != "quota_exceeded"
            or any(key in body["error"] for key in ("usage", "token_usage", "usage_metadata"))):
        return None
    return dict(QUOTA_REJECTION)


def verified_quota_rejection(record: Any) -> dict[str, str] | None:
    """Business purpose: Recover only the exact bounded quota refusal durably written by the provider adapter.

    Business rules:

    - Usage evidence cannot coexist with refusal evidence; unknown or edited fields never authorize release.
    Execution flow: 1. Check the stored envelope shape. 2. Match all three canonical refusal fields.
    Failure cases:
    - Malformed, mixed or unsupported evidence returns None for normal unknown-outcome recovery.
    Side effects:
    - Pure validation of decrypted data; never dispatches a provider.
    """
    # Persisted rejection evidence is intentionally disjoint from token buckets and model responses.
    if isinstance(record, dict) and set(record) == {"providerRejection"} and record["providerRejection"] == QUOTA_REJECTION:
        return dict(QUOTA_REJECTION)
    return None
