"""Shared terminal failure classification for model calls and queue delivery."""
import httpx
from anthropic import APIConnectionError as AnthropicAPIConnectionError, APITimeoutError as AnthropicAPITimeoutError
from anthropic import APIStatusError as AnthropicStatusError
from langchain_anthropic.chat_models import AnthropicModelNotFoundError
from langchain.agents.structured_output import StructuredOutputError
from langchain_core.exceptions import (
    ModelAuthenticationError,
    ModelError,
    ModelPermissionDeniedError,
)
from pydantic import ValidationError


_AUTH_FAILURE_STATUSES = frozenset({401, 403})
# Typed provider rejections of the credential, not of the request. They are
# non-retryable for the same credential, yet another credential or provider may succeed.
_CREDENTIAL_MODEL_ERRORS = (ModelAuthenticationError, ModelPermissionDeniedError)
_PROVIDER_CAPACITY_STATUSES = frozenset({402, 429})
_PROVIDER_QUOTA_EXHAUSTION_CODES = frozenset(
    {
        "allowance_exhausted",
        "billing_hard_limit_reached",
        "insufficient_balance",
        "insufficient_quota",
        "quota_exceeded",
    }
)
_PROVIDER_CAPACITY_CODES = _PROVIDER_QUOTA_EXHAUSTION_CODES | {"rate_limit_exceeded"}
_PROVIDER_ROUTE_INCOMPATIBILITY_CODES = frozenset(
    {
        "upstream_unprocessable_request",
    }
)
# The route is down, not the request. Providers report a withdrawn, overloaded or
# not-yet-live model as a 400/404 "invalid request", which reads exactly like a
# malformed payload but is the opposite: the request is fine and the same request
# succeeds on another provider. Classified separately so provider fallback runs
# instead of the task dying on a route outage.
_PROVIDER_MODEL_UNAVAILABLE_CODES = frozenset(
    {
        "model_decommissioned",
        "model_not_available",
        "model_not_found",
        "model_overloaded",
        "model_unavailable",
    }
)


# A provider route's model declined to answer one sample ("I can't help with that request"). Some
# gateways report it as a mid-stream error carrying a 400-like code, which reads exactly like a
# rejected request but is the opposite: the request is fine and another sample or route answers it.
_PROVIDER_REFUSAL_PHRASES = (
    "can't help with that",
    "cannot help with that",
    "can't assist with that",
    "cannot assist with that",
    "unable to help with that",
    "unable to assist with that",
    # Inception's wording for a safety refusal of legal text that merely describes prohibited conduct.
    "can't help with this because it involves",
    "cannot help with this because it involves",
    "potentially dangerous or harmful content",
)

_PAID_RETRY_SAFE_ATTRIBUTE = "_lcsp_paid_retry_safe"


def paid_retry_is_safe(error: BaseException) -> bool:
    """Business purpose: Decide whether a metered provider failure is safe to resend.

    Business rules:
    - A paid attempt may be retried only when its own exception carries server-confirmed no-usage and slot-release evidence.
    - Missing, unknown, or unmetered outcomes do not grant retry permission.

    Execution flow:
    1. Walk the exception cause/context chain once.
    2. Return true only for an explicit retry-safe marker on that failure.

    Failure cases:
    - An absent marker or cyclic exception chain returns false.

    Side effects:
    - Pure classification; it does not alter billing state or initiate a provider call.
    """
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if getattr(current, _PAID_RETRY_SAFE_ATTRIBUTE, False) is True:
            return True
        current = current.__cause__ or current.__context__
    return False


def mark_paid_retry_safety(error: BaseException, *, confirmed_no_usage: bool) -> None:
    """Business purpose: Attach the settlement authority's retry decision to the original provider exception.

    Business rules:
    - Only a durable CONFIRMED_NO_USAGE response with a released slot can set the marker true.
    - The original provider exception remains the error surfaced to callers.

    Execution flow:
    1. Set a boolean marker on the provider exception after settlement completes.
    2. Let retry, credential, and route policies consult the same marker.

    Failure cases:
    - Immutable exception instances simply remain unmarked and therefore fail closed.

    Side effects:
    - Mutates only the in-memory provider exception; no billing, logging, or network operation.
    """
    try:
        setattr(error, _PAID_RETRY_SAFE_ATTRIBUTE, confirmed_no_usage is True)
    except Exception:
        # An unmarkable exception cannot prove that replay is safe.
        return


class TerminalCredentialError(RuntimeError):
    """Every configured credential has failed; do not retry the list."""


