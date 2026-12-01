"""Customer-safe classification of a failed Assessment Root run.

The values mirror ``RUNTIME_FAILURE_REASONS`` in
``packages/contracts/src/assessment/agentic-runtime.ts``; ``tests/test_failure_reasons.py``
fails if the two sets drift.
"""

from __future__ import annotations

from anthropic import APIConnectionError
from langchain_core.exceptions import ModelError

from assessment_root.client import AssessmentApiError
from middleware.failure_policy import (
    ProviderFirstOutputTimeout,
    TerminalCredentialError,
    TerminalSchemaError,
    error_status,
    is_auth_failure,
    is_provider_model_unavailable,
)
from middleware.usage_metering import DurableUsageCommitError
from tools.common.capabilities.agent_runtime.root_capacity import RootCapacityUnavailable
from tools.common.capabilities.platform.api_client import WorkerCallbackError
from tools.common.capabilities.platform.codebase_memory import CodebaseMemoryIndexError
from tools.common.capabilities.platform.docker_sandbox import DockerSandboxError

RUNTIME_FAILURE_REASONS: dict[str, str] = {
    "MODEL_PROVIDER_UNAVAILABLE": "MODEL_PROVIDER_UNAVAILABLE",
    "MODEL_CALL_FAILED": "MODEL_CALL_FAILED",
    "REPOSITORY_INDEX_FAILED": "REPOSITORY_INDEX_FAILED",
    "REPOSITORY_SANDBOX_UNAVAILABLE": "REPOSITORY_SANDBOX_UNAVAILABLE",
    "USAGE_RECORDING_FAILED": "USAGE_RECORDING_FAILED",
    "PLATFORM_INTEGRITY_ERROR": "PLATFORM_INTEGRITY_ERROR",
    "CHECKPOINT_NOT_AUTHORIZED": "CHECKPOINT_NOT_AUTHORIZED",
    "CAPACITY_UNAVAILABLE": "CAPACITY_UNAVAILABLE",
    "INTERNAL_ERROR": "INTERNAL_ERROR",
}

_INTEGRITY_CODE_MARKERS = ("INTEGRITY", "PIN_MISMATCH")
_MAX_CHAIN_DEPTH = 8


class NativeCheckpointAuthorizationError(RuntimeError):
    """A native Root checkpoint is not bound to the server's authorization, so the run must not resume it."""


def _chain_has_platform_error(error: BaseException) -> bool:
    """Business purpose: Detect whether a failure was really caused by a platform callback error, so it is never reported to the customer as a model failure.

    Business rules:
    - AssessmentApiError and WorkerCallbackError are the platform callback errors; they carry HTTP-like statuses that must not be mistaken for provider statuses.
    - Only a bounded number of cause/context links is inspected, and already-seen links are skipped, so cyclic or very deep chains cannot hang run settlement.

    Execution flow:
    1. Start at the given error with an empty visited set and depth zero.
    2. Return True as soon as a link is a platform callback error.
    3. Otherwise move to the link's __cause__ (or __context__) until the chain ends, repeats or reaches the depth limit.
    4. Return False when no platform callback error was found.

    Failure cases:
    - An exhausted, cyclic or over-deep chain returns False rather than raising, so the caller falls back to other classification rules.

    Side effects:
    - Read-only and pure: no persistence, logging, auditing or external calls.
    """
    seen: set[int] = set()
    current: BaseException | None = error
    depth = 0
    while current is not None and depth < _MAX_CHAIN_DEPTH and id(current) not in seen:
        if isinstance(current, (AssessmentApiError, WorkerCallbackError)):
            return True
        seen.add(id(current))
        current = current.__cause__ or current.__context__
        depth += 1
    return False


