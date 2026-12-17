"""Narrow authenticated-adapter evidence for provider quota refusals, separate from transport uncertainty."""
from __future__ import annotations

from typing import Any

# Mirrors the canonical billing contract; a message mentioning quota is never this evidence.
QUOTA_REJECTION = {"providerCompletionState": "FAILED", "responseStatus": "402", "finishReason": "QUOTA_EXCEEDED"}


# Mirrors PROVIDER_REJECTION_REASONS.firstOutputTimeout: the gateway accepted the request but sent no event at all.
FIRST_OUTPUT_TIMEOUT_REJECTION = {"providerCompletionState": "FAILED", "finishReason": "FIRST_OUTPUT_TIMEOUT"}

# Auth, unavailable-model and rate-limit responses are pre-generation refusals; 402 stays on its stricter body-and-usage parser.
# This keeps broad provider classifiers from releasing a quota reservation for malformed or usage-bearing 402 responses.
_NO_USAGE_HTTP_REJECTIONS = {
    401: "CREDENTIAL_REJECTED",
    403: "CREDENTIAL_REJECTED",
    404: "MODEL_UNAVAILABLE",
    429: "RATE_LIMITED",
}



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

    - Exact provider HTTP refusal, quota refusal or a fully silent first-output timeout; other failures remain OUTCOME_UNKNOWN.
    Execution flow: 1. Try quota refusal. 2. Try typed HTTP refusal. 3. Try silent timeout.
    Failure cases:
    - No match returns None.
    Side effects:
    - Pure classification.
    """
    return (
        quota_rejection_evidence(error)
        or provider_http_rejection_evidence(error)
        or first_output_timeout_evidence(error)
    )


def provider_http_rejection_evidence(error: BaseException) -> dict[str, str] | None:
    """Business purpose: Normalize explicit provider HTTP refusals that terminate before model generation.

    Business rules:
    - Quota evidence is handled separately by the strict structured 402 parser, which also rejects usage-bearing bodies.
    - Credential rejection is limited to classified authentication errors at 401/403.
    - Model unavailability requires the 404 status and the shared unavailable-model classifier.
    - HTTP 429 is treated as a rate-limit refusal; HTTP 200 stream failures remain unknown.

    Execution flow:
    1. Read the shared HTTP status and provider classifiers.
    2. Match the status to its canonical rejection reason.
    3. Return only the normalized FAILED evidence accepted by billing settlement.

    Failure cases:
    - Missing status, unrecognized error classes, or mismatched status/code return no evidence.

    Side effects:
    - Pure exception inspection; server settlement still decides whether admission is released.
    """
    from middleware.failure_policy import (
        error_status,
        is_auth_failure,
        is_provider_capacity_failure,
        is_provider_model_unavailable,
    )

    status = error_status(error)
    reason = _NO_USAGE_HTTP_REJECTIONS.get(status)
    if reason is None:
        return None
    if status in (401, 403) and not is_auth_failure(error):
        return None
    if status == 404 and not is_provider_model_unavailable(error):
        return None
    if status == 429 and not is_provider_capacity_failure(error):
        return None
    return {
        "providerCompletionState": "FAILED",
        "responseStatus": str(status),
        "finishReason": reason,
    }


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