class ProviderFirstOutputTimeout(TimeoutError):
    """The provider stream produced no model output before its startup deadline."""

    code = "provider_first_output_timeout"

    def __init__(self, message: str = "", *, events_received: int = 0) -> None:
        super().__init__(message)
        # Zero means the provider sent nothing at all (not even stream metadata), which is the only
        # silence billing may treat as "no usage"; any received event may already carry billed input.
        self.events_received = events_received


class TerminalSchemaError(ValueError):
    """Structured output repair would repeat a failed task."""


class MalformedToolCallSample(RuntimeError):
    """One model sample emitted tool calls that cannot execute as written.

    Covers arguments cut off at the output-token cap and arguments that fail the
    tool's own schema. Retryable: the rejected sample is discarded before any tool
    runs and the same request is sampled again, so no error text is fed back as a
    repair prompt. A failure that survives the bounded retries stays terminal.
    """


class AgentRunBudgetExceeded(RuntimeError):
    """One agent run used its whole model-call budget without finishing.

    Terminal for retry, credential rotation and queue delivery: replaying the same
    run would walk the same unbounded loop and spend the same budget again.
    """

    reason: str | None = None

    def __init__(self, message: str, reason: str | None = None) -> None:
        super().__init__(message)
        if reason is not None:
            self.reason = reason


class PaidAdmissionError(AgentRunBudgetExceeded):
    """Terminal bounded-inference denial; safe metadata only, never a provider fault."""

    def __init__(self, reason: str, run_id: str, attempt_id: str | None = None):
        """Business purpose: Expose a terminal paid-admission refusal to existing governance and capacity telemetry.

        Business rules:
        - A denial never authorizes retry/fallback or implies zero provider exposure.
        Execution flow:
        1. Keep the established safe error identity and observe an aggregate budget-pressure event.
        Failure cases:
        - The constructed exception remains terminal under existing provider/broker policy.
        Side effects:
        - Records a bounded process-local denial counter; performs no paid call or settlement.
        """
        self.reason, self.run_id, self.attempt_id = reason, run_id, attempt_id
        super().__init__(f"Paid inference admission stopped: {reason}")
        from tools.common.capabilities.agent_runtime.root_capacity import observe_provider_pressure
        observe_provider_pressure(self)


def is_paid_admission_error(error: BaseException) -> bool:
    """Business purpose: Keep a paid-call admission denial from being treated as a provider failure that can trigger another paid attempt.

    Business rules:
    - Only a PaidAdmissionError in the explicit cause/context chain establishes this classification.
    - Traverse chained exceptions once so a cyclic chain cannot loop indefinitely.

    Execution flow:
    1. Follow each exception's cause, falling back to its context.
    2. Return true on the first PaidAdmissionError; otherwise return false at the end of the chain.

    Failure cases:
    - An unrelated exception chain returns false; this classifier does not infer admission denial from status codes.

    Side effects:
    - Pure classification; it does not log, persist state, or invoke a provider.
    """
    seen: set[int] = set()
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        if isinstance(error, PaidAdmissionError):
            return True
        error = error.__cause__ or error.__context__
    return False


class NoProgressDetected(RuntimeError):
    """The Agent repeated the same ineffective action after no-progress feedback."""


class StructuredOutputRejected(TerminalSchemaError):
    """A provider model's own structured output failed the contract.

    Still terminal for retry, credential rotation and queue delivery (repairing with the
    same model would repeat it), but provider-specific: another provider may succeed.
    """


def is_structured_output_rejection(error: BaseException) -> bool:
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, StructuredOutputRejected):
            return True
        current = current.__cause__ or current.__context__
    return False


def error_status(error: BaseException) -> int | None:
    """Return the first integer HTTP-like status found on an exception chain."""
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        status = getattr(current, "status_code", None) or getattr(current, "code", None)
        if isinstance(status, int):
            return status
        current = current.__cause__ or current.__context__
    return None


def _error_codes(error: BaseException) -> set[str]:
    codes: set[str] = set()
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        for attr in ("error_code", "type", "code"):
            value = getattr(current, attr, None)
            if isinstance(value, str) and value.strip():
                codes.add(value.strip().lower())
        for payload in (
            getattr(current, "body", None),
            getattr(current, "response", None),
        ):
            if isinstance(payload, dict):
                error_payload = payload.get("error")
                if isinstance(error_payload, dict):
                    for key in ("code", "type"):
                        value = error_payload.get(key)
                        if isinstance(value, str) and value.strip():
                            codes.add(value.strip().lower())
                    message = error_payload.get("message")
                    if isinstance(message, str):
                        normalized_message = (
                            message.lower().replace("_", " ").replace("-", " ")
                        )
                        if (
                            "allowance exhausted" in normalized_message
                            or "insufficient quota" in normalized_message
                            or (
                                "monthly allowance" in normalized_message
                                and "used up" in normalized_message
                            )
                        ):
                            codes.add("allowance_exhausted")
        text = str(current).lower()
        for code in _PROVIDER_CAPACITY_CODES | _PROVIDER_MODEL_UNAVAILABLE_CODES:
            if code in text:
                codes.add(code)
        current = current.__cause__ or current.__context__
    return codes


