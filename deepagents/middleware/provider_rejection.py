"""Narrow authenticated-adapter evidence for provider quota refusals, separate from transport uncertainty."""
from __future__ import annotations

from typing import Any

# Mirrors the canonical billing contract; a message mentioning quota is never this evidence.
QUOTA_REJECTION = {"providerCompletionState": "FAILED", "responseStatus": "402", "finishReason": "QUOTA_EXCEEDED"}


# Mirrors PROVIDER_REJECTION_REASONS.firstOutputTimeout: the gateway accepted the request but sent no event at all.
FIRST_OUTPUT_TIMEOUT_REJECTION = {"providerCompletionState": "FAILED", "finishReason": "FIRST_OUTPUT_TIMEOUT"}


def first_output_timeout_evidence(error: BaseException) -> dict[str, str] | None:
    """Business purpose: Recognize a provider stream that stayed completely silent until its startup deadline.

    Business rules:

    - Only a first-output timeout that received zero stream events qualifies; any event, even metadata, may carry billed input and stays unknown.
    Execution flow: 1. Walk the cause chain. 2. Require zero received events. 3. Return the normalized evidence.
    Failure cases:
    - Other timeouts, partial streams and non-timeout errors return None and remain unknown outcomes.
    Side effects:
    - Pure classification; performs no network I/O.
    """
    from middleware.failure_policy import ProviderFirstOutputTimeout

    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, ProviderFirstOutputTimeout):
            return dict(FIRST_OUTPUT_TIMEOUT_REJECTION) if current.events_received == 0 else None
        current = current.__cause__ or current.__context__
    return None


def provider_no_usage_evidence(error: BaseException) -> dict[str, str] | None:
    """Business purpose: Pick the adapter-verified evidence, if any, that proves a failed attempt consumed no usage.

    Business rules:

    - Exact quota refusal or a fully silent first-output timeout; everything else remains OUTCOME_UNKNOWN.
    Execution flow: 1. Try quota refusal. 2. Try silent timeout.
    Failure cases:
    - No match returns None.
    Side effects:
    - Pure classification.
    """
    return quota_rejection_evidence(error) or first_output_timeout_evidence(error)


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
    if isinstance(record, dict) and set(record) == {"providerRejection"}:
        for evidence in (QUOTA_REJECTION, FIRST_OUTPUT_TIMEOUT_REJECTION):
            if record["providerRejection"] == evidence:
                return dict(evidence)
    return None