def _classify_one(error: BaseException) -> str | None:
    """Business purpose: Map a single exception to a bounded customer-safe failure reason, or decline when this link says nothing reliable.

    Business rules:
    - Platform-owned failures (capacity, repository index, sandbox, checkpoint authorization, usage recording) are named by exception type and are checked before anything else.
    - Platform callback errors never become model failures; only codes containing an integrity or pin-mismatch marker are reported, as PLATFORM_INTEGRITY_ERROR.
    - A wrapper whose chain contains a platform callback error must not borrow that error's HTTP-like status and look like a provider failure.
    - Provider credential, connection, auth and model-unavailable conditions are reported as MODEL_PROVIDER_UNAVAILABLE; other model, timeout, schema or statused errors as MODEL_CALL_FAILED.
    - Classification uses exception types and stable codes only, never message text.

    Execution flow:
    1. Check the platform-owned exception types in order and return their reasons.
    2. Handle platform callback errors: integrity codes yield a reason, any other callback error yields no reason.
    3. Decline when the error wraps a platform callback error in its cause/context chain.
    4. Return MODEL_PROVIDER_UNAVAILABLE for provider availability and credential problems.
    5. Return MODEL_CALL_FAILED for other model-call failures, otherwise decline with None.

    Failure cases:
    - Unrecognized errors return None so the caller can examine the next link or settle on INTERNAL_ERROR.

    Side effects:
    - Read-only and pure: no persistence, logging, auditing or external calls.
    """
    if isinstance(error, RootCapacityUnavailable):
        return RUNTIME_FAILURE_REASONS["CAPACITY_UNAVAILABLE"]
    if isinstance(error, CodebaseMemoryIndexError):
        return RUNTIME_FAILURE_REASONS["REPOSITORY_INDEX_FAILED"]
    if isinstance(error, DockerSandboxError):
        return RUNTIME_FAILURE_REASONS["REPOSITORY_SANDBOX_UNAVAILABLE"]
    if isinstance(error, NativeCheckpointAuthorizationError):
        return RUNTIME_FAILURE_REASONS["CHECKPOINT_NOT_AUTHORIZED"]
    if isinstance(error, DurableUsageCommitError):
        return RUNTIME_FAILURE_REASONS["USAGE_RECORDING_FAILED"]
    # Platform callbacks carry HTTP-like statuses; they must never be mistaken for model errors.
    if isinstance(error, AssessmentApiError):
        if any(marker in error.code for marker in _INTEGRITY_CODE_MARKERS):
            return RUNTIME_FAILURE_REASONS["PLATFORM_INTEGRITY_ERROR"]
        return None
    if isinstance(error, WorkerCallbackError):
        return None
    # A wrapper around a platform error must not borrow its HTTP-like status and look like a model failure.
    if _chain_has_platform_error(error):
        return None
    if (
        isinstance(error, (TerminalCredentialError, APIConnectionError))
        or is_auth_failure(error)
        or is_provider_model_unavailable(error)
    ):
        return RUNTIME_FAILURE_REASONS["MODEL_PROVIDER_UNAVAILABLE"]
    if isinstance(error, (ModelError, ProviderFirstOutputTimeout, TerminalSchemaError)) or error_status(error) is not None:
        return RUNTIME_FAILURE_REASONS["MODEL_CALL_FAILED"]
    return None


def classify_runtime_failure(error: BaseException) -> str:
    """Business purpose: Turn the exception that ended a Root run into one bounded, customer-safe failure reason the timeline can explain.

    Business rules:
    - Classification uses exception types and stable problem codes only, never message text.
    - Platform callback errors are never reported as model failures, whether raised directly or wrapped in another exception's cause/context chain; only integrity/pin codes are named.
    - Unrecognized failures are reported as INTERNAL_ERROR; no message, trace, path or identifier leaves the runner.

    Execution flow:
    1. Classify the error itself.
    2. If unrecognized, follow its __cause__/__context__ chain (bounded depth) and classify each link.
    3. Return the first recognized reason, otherwise INTERNAL_ERROR.

    Failure cases:
    - Any exception raised while classifying is swallowed and INTERNAL_ERROR is returned, so finishing a run never fails because of classification.

    Side effects:
    - Pure; no I/O and no logging.
    """
    try:
        current: BaseException | None = error
        depth = 0
        while current is not None and depth < _MAX_CHAIN_DEPTH:
            reason = _classify_one(current)
            if reason is not None:
                return reason
            current = current.__cause__ or current.__context__
            depth += 1
    except Exception:  # noqa: BLE001 - classification must never break run settlement
        pass
    return RUNTIME_FAILURE_REASONS["INTERNAL_ERROR"]