def _is_credential_model_error(error: BaseException) -> bool:
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, _CREDENTIAL_MODEL_ERRORS):
            return True
        current = current.__cause__ or current.__context__
    return False


def is_auth_failure(error: BaseException) -> bool:
    """Return whether the provider rejected the credential (401/403 or typed auth error).

    An auth failure is never retried with the same credential (see retry_model_error),
    but it is not a terminal task error: credential and provider fallback may continue.
    """
    return error_status(error) in _AUTH_FAILURE_STATUSES or _is_credential_model_error(error)


_GATEWAY_INTERRUPTION_STATUSES = frozenset({502, 520, 524})
# A streamed response that the peer cut mid-body surfaces as a raw httpx transport error rather than
# an Anthropic connection error; like the SDK's own connection failure it says nothing about the credential.
_STREAM_TRANSPORT_ERRORS = (httpx.RemoteProtocolError, httpx.ReadError, httpx.ConnectError, httpx.WriteError)


def deepseek_http_status(error: BaseException) -> int | None:
    """Business purpose: Identify failures subject to DeepSeek account and service limits.

    Business rules:
    - Only the native SDK request to the official HTTPS host identifies DeepSeek.
    Execution flow:
    1. Inspect the underlying HTTP status error through framework wrappers.
    2. Match its actual request origin before returning the status.
    Failure cases:
    - Missing HTTP evidence or another gateway leaves its existing policy in force.
    Side effects:
    - Read-only inspection without logging request data or authorizing replay.
    """
    # A shared Anthropic protocol or a model alias cannot identify a provider account.
    for current in _exception_chain(error):
        if isinstance(current, AnthropicStatusError):
            url = current.request.url
            if url.scheme == "https" and url.host == "api.deepseek.com":
                return current.status_code
            break
    return None


def is_retryable_provider_interruption(error: BaseException) -> bool:
    """Business purpose: Retain recoverable provider interruptions for bounded model retry.

    Business rules:
    - Authentication and quota failures do not qualify; HTTP 529 and structured overloaded_error qualify.
    - DeepSeek 500/503 and gateway 503 with bad_response_status_code qualify as upstream interruptions.
    - A New API CPU overload 503 qualifies only with confirmed no usage and a released slot.
    - Gateway HTTP 502, 520 and 524 and stream_timeout are interruptions. They never override an uncertain paid-attempt outcome.
    - A selected-rule first-output timeout qualifies without treating every credential exhaustion as recoverable.
    - Anthropic connection failures and raw stream transport drops (peer closed the body early, read/connect/write errors) qualify; SDK request timeouts retain their existing treatment.
    Execution flow:
    1. Exclude authentication and quota rejection.
    2. Check the stream error code/status, then walk causes for a first-output timeout or connection failure.
    Failure cases:
    - Unrecognized exception types return false; authentication and depleted-quota rejections never gain retry permission from a nested overload code.
    Side effects:
    - Pure exception classification; no inference, credential health changes or persistence.
    """
    if (
        any(hasattr(current, _PAID_RETRY_SAFE_ATTRIBUTE) for current in _exception_chain(error))
        and not paid_retry_is_safe(error)
    ) or is_auth_failure(error) or is_provider_quota_exhaustion(error):
        return False
    status = error_status(error)
    codes = _error_codes(error)
    # A generic gateway 500 can also mask policy rejection. Only a settled API
    # interruption can resume the existing checkpoint within the normal retry budget.
    if status == 500 and "api_error" in codes and paid_retry_is_safe(error):
        return not is_terminal_task_error(error) and not is_provider_refusal(error)
    # Preserve transient DeepSeek failures for bounded retry only after the paid-outcome gate.
    if status in (500, 503) and deepseek_http_status(error) == status:
        return True
    # Preserve ordinary credential rotation for generic 503s; this gateway
    # explicitly reports that the upstream provider returned an unavailable response.
    # Gateway failures can interrupt a pending graph node without implicating its credential.
    # The paid-attempt gate above still vetoes retry when the settlement is uncertain.
    if status in _GATEWAY_INTERRUPTION_STATUSES or "stream_timeout" in codes or status == 529 or (
        "overloaded_error" in codes or (status == 503 and "bad_response_status_code" in codes)
    ):
        return True
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        # The gateway CPU error identifies a temporary interruption, never a billing receipt.
        body = getattr(current, "body", None)
        if getattr(current, "status_code", None) == 503 and isinstance(body, dict):
            payload = body.get("error", body)
            if isinstance(payload, dict) and payload.get("type") == "new_api_error":
                message = payload.get("message")
                if isinstance(message, str) and message.startswith("system cpu overloaded (current:"):
                    return paid_retry_is_safe(error)
        # A read timeout may follow billable chunks. Only explicit no-usage settlement permits replay.
        if isinstance(current, httpx.ReadTimeout):
            return paid_retry_is_safe(error)
        if isinstance(current, ProviderFirstOutputTimeout):
            return True
        if isinstance(current, AnthropicAPITimeoutError):
            return False
        if isinstance(current, (AnthropicAPIConnectionError, *_STREAM_TRANSPORT_ERRORS)):
            return True
        current = current.__cause__ or current.__context__
    return False


