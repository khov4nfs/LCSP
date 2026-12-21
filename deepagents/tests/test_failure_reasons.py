"""Bounded, customer-safe classification of failed Assessment Root runs."""

from __future__ import annotations

import re
from pathlib import Path

import httpx
import pytest
from anthropic import APIConnectionError
from langchain_core.exceptions import ModelError, ModelRefusalError
from langchain_core.messages import AIMessage

from assessment_root.client import AssessmentApiError
from assessment_root.failure_reasons import (
    RUNTIME_FAILURE_REASONS,
    NativeCheckpointAuthorizationError,
    classify_runtime_failure,
    model_refusal_log_fields,
)
from middleware.failure_policy import ProviderFirstOutputTimeout, TerminalCredentialError
from middleware.usage_metering import DurableUsageCommitError
from tools.common.capabilities.agent_runtime.root_capacity import RootCapacityUnavailable
from tools.common.capabilities.platform.api_client import WorkerCallbackError
from tools.common.capabilities.platform.graphify_index import GraphifyIndexError
from tools.common.capabilities.platform.docker_sandbox import DockerSandboxError

class _StatusError(Exception):
    """A provider-style error that carries only an HTTP-like status, like SDK status errors."""

    def __init__(self, status_code: int) -> None:
        super().__init__("status error")
        self.status_code = status_code


CONTRACT = Path(__file__).resolve().parents[2] / "packages/contracts/src/assessment/agentic-runtime.ts"


def test_python_reasons_match_the_contract() -> None:
    source = CONTRACT.read_text(encoding="utf-8")
    match = re.search(r"export const RUNTIME_FAILURE_REASONS = \{(.*?)\} as const;", source, re.S)
    assert match, "RUNTIME_FAILURE_REASONS not found in the contract"
    assert set(re.findall(r'"([A-Z_]+)"', match.group(1))) == set(RUNTIME_FAILURE_REASONS.values())


@pytest.mark.parametrize(
    ("error", "reason"),
    [
        (RootCapacityUnavailable(), "CAPACITY_UNAVAILABLE"),
        (GraphifyIndexError("ancestry component validation failed"), "REPOSITORY_INDEX_FAILED"),
        (DockerSandboxError("docker run failed"), "REPOSITORY_SANDBOX_UNAVAILABLE"),
        (NativeCheckpointAuthorizationError("native Root checkpoint has no server checkpoint authorization"), "CHECKPOINT_NOT_AUTHORIZED"),
        (DurableUsageCommitError("Durable usage commit failed"), "USAGE_RECORDING_FAILED"),
        (AssessmentApiError(500, "ASSESSMENT_PROVENANCE_INTEGRITY_MISMATCH"), "PLATFORM_INTEGRITY_ERROR"),
        (AssessmentApiError(422, "ASSESSMENT_EVIDENCE_PIN_MISMATCH"), "PLATFORM_INTEGRITY_ERROR"),
        (APIConnectionError(request=httpx.Request("POST", "https://provider.invalid/v1/messages")), "MODEL_PROVIDER_UNAVAILABLE"),
        (ModelRefusalError(), "MODEL_REFUSAL"),
        (ModelError("provider rejected the request"), "MODEL_CALL_FAILED"),
        (ProviderFirstOutputTimeout("no first output"), "MODEL_CALL_FAILED"),
        (_StatusError(503), "MODEL_CALL_FAILED"),
        (_StatusError(401), "MODEL_PROVIDER_UNAVAILABLE"),
        (_StatusError(403), "MODEL_PROVIDER_UNAVAILABLE"),
        (TerminalCredentialError("x"), "MODEL_PROVIDER_UNAVAILABLE"),
        (AssessmentApiError(403, "ASSESSMENT_EXECUTION_LEASE_INVALID"), "EXECUTION_LEASE_LOST"),
        (AssessmentApiError(409, "ASSESSMENT_NOT_ACTIVE"), "INTERNAL_ERROR"),
        (WorkerCallbackError("callback failed", status_code=500, error_code="X"), "INTERNAL_ERROR"),
        (ValueError("unexpected"), "INTERNAL_ERROR"),
    ],
)
def test_classifies_known_failures(error: BaseException, reason: str) -> None:
    assert classify_runtime_failure(error) == reason


def test_classifies_through_the_cause_chain() -> None:
    try:
        try:
            raise GraphifyIndexError("inner")
        except GraphifyIndexError as inner:
            raise RuntimeError("wrapper") from inner
    except RuntimeError as outer:
        assert classify_runtime_failure(outer) == "REPOSITORY_INDEX_FAILED"


def test_usage_commit_error_is_still_a_model_error() -> None:
    assert issubclass(DurableUsageCommitError, ModelError)
    assert issubclass(NativeCheckpointAuthorizationError, RuntimeError)
    assert issubclass(DockerSandboxError, RuntimeError)


@pytest.mark.parametrize(
    ("cause", "reason"),
    [
        (WorkerCallbackError("c", status_code=500, error_code="X"), "INTERNAL_ERROR"),
        (WorkerCallbackError("c", status_code=401, error_code="X"), "INTERNAL_ERROR"),
        (AssessmentApiError(500, "ASSESSMENT_PROVENANCE_INTEGRITY_MISMATCH"), "PLATFORM_INTEGRITY_ERROR"),
    ],
)
def test_wrapped_platform_errors_are_never_reported_as_model_failures(cause: BaseException, reason: str) -> None:
    try:
        try:
            raise cause
        except BaseException as inner:
            raise RuntimeError("wrapper") from inner
    except RuntimeError as outer:
        assert classify_runtime_failure(outer) == reason


def test_a_classifier_internal_failure_settles_as_internal_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(_error: BaseException) -> str | None:
        raise RuntimeError("classifier bug")

    monkeypatch.setattr("assessment_root.failure_reasons._classify_one", broken)
    assert classify_runtime_failure(ModelError("provider rejected the request")) == "INTERNAL_ERROR"

@pytest.mark.parametrize(("metadata", "request_id"), [
    ({"request_id": "req_123"}, "req_123"),
    ({"headers": {"request-id": "req_header"}}, "req_header"),
    ({"request_id": "invalid\nvalue"}, None),
    ({}, None),
])
def test_refusal_log_extracts_only_safe_provider_fields(metadata, request_id):
    # The raw message includes arbitrary provider prose, which must not become log metadata.
    refusal = ModelRefusalError(raw_message=AIMessage(
        content="refusal details",
        response_metadata={"stop_reason": "refusal", **metadata},
        id="message-id-is-not-a-provider-request-id",
    ))
    outer = RuntimeError("graph wrapper")
    outer.__cause__ = refusal
    assert classify_runtime_failure(outer) == "MODEL_REFUSAL"
    assert model_refusal_log_fields(outer) == {
        "stop_reason": "refusal", "provider_request_id": request_id,
    }
