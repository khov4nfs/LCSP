"""A silent first-output timeout is the only transport failure normalized as no usage."""
from middleware.failure_policy import ProviderFirstOutputTimeout
from middleware.provider_rejection import (
    FIRST_OUTPUT_TIMEOUT_REJECTION,
    first_output_timeout_evidence,
    provider_no_usage_evidence,
    verified_quota_rejection,
)


def test_fully_silent_timeout_is_no_usage_evidence():
    error = ProviderFirstOutputTimeout("silent", events_received=0)
    assert first_output_timeout_evidence(error) == FIRST_OUTPUT_TIMEOUT_REJECTION
    assert provider_no_usage_evidence(error) == FIRST_OUTPUT_TIMEOUT_REJECTION


def test_timeout_after_any_event_stays_unknown():
    # Metadata chunks may already carry billed input tokens.
    assert first_output_timeout_evidence(ProviderFirstOutputTimeout("late", events_received=1)) is None


def test_wrapped_silent_timeout_is_recognized_and_other_errors_are_not():
    wrapper = RuntimeError("wrapped")
    wrapper.__cause__ = ProviderFirstOutputTimeout("silent", events_received=0)
    assert first_output_timeout_evidence(wrapper) == FIRST_OUTPUT_TIMEOUT_REJECTION
    assert provider_no_usage_evidence(TimeoutError("generic")) is None


def test_recovery_replays_only_exact_persisted_evidence():
    assert verified_quota_rejection({"providerRejection": dict(FIRST_OUTPUT_TIMEOUT_REJECTION)}) == FIRST_OUTPUT_TIMEOUT_REJECTION
    assert verified_quota_rejection({"providerRejection": {**FIRST_OUTPUT_TIMEOUT_REJECTION, "extra": "x"}}) is None