def is_provider_capacity_failure(error: BaseException) -> bool:
    if error_status(error) in _PROVIDER_CAPACITY_STATUSES:
        return True
    return bool(_error_codes(error) & _PROVIDER_CAPACITY_CODES)


def is_provider_quota_exhaustion(error: BaseException) -> bool:
    """A depleted allowance cannot recover during a short rate-limit cooldown."""
    return bool(_error_codes(error) & _PROVIDER_QUOTA_EXHAUSTION_CODES)


def is_provider_route_incompatibility(error: BaseException) -> bool:
    """Return whether an external provider route rejected a valid agent turn shape."""
    return (
        error_status(error) == 422
        and bool(_error_codes(error) & _PROVIDER_ROUTE_INCOMPATIBILITY_CODES)
    )


def is_provider_model_unavailable(error: BaseException) -> bool:
    """Business purpose: Distinguish an unavailable provider model route from a rejected task so another configured route can be considered.

    Business rules:
    - An Anthropic model-not-found exception or a recognized provider model-unavailable code establishes the condition.
    - Route unavailability is not terminal for the task, but retrying that same route within the turn is not useful.

    Execution flow:
    1. Search the cause/context chain for AnthropicModelNotFoundError, guarding against cycles.
    2. If none is present, check the error-code set for a recognized unavailable-model code.

    Failure cases:
    - Unrecognized errors return false and remain subject to the other retry classifiers.

    Side effects:
    - Pure classification with no provider calls or state changes.
    """
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, AnthropicModelNotFoundError):
            return True
        current = current.__cause__ or current.__context__
    return bool(_error_codes(error) & _PROVIDER_MODEL_UNAVAILABLE_CODES)


def is_provider_refusal(error: BaseException) -> bool:
    """Business purpose: Identify a provider refusal of one generated sample so retry policy can resample or use another route.

    Business rules:
    - A content_filter code or a recognized refusal phrase in the chained error text is treated as a sample refusal.
    - A refusal is not by itself a terminal task error because a later sample or route may answer.

    Execution flow:
    1. Check normalized provider error codes for content_filter.
    2. Traverse the cause/context chain once, normalize apostrophes and casing, and search for known refusal phrases.
    3. Return false when no refusal signal is found.

    Failure cases:
    - Unrecognized wording and codes return false; the classifier does not interpret arbitrary provider text as a refusal.

    Side effects:
    - Pure classification; it does not retry or change route state.
    """
    if "content_filter" in _error_codes(error):
        return True
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        text = str(current).lower().replace("\u2019", "'")
        if any(phrase in text for phrase in _PROVIDER_REFUSAL_PHRASES):
            return True
        current = current.__cause__ or current.__context__
    return False


def is_terminal_task_error(error: BaseException) -> bool:
    """Business purpose: Stop retries for failures that cannot converge by resending the same rejected task payload.

    Business rules:
    - Type, validation, structured-output, terminal credential, run-budget, and no-progress errors in the chain are terminal.
    - Callback-client rejection and provider 400/404/413/422 errors are terminal unless classified as model unavailability or a provider refusal.
    - Non-retryable ModelError is terminal except for credential-specific and unavailable-model errors, which other policies may route around.

    Execution flow:
    1. Walk the cause/context chain once and check the explicit terminal exception classes.
    2. Check callback-client rejection and request-level provider statuses with the model-unavailable and refusal exceptions.
    3. Apply ModelError retryability rules, then return false if the chain has no terminal signal.

    Failure cases:
    - A non-terminal result does not guarantee retry success; it leaves the decision to credential, provider-route, and model retry policies.

    Side effects:
    - Pure classification; it does not mutate task state or invoke a model.
    """
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, (TypeError, ValidationError, StructuredOutputError, TerminalSchemaError, TerminalCredentialError, AgentRunBudgetExceeded, NoProgressDetected)):
            return True
        # New API can wrap a policy refusal in HTTP 500. Replaying it on another route cannot fix the input.
        body = getattr(current, "body", None)
        if isinstance(body, dict):
            payload = body.get("error", body)
            if (isinstance(payload, dict) and payload.get("type") == "new_api_error"
                    and str(payload.get("message", "")).lower().startswith("user sensitive words detected:")):
                return True
        # Our own API rejected this payload. The boundary re-runs the model on every
        # redelivery, so requeueing an identical rejected decision is an unbounded spend
        # that never converges; fail loudly instead. Duck-typed to keep the queue policy
        # independent of the API client module.
        if getattr(current, "callback_client_error", False):
            return True
        # Provider request/schema rejection cannot succeed with the same request.
        # A model-unavailability code arrives with the same status but means the
        # route is down, not the request, so it stays non-terminal and falls back.
        status = getattr(current, "status_code", None) or getattr(current, "code", None)
        if (
            # Retrying an oversized request unchanged cannot resolve HTTP 413.
            status in (400, 404, 413, 422)
            and not is_provider_model_unavailable(current)
            and not is_provider_refusal(current)
        ):
            return True
        # A non-retryable credential rejection only rules out the same credential; it is
        # classified by is_auth_failure so credential/provider fallback can continue.
        if (
            isinstance(current, ModelError)
            and not current.is_retryable
            and not isinstance(current, _CREDENTIAL_MODEL_ERRORS)
            and not is_provider_model_unavailable(current)
        ):
            return True
        current = current.__cause__ or current.__context__
    return False


def is_terminal_boundary_error(error: BaseException) -> bool:
    """Return whether a failure that escaped the model stack must stop the whole task.

    Inside the model stack an auth failure moves to another credential or provider. Once
    it escapes to a task boundary, every eligible route has already been tried, so
    redelivering the task would only resend a rejected credential. A non-retryable
    boundary failure is never redelivered either, so retrying is pointless.
    """
    return (
        is_terminal_task_error(error)
        or is_auth_failure(error)
        or _is_non_retryable_boundary_error(error)
    )


def _is_non_retryable_boundary_error(error: BaseException) -> bool:
    # Duck-typed to keep the failure policy independent of the Agent Runtime module.
    return any(
        cls.__name__ == "NonRetryableAgentBoundaryError" for cls in type(error).__mro__
    )


def retry_model_error(error: Exception) -> bool:
    # Re-sending the same request with the same rejected credential cannot succeed.
    # Queue redelivery policy lives in is_terminal_boundary_error.
    """Business purpose: Decide whether the model retry layer may resubmit a failed inference.

    Business rules:
    - Paid-call admission, unresolved paid outcomes, terminal task, authentication, provider-capacity, and unavailable-model failures are not retried.
    - Other errors remain eligible for the surrounding bounded model retry policy.

    Execution flow:
    1. Apply each exclusion classifier to the original error and its chained causes.
    2. Return true only when none of the excluded conditions applies.

    Failure cases:
    - Classification alone does not guarantee another attempt; outer retry limits and provider routing still govern execution.

    Side effects:
    - Pure classification with no scheduling, logging, or provider call.
    """
    has_paid_outcome = any(
        hasattr(current, _PAID_RETRY_SAFE_ATTRIBUTE)
        for current in _exception_chain(error)
    )
    return (
        (paid_retry_is_safe(error) or not has_paid_outcome)
        and not is_paid_admission_error(error)
        and not is_terminal_task_error(error)
        and not is_auth_failure(error)
        and not is_provider_capacity_failure(error)
        # Resending to a model the provider just called unavailable only burns
        # the retry budget that provider fallback needs.
        and not is_provider_model_unavailable(error)
    )


def _exception_chain(error: BaseException):
    """Business purpose: Traverse an exception cause/context chain once for retry-policy markers.

    Business rules:
    - Visit each exception identity at most once and prefer explicit cause over implicit context.

    Execution flow:
    1. Start at the supplied exception.
    2. Yield each unseen exception and follow its cause/context until absent or repeated.

    Failure cases:
    - Cyclic chains stop after every unique exception has been yielded.

    Side effects:
    - Pure iteration over in-memory exceptions; no state mutation or provider operation.
    """
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        yield current
        current = current.__cause__ or current.__context__
