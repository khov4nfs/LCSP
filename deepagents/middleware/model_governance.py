"""Official LangChain middleware shared by LCSP model-assisted boundaries."""

from __future__ import annotations

from langchain.agents import create_agent
from langchain.agents.middleware import (
    AgentMiddleware,
    ModelRetryMiddleware,
    PIIMiddleware,
)
import json
import re
from collections.abc import Callable, Sequence
from functools import partial

from langchain.agents.middleware import ModelResponse
from langchain.agents.middleware.pii import PIIMatch
from langchain.agents.structured_output import (
    AutoStrategy,
    OutputToolBinding,
    ProviderStrategy,
    ToolStrategy,
)
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.messages.utils import count_tokens_approximately
from langchain_core.tools import BaseTool, ToolException
from pydantic import ValidationError
from deepagents.middleware.subagents import GENERAL_PURPOSE_SUBAGENT
from middleware.provider_fallback import ProviderFallbackMiddleware
from middleware.provider_schema import ProviderSchemaCompatibilityMiddleware
from middleware.tool_contracts import request_tool_contracts
from middleware.token_fallback import TokenFallbackMiddleware, model_protocol
from middleware.usage_metering import (
    AgentRoleMiddleware,
    UsageMeteringMiddleware,
    advance_schema_rejected_sample,
    output_token_limit,
    response_shape,
)
from middleware.failure_policy import (
    StructuredOutputRejected,
    MalformedToolCallSample,
    TerminalSchemaError,
    retry_model_error,
)

from tools.common.capabilities.platform.logging import get_logger

from middleware.redaction import (
    ANTHROPIC_KEY_PATTERN,
    AWS_ACCESS_KEY_PATTERN,
    BEARER_TOKEN_PATTERN,
    GITHUB_TOKEN_PATTERN,
)
from middleware.additional_privacy import detect_additional_private_values, detect_numeric_personal_values
from middleware.source_pii import detect_credential_values, detect_emails_preserving_json, detect_phone_numbers


_PYDANTIC_INPUT_VALUE = re.compile(r", input_value=.*?, input_type=", re.DOTALL)


def _rejection_detail(response) -> str:
    """Field paths and error types of the rejected structured output, without its values."""
    for message in response.result:
        if isinstance(message, ToolMessage) and isinstance(message.content, str):
            text = " ".join(_PYDANTIC_INPUT_VALUE.sub(", input_type=", message.content).split())
            return f": {text[:400]}"
    return ""


logger = get_logger(__name__)


class OneNativeSchemaRepair:
    """Explicit per-invocation opt-in; the shared guard permits one native correction."""

    def __call__(self, error):
        """Business purpose: Give the model one safe, actionable correction message after native structured-output validation fails.

        Business rules:
        - Remove Pydantic input_value details, normalize whitespace, and cap the diagnostic at 400 characters.
        - Tell the model to correct its output against the supplied schema and identities.

        Execution flow:
        1. Convert the validation error to text and redact input values.
        2. Collapse whitespace, truncate the detail, and prefix it with the output-contract correction instruction.

        Failure cases:
        - The callback returns bounded feedback rather than raising when the error text contains no usable detail.

        Side effects:
        - Pure formatting; it does not change messages or invoke a model.
        """
        detail = " ".join(_PYDANTIC_INPUT_VALUE.sub(", input_type=", str(error)).split())
        return "Output contract rejected: " + detail[:400] + ". Correct the returned data to the supplied schema and identities."

    def allow_feedback(self, messages, names):
        # Native subagents reuse their compiled graph across concurrent task conversations.
        """Business purpose: Prevent repeated native schema-repair feedback within the same tool conversation.

        Business rules:
        - Feedback is disallowed when a ToolMessage from one of the governed tool names already starts with the repair prefix.
        - The decision is derived from the supplied conversation messages, so concurrent conversations do not share repair state.

        Execution flow:
        1. Scan messages for a matching ToolMessage name and repair-prefix content.
        2. Return false when prior repair feedback exists; otherwise return true.

        Failure cases:
        - Messages without a matching tool feedback message allow the single repair path.

        Side effects:
        - Pure conversation inspection; it does not mutate messages or persist a repair counter.
        """
        return not any(
            isinstance(message, ToolMessage)
            and message.name in names
            and isinstance(message.content, str)
            and message.content.startswith("Output contract rejected:")
            for message in messages
        )


def _log_model_retry_decision(error: Exception) -> bool:
    """Business purpose: Make bounded model retry decisions auditable without replacing the provider's original error.

    Business rules:
    - Retry permission comes only from retry_model_error and its metering settlement guard.
    - Logs include error class, HTTP status, safe gateway code, and decision; never request content or credentials.

    Execution flow:
    1. Classify the exception with the shared retry policy.
    2. Extract bounded scalar diagnostics from the exception chain.
    3. Emit one decision log and return the classification unchanged.

    Failure cases:
    - Missing optional diagnostics are logged as absent and do not change retry permission.

    Side effects:
    - Emits structured operational logging only; it does not settle, retry, or alter the exception.
    """
    retry = retry_model_error(error)
    status_code = None
    error_code = None
    provider_request_id = None
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        status_code = status_code or getattr(current, "status_code", None)
        error_code = error_code or getattr(current, "type", None) or getattr(current, "error_code", None)
        response = getattr(current, "response", None)
        headers = getattr(response, "headers", None)
        if headers is not None:
            provider_request_id = (
                provider_request_id
                or headers.get("x-oneapi-request-id")
                or headers.get("request-id")
                or headers.get("x-request-id")
            )
        current = current.__cause__ or current.__context__
    logger.warning(
        "MODEL_RETRY_DECISION",
        error_type=type(error).__name__,
        status_code=status_code if isinstance(status_code, int) else None,
        error_code=error_code[:100] if isinstance(error_code, str) else None,
        provider_request_id=provider_request_id[:160] if isinstance(provider_request_id, str) else None,
        retry=retry,
    )
    return retry


class StopSchemaRepairMiddleware(AgentMiddleware):
    """Preserve native output and enforce the explicit request's schema repair policy."""

    @staticmethod
    def _check(request, response):
        # A sample whose tool calls cannot execute would otherwise reach the tool
        # node and end the whole run as a terminal schema error; discard it before
        # any tool runs so ModelRetry re-samples the same request instead.
        """Business purpose: Enforce structured-output and tool-call contracts before malformed model samples reach tool execution or assessment logic.

        Business rules:
        - Malformed tool-call samples are rejected first; requests without a governed response format and provider-native strategies pass through.
        - A native schema repair is allowed only for the explicit OneNativeSchemaRepair strategy and only before prior repair feedback.
        - Text-only output for a tool strategy is accepted only when it parses as one schema-valid JSON object.

        Execution flow:
        1. Inspect the response for capped or malformed tool calls and reject such a sample before tool execution.
        2. Pass through ungoverned formats or an already populated structured response.
        3. Detect schema-tool validation feedback; allow the one opted-in repair or raise a structured-output rejection.
        4. For a final text-only response, parse and validate the JSON object, returning it as structured output only when a schema matches.
        5. Pass through responses that do not violate these conditions.

        Failure cases:
        - Raise MalformedToolCallSample for an unusable tool-call sample and StructuredOutputRejected for disabled repair or invalid text-only structured output.
        - Record a schema-rejected sample for billing identity and log its shape before raising.

        Side effects:
        - Advances the scoped billing identity for a replacement sample and may log its rejection. It does not execute tools or call a model.
        """
        reason = _malformed_tool_call_reason(request, response)
        if reason is not None:
            logger.warning("MODEL_MALFORMED_TOOL_CALL_SAMPLE", reason=reason, sample=response_shape(response))
            # Metering may already have settled this sample. A bounded replacement
            # gets a separate billing operation without weakening the settled fence.
            advance_schema_rejected_sample()
            raise MalformedToolCallSample(reason)
        output_format = request.response_format
        if output_format is None or isinstance(output_format, ProviderStrategy):
            return response
        if response.structured_response is not None:
            return response
        schema = output_format.schema if isinstance(output_format, (AutoStrategy, ToolStrategy)) else output_format
        strategy = output_format if isinstance(output_format, ToolStrategy) else ToolStrategy(schema)
        names = {spec.name for spec in strategy.schema_specs}
        if any(isinstance(message, ToolMessage) and message.name in names for message in response.result):
            if isinstance(strategy.handle_errors, OneNativeSchemaRepair) and strategy.handle_errors.allow_feedback(request.messages, names):
                return response
            raise StructuredOutputRejected(
                "Structured output schema validation failed; automatic repair disabled"
                + _rejection_detail(response)
            )
        final = next(
            (message for message in reversed(response.result) if isinstance(message, AIMessage)),
            None,
        )
        if final is not None and not final.tool_calls:
            # Tool strategy forces tool_choice, so a text-only answer broke the contract
            # (some OpenAI-compatible gateway routes do this). Accept it only when the text is exactly one schema-valid
            # JSON object; otherwise reject it so provider fallback can try a provider with
            # native structured output instead of ending the agent with no handoff.
            parsed = _parse_text_structured_output(final, strategy)
            if parsed is None:
                raise StructuredOutputRejected(
                    "Model answered without the structured-output tool; automatic repair disabled"
                )
            return ModelResponse(result=response.result, structured_response=parsed)
        return response

    @staticmethod
    def _check_tool(response):
        # ToolNode converts argument ValidationError into this error ToolMessage.
        # Stop before it becomes another model prompt; ordinary tool results pass.
        if (isinstance(response, ToolMessage) and response.status == "error"
                and isinstance(response.content, str)
                and response.content.startswith("Error invoking tool '")):
            raise TerminalSchemaError("Tool argument schema validation failed; automatic repair disabled")
        return response

    @staticmethod
    def _tool_failure(request):
        """Business purpose: Give the model safe feedback for an explicit tool failure.
        Business rules:
        - Keep the original call identity and never authorize replay or expose exception text.
        Execution flow:
        1. Bind a fixed failure code to the rejected tool call.
        Failure cases:
        - Missing call identity is a protocol error and propagates.
        Side effects:
        - Creates an in-memory observation without executing a tool.
        """
        return ToolMessage(
            name=request.tool_call["name"], tool_call_id=request.tool_call["id"], status="error",
            content=json.dumps({"ok": False, "code": "TOOL_EXECUTION_FAILED", "retryable": False}),
        )

    def wrap_tool_call(self, request, handler):
        """Business purpose: Report explicit tool failures on synchronous turns.
        Business rules:
        - Preserve admission, cancellation and schema stops.
        Execution flow:
        1. Dispatch once and validate the result or report a declared tool failure.
        Failure cases:
        - All other exceptions propagate to the runtime.
        Side effects:
        - Invokes the supplied handler once without retry.
        """
        # Only ToolException is intended for model feedback. Never copy its raw message.
        try:
            return self._check_tool(handler(request))
        except ToolException:
            return self._tool_failure(request)

    async def awrap_tool_call(self, request, handler):
        """Business purpose: Report explicit tool failures on asynchronous turns.
        Business rules:
        - Preserve admission, cancellation and schema stops.
        Execution flow:
        1. Await one tool result and apply the same checks as synchronous dispatch.
        Failure cases:
        - All other exceptions propagate to the runtime.
        Side effects:
        - Awaits one handler invocation without retry.
        """
        # Preserve the same narrow exception boundary for concurrent calls.
        try:
            return self._check_tool(await handler(request))
        except ToolException:
            return self._tool_failure(request)

    def wrap_model_call(self, request, handler):
        return self._check(request, handler(request))

    async def awrap_model_call(self, request, handler):
        return self._check(request, await handler(request))


_OUTPUT_CAP_FINISH_REASONS = frozenset({"length", "max_tokens", "MAX_TOKENS"})


def _malformed_tool_call_reason(request, response) -> str | None:
    # Tool contracts are read through one normalizer, so a sample is judged the same way whether the
    # request carries native tools or the dicts a provider middleware rewrote them into (Gemini). A
    # tool that answers invalid arguments itself (``handle_validation_error``) gives the model
    # correction feedback; discarding its sample would only re-roll a mistake that feedback fixes.
    """Business purpose: Identify unusable tool-call samples before the tool node executes them.

    Business rules:
    - Validate against the original request tool contracts even when provider middleware rewrites their representation.
    - Do not discard arguments that the tool itself handles through handle_validation_error.
    - Report only token-cap, parse, field-path, and error-kind information; never include argument values.

    Execution flow:
    1. Build normalized contracts from the request's original tools when available.
    2. Inspect AI messages containing tool calls, first checking output-cap metadata and then unparseable calls.
    3. Validate each known contract unless the tool handles invalid arguments, and return the first issue found.
    4. Return None when no governed tool-call defect is found.

    Failure cases:
    - Tool names without an available contract are not independently rejected here; the authoritative tool boundary remains responsible for them.

    Side effects:
    - Pure inspection and validation; it does not execute tools, log, or mutate the response.
    """
    contracts = request_tool_contracts(request)
    for message in response.result:
        if not isinstance(message, AIMessage):
            continue
        if not (message.tool_calls or message.invalid_tool_calls):
            continue
        metadata = message.response_metadata or {}
        finish = metadata.get("finish_reason") or metadata.get("stop_reason")
        # Some gateways (APX) report a truncated answer as ``end_turn``; the used output tokens still show it.
        used = (message.usage_metadata or {}).get("output_tokens") or 0
        if str(finish) in _OUTPUT_CAP_FINISH_REASONS or used >= output_token_limit(request.model):
            return "Model output hit the output-token cap while emitting tool calls"
        if message.invalid_tool_calls:
            return "Model emitted unparseable tool-call arguments"
        for call in message.tool_calls:
            contract = contracts.get(call["name"])
            if contract is None or contract.answers_invalid_arguments:
                continue
            problems = contract.problems(call["args"])
            if problems:
                # Field paths and error kinds only: never the model's argument values.
                return f"Model emitted invalid arguments for tool {call['name']} ({'; '.join(problems)})"
    return None


def _parse_text_structured_output(message: AIMessage, strategy: ToolStrategy):
    """Business purpose: Recover a schema-valid JSON answer when the model returns text instead of a tool call.

    Business rules:
    - Only visible text may supply one object matching a registered output schema.
    Execution flow:
    1. Extract visible text and remove an optional Markdown fence.
    2. Decode one object and validate it against the available schema bindings.
    Failure cases:
    - Empty, malformed and non-matching answers return None for rejection by the caller.
    Side effects:
    - Read-only parsing preserves the original message for subsequent tool rounds.
    """
    # Thinking and tool blocks can also have a text field. Never parse them as the answer.
    text = message.text.strip()
    if text.startswith("```"):
        text = text.strip("`").strip()
        if text.lower().startswith("json"):
            text = text[4:].strip()
    try:
        payload = json.loads(text)
    except ValueError:
        return None
    if not isinstance(payload, dict):
        return None
    for spec in strategy.schema_specs:
        try:
            return OutputToolBinding.from_schema_spec(spec).parse(payload)
        except Exception:
            continue
    return None


class _AuthorityAwarePIIRedaction(PIIMiddleware):
    """Retain the native privacy policy and bind trusted tool-result redactions."""

    def _redact_message(self, message):
        """Business purpose: Keep masked tool results verifiable when an assessment resumes.

        Business rules:
        - Only a verified original tool result can authorize a masked replacement.
        Execution flow:
        1. Apply the native privacy rule before LangChain writes the tool result.
        2. Bind the masked content to the original call if its receipt is intact.
        Failure cases:
        - Invalid receipts remain invalid so checkpoint validation rejects them.
        Side effects:
        - Returns the native message or a copy with updated receipt metadata.
        """
        # Both tool wrappers can checkpoint before before_model runs. Intercept
        # their shared masking step while the original bytes are still available.
        redacted = super()._redact_message(message)
        if redacted is message or not isinstance(message, ToolMessage):
            return redacted
        from middleware.working_context_policy import bind_authority_redaction

        return bind_authority_redaction(message, redacted)

    def before_model(self, state, runtime):
        """Business purpose: Keep redacted Assessment authority recoverable during compaction.

        Business rules:
        - Native PII detection and redaction remain in force for every original surface.
        Execution flow:
        1. Run the native privacy hook and bind any trusted tool redactions to their existing receipt.
        Failure cases:
        - Invalid or untrusted receipts are not replaced and remain subject to compaction validation.
        Side effects:
        - Updates only the model-facing message state.
        """
        update = super().before_model(state, runtime)
        # LangChain may only record input fingerprints. Preserve that delta
        # without re-emitting unchanged history or rebinding its receipts.
        if update is None or "messages" not in update:
            return update
        from middleware.working_context_policy import bind_authority_redaction

        # When redacting, native PII preserves order and copies only changed messages.
        return {**update, "messages": [
            bind_authority_redaction(original, redacted)
            for original, redacted in zip(state["messages"], update["messages"], strict=True)
        ]}


def _redacting_pii(
    pii_type: str, detector: str | Callable[[str], list[PIIMatch]] | None = None,
) -> PIIMiddleware:
    """Business purpose: Apply shared PII rules to native model data surfaces.
    Business rules:
    - Input, output and tool results use the native redaction strategy with the same detector.
    Execution flow:
    1. Construct the native PII middleware for the requested detector.
    Failure cases:
    - Invalid detector configuration propagates during middleware construction.
    Side effects:
    - Constructs middleware; performs no model call or source mutation.
    """
    return _AuthorityAwarePIIRedaction(
        pii_type,
        detector=detector,
        strategy="redact",
        apply_to_output=True,
        apply_to_tool_results=True,
    )


# Extra samples of one request after a transient or malformed answer. The APX gateway returns
# `task` calls with empty arguments for roughly half of the samples of the same request, so two
# retries (three samples) failed a preparation run about one time in four.
MODEL_RETRIES = 5

# These are framework middleware instances, not a second policy engine. Domain
# guardrails stay at their deterministic persistence boundaries.
MODEL_GOVERNANCE_MIDDLEWARE = (
    # Qualified PII and known signed credentials are scrubbed locally with native hooks.
    _redacting_pii("personal_data", detect_additional_private_values),
    # Check numbers before generic card redaction can replace them with invalid unquoted JSON markers.
    PIIMiddleware("numeric_personal_data", detector=detect_numeric_personal_values,
                  strategy="block", apply_to_output=True, apply_to_tool_results=True),
    # Source excerpts arrive as JSON. Email redaction must keep escapes intact for receipt rebinding.
    _redacting_pii("email", detect_emails_preserving_json),
    _redacting_pii("credit_card"),
    # Phone values are redacted at the same model boundary as email, including delegated research.
    _redacting_pii("phone_number", detect_phone_numbers),
    _redacting_pii("github_token", GITHUB_TOKEN_PATTERN.pattern),
    _redacting_pii("bearer_token", BEARER_TOKEN_PATTERN.pattern),
    _redacting_pii("aws_access_key", AWS_ACCESS_KEY_PATTERN.pattern),
    _redacting_pii("anthropic_key", ANTHROPIC_KEY_PATTERN.pattern),
    # Keep assignment names and line structure available for source analysis.
    _redacting_pii("credential_assignment", detect_credential_values),
    # A synthetic error message has no structured handoff and hides the cause.
    ModelRetryMiddleware(max_retries=MODEL_RETRIES, on_failure="error", retry_on=_log_model_retry_decision),
    # Provider fallback wraps same-provider key rotation. A provider is not left
    # until its configured credential pool has been exhausted.
    ProviderFallbackMiddleware(),
    TokenFallbackMiddleware(),
    # Runs inside token fallback so every retried model instance gets the same
    # provider-compatible response schema.
    ProviderSchemaCompatibilityMiddleware(),
    StopSchemaRepairMiddleware(),
    # Keep metering innermost so provider retry, key rotation and fallback each
    # expose their actual downstream response to one governed billing boundary.
    UsageMeteringMiddleware(),
)



class _GovernedInternalModelRunnable:
    """Runnable for framework-owned LLM work through the exact LCSP agent stack."""

    def __init__(self, model, *, role: str, operation_type: str,
                 governance: Sequence[AgentMiddleware] | None = None,
                 system_prompt: str | None = None, receipt_context=None, receipt_sink=None) -> None:
        # Use LangChain's own agent middleware composer rather than reimplementing
        # wrap/before/after hook semantics. This graph has no tools and therefore
        # performs exactly one governed model operation per summary request.
        from middleware.approved_instructions import ApprovedSummaryInstructions
        self._agent = create_agent(
            model,
            tools=[],
            system_prompt=system_prompt,
            middleware=[
                AgentRoleMiddleware(role, operation_type=operation_type),
                *[item for item in (MODEL_GOVERNANCE_MIDDLEWARE if governance is None else governance)
                  if not isinstance(item, AgentRoleMiddleware)],
                ApprovedSummaryInstructions(system_prompt, receipt_context=receipt_context, receipt_sink=receipt_sink),
            ],
            name=f"lcsp-internal-{operation_type.lower()}",
        )

    @staticmethod
    def _message(result) -> AIMessage:
        """Business purpose: Extract the model response that Deep Agents' governed internal operation expects.

        Business rules:
        - Select the last AIMessage from a dictionary result's messages collection.
        - Do not treat non-AI messages or non-dictionary results as a successful model answer.

        Execution flow:
        1. Read the messages list when the result is a dictionary.
        2. Search it in reverse for the final AIMessage and return that message.

        Failure cases:
        - Raise RuntimeError when no AIMessage is present so summarization cannot continue with an empty or unrelated result.

        Side effects:
        - Pure result projection; it does not call a model or change the result.
        """
        messages = result.get("messages", []) if isinstance(result, dict) else []
        message = next(
            (item for item in reversed(messages) if isinstance(item, AIMessage)), None
        )
        if message is None:
            raise RuntimeError("governed internal model call returned no AI message")
        return message

    def invoke(self, prompt, config=None, **_kwargs):
        """Business purpose: Route a synchronous framework-owned internal prompt through the LCSP-governed agent stack.

        Business rules:
        - Internal prompts must be text; inference runs through the compiled agent configured with the supplied role and governance middleware.
        - Return the final AIMessage rather than exposing the agent result envelope.

        Execution flow:
        1. Reject non-string prompts.
        2. Wrap the text in a HumanMessage and invoke the governed agent with the caller's config.
        3. Extract and return the final AIMessage.

        Failure cases:
        - Raise TypeError for non-text prompts and propagate agent or missing-response failures.

        Side effects:
        - Performs a governed model inference, including the configured runtime's provider routing, metering, and audit effects.
        """
        if not isinstance(prompt, str):
            raise TypeError("governed internal model prompt must be text")
        result = self._agent.invoke(
            {"messages": [HumanMessage(content=prompt)]}, config=config
        )
        return self._message(result)

    async def ainvoke(self, prompt, config=None, **_kwargs):
        """Business purpose: Route an asynchronous framework-owned internal prompt through the LCSP-governed agent stack.

        Business rules:
        - Internal prompts must be text; inference runs through the compiled agent configured with the supplied role and governance middleware.
        - Return the final AIMessage rather than exposing the agent result envelope.

        Execution flow:
        1. Reject non-string prompts.
        2. Wrap the text in a HumanMessage and await the governed agent with the caller's config.
        3. Extract and return the final AIMessage.

        Failure cases:
        - Raise TypeError for non-text prompts and propagate agent or missing-response failures.

        Side effects:
        - Performs governed asynchronous inference, including configured provider routing, metering, and audit effects.
        """
        if not isinstance(prompt, str):
            raise TypeError("governed internal model prompt must be text")
        result = await self._agent.ainvoke(
            {"messages": [HumanMessage(content=prompt)]}, config=config
        )
        return self._message(result)


class _GovernedTransformModelRunnable:
    """Runnable for framework-owned transform and localization work through LCSP model governance."""

    def __init__(
        self,
        model: Any,
        *,
        role: str = "response-transform",
        operation_type: str = "RESPONSE_TRANSFORM",
        governance: Sequence[AgentMiddleware] | None = None,
    ) -> None:
        """Business purpose: Wrap a transform or localization model in the LCSP governed agent stack.

        Business rules:
        - The model must execute through create_agent with AgentRoleMiddleware and MODEL_GOVERNANCE_MIDDLEWARE.
        - Ensures all transform calls acquire server admission and undergo atomic CAS consume before provider dispatch.

        Execution flow:
        1. Store model, role, and operation_type.
        2. Construct governed agent without tools using create_agent.

        Failure cases:
        - Propagation of agent compilation or configuration errors.

        Side effects:
        - Compiles a tool-free LangGraph agent graph wired with LCSP governance middleware.
        """
        # Why: Eliminates unmediated raw provider invocations in response transform and localization.
        # Mechanism: Wraps model in a tool-free create_agent graph backed by MODEL_GOVERNANCE_MIDDLEWARE.
        # Invariants: Every transform call acquires server admission and commits capability token to IN_FLIGHT.
        self.model = model
        self.role = role
        self.operation_type = operation_type
        self._is_governed_runnable = True
        self._agent = create_agent(
            model,
            tools=[],
            middleware=[
                AgentRoleMiddleware(role, operation_type=operation_type),
                *[item for item in (MODEL_GOVERNANCE_MIDDLEWARE if governance is None else governance)
                  if not isinstance(item, AgentRoleMiddleware)],
            ],
            name=f"lcsp-transform-{role}",
        )

    @property
    def model_name(self) -> str:
        """Business purpose: Expose the resolved model identity string for telemetry and routing audits.

        Business rules:
        - Return the configured underlying model identifier; fallback to lightweight-transform if unset.

        Execution flow:
        1. Inspect model_name on the underlying model.
        2. Fallback to model attribute or generic identifier.

        Failure cases:
        - Pure attribute extraction; cannot fail.

        Side effects:
        - Read-only property access.
        """
        return getattr(self.model, "model_name", None) or getattr(self.model, "model", "lightweight-transform")

    @property
    def provider(self) -> str:
        """Business purpose: Expose the canonical provider name for route classification and circuit tracking.

        Business rules:
        - Return provider attribute matching runtime model routes.

        Execution flow:
        1. Inspect provider attribute on model; fallback to anthropic.

        Failure cases:
        - Pure attribute extraction; cannot fail.

        Side effects:
        - Read-only property access.
        """
        return getattr(self.model, "provider", "anthropic")

    def bind(self, **kwargs: Any) -> Any:
        """Business purpose: Create a new governed runnable with bound model parameters like max_output_tokens.

        Business rules:
        - Delegate parameter binding to inner chat model and wrap resulting model in governed runnable.

        Execution flow:
        1. Bind kwargs to underlying model if bind method exists.
        2. Return new _GovernedTransformModelRunnable with bound model.

        Failure cases:
        - Propagate binding parameter errors.

        Side effects:
        - Instantiates a newly configured governed transform runnable.
        """
        bound_inner = self.model.bind(**kwargs) if hasattr(self.model, "bind") else self.model
        return _GovernedTransformModelRunnable(
            bound_inner,
            role=self.role,
            operation_type=self.operation_type,
        )

    @staticmethod
    def _extract_ai_message(result: Any) -> AIMessage:
        """Business purpose: Extract the final AIMessage from a governed transform agent turn.

        Business rules:
        - Locate the last AIMessage emitted in the agent messages sequence.
        - Fail closed if no AI message was generated to prevent returning empty translation.

        Execution flow:
        1. Inspect messages list from agent execution dictionary.
        2. Scan backwards for first AIMessage.
        3. Return message or raise RuntimeError.

        Failure cases:
        - Raises RuntimeError when output contains no AIMessage.

        Side effects:
        - Pure extraction; no persistent side effects.
        """
        messages = result.get("messages", []) if isinstance(result, dict) else []
        for message in reversed(messages):
            if isinstance(message, AIMessage):
                return message
        raise RuntimeError("Governed transform model call returned no AI message")

    def invoke(self, messages: Any, config: Any = None, **kwargs: Any) -> AIMessage:
        """Business purpose: Execute synchronous transform inference through the governed agent stack.

        Business rules:
        - Accepts a sequence of messages or prompt text.
        - Enforces server admission and CAS consume before provider execution.

        Execution flow:
        1. Normalize input into a messages list.
        2. Invoke the compiled agent graph with config.
        3. Extract and return the final AIMessage.

        Failure cases:
        - Raises RuntimeError if no AIMessage is returned; propagates admission/governance errors.

        Side effects:
        - Performs server-admitted model call, records usage and telemetry.
        """
        if isinstance(messages, str):
            payload = [HumanMessage(content=messages)]
        elif isinstance(messages, (list, tuple)):
            payload = list(messages)
        else:
            payload = [HumanMessage(content=str(messages))]
        result = self._agent.invoke({"messages": payload}, config=config)
        return self._extract_ai_message(result)

    async def ainvoke(self, messages: Any, config: Any = None, **kwargs: Any) -> AIMessage:
        """Business purpose: Execute asynchronous transform inference through the governed agent stack.

        Business rules:
        - Accepts a sequence of messages or prompt text.
        - Enforces server admission and CAS consume before async provider execution.

        Execution flow:
        1. Normalize input into a messages list.
        2. Await the compiled agent graph with config.
        3. Extract and return the final AIMessage.

        Failure cases:
        - Raises RuntimeError if no AIMessage is returned; propagates admission/governance errors.

        Side effects:
        - Performs server-admitted async model call, records usage and telemetry.
        """
        if isinstance(messages, str):
            payload = [HumanMessage(content=messages)]
        elif isinstance(messages, (list, tuple)):
            payload = list(messages)
        else:
            payload = [HumanMessage(content=str(messages))]
        result = await self._agent.ainvoke({"messages": payload}, config=config)
        return self._extract_ai_message(result)


def governed_summarization_middleware(model, *, backend, role: str,
                                     governance: Sequence[AgentMiddleware] | None = None,
                                     system_prompt: str | None = None, receipt_context=None, receipt_sink=None,
                                     required_pins_provider=None, enable_p19_preservation: bool | None = None):
    """Business purpose: Route Deep Agents' framework-owned summarization inference through LCSP model governance.

    Business rules:
    - Preserve Deep Agents' summarization middleware behavior while replacing its direct summary model with the governed internal runnable.
    - Use a conservative Anthropic context estimate for Assessment Root so the existing compactor can offload oversized recent tool results before dispatch.
    - Use the supplied inference policy, including an explicitly empty offline policy; otherwise use the platform default.
    - Supply the caller's system instructions to the summary model; historical claims alone do not define its fact-authority or uncertainty policy.
    - Summaries remain model-authored working context; no accepted fact or decision is revised by this helper.
    - Scope P19 critical-context ledger preservation to Assessment Root and Repository Researcher unless explicitly requested; keep non-assessment roles (such as rule-set-preparation) completely unaffected.
    - Record the internal operation as SUMMARIZATION rather than inheriting the outer operation label.
    - Fail closed if the installed Deep Agents helper no longer exposes required governance or summary integration points.

    Execution flow:
    1. Resolve the role policy and construct native summarization with the chosen counter and backend.
    2. Verify that its internal helper exposes `_summary_model` and replace it with the governed runnable.
    3. When P19 preservation applies to the role, wrap summary creation and path binding with `preserve_critical_context_in_summary`.

    Failure cases:
    - Raise RuntimeError when required Deep Agents integration points are absent so summaries cannot silently bypass governance or preservation.

    Side effects:
    - Mutates the newly constructed middleware's summary-model configuration; future summarization invokes the governed model stack.
    """
    from middleware.working_context_policy import (
        ROLE_ASSESSMENT_ROOT,
        create_governed_summarization_instance,
        normalize_working_context_role,
    )

    from runtime_instruction_bundle import runtime_instruction
    normalized_role = normalize_working_context_role(role)
    # The Anthropic gateway rejected a 2.46 MB Root request that the default
    # four-chars-per-token counter left below the offload threshold.
    token_counter = count_tokens_approximately
    if normalized_role == ROLE_ASSESSMENT_ROOT and model_protocol(model) == "anthropic":
        token_counter = partial(count_tokens_approximately, chars_per_token=2.0)
    # Configure trigger, keep and argument truncation through the native public
    # constructor. Do not mutate helper-private policy fields after construction.
    configured = create_governed_summarization_instance(
        model, backend, role, runtime_instruction("framework.injected-policy", "summary_prompt"),
        token_counter=token_counter,
    )
    helper = getattr(configured, "_lc_helper", None)
    if helper is None or not hasattr(helper, "_summary_model"):
        raise RuntimeError(
            "Deep Agents summarization internals changed; governance cannot be guaranteed"
        )
    # LangChain normally installs model.with_retry() here. Replace that direct
    # provider runnable with the complete LCSP stack; ModelRetryMiddleware now owns
    # bounded retry together with credential/provider fallback and usage metering.
    helper._summary_model = _GovernedInternalModelRunnable(
        model, role=role, operation_type="SUMMARIZATION", governance=governance,
        system_prompt=system_prompt,
        receipt_context=receipt_context, receipt_sink=receipt_sink,
    )
    from middleware.working_context_policy import (
        ROLE_REPOSITORY_RESEARCHER,
        _encode_ledger_json,
        _extract_preserved_block_body,
        preserve_critical_context_in_summary,
        recover_authoritative_offloads,
        arecover_authoritative_offloads,
        validate_offload_history_scope,
        validate_pre_summarization_scope,
    )

    should_preserve_p19 = (
        enable_p19_preservation
        if enable_p19_preservation is not None
        else normalized_role in {ROLE_ASSESSMENT_ROOT, ROLE_REPOSITORY_RESEARCHER}
    )

    configured.p19_preservation_enabled = should_preserve_p19
    if not should_preserve_p19:
        return configured

    orig_create_summary = getattr(configured, "_create_summary", None)
    orig_acreate_summary = getattr(configured, "_acreate_summary", None)
    orig_build_new_messages = getattr(configured, "_build_new_messages_with_path", None)
    if not (callable(orig_create_summary) and callable(orig_acreate_summary) and callable(orig_build_new_messages)):
        raise RuntimeError(
            "Deep Agents summarization summary hooks missing; P19 critical-context preservation cannot be guaranteed"
        )

    def _resolve_pins():
        """Business purpose: Resolve current assessment scope pins for compaction preservation.

        Business rules:
        - Prefers explicit required_pins_provider, falling back to receipt_context()['pins'] when available.

        Execution flow:
        1. Call required_pins_provider when callable.
        2. Otherwise inspect receipt_context() for a pins mapping.

        Failure cases:
        - Absent providers return None without blocking compaction.

        Side effects:
        - Pure in-memory read of execution-local pin state.
        """
        if callable(required_pins_provider):
            return required_pins_provider()
        if callable(receipt_context):
            ctx = receipt_context() or {}
            return ctx.get("pins") if isinstance(ctx, dict) else None
        return None

    def _governed_create_summary(messages_to_summarize):
        """Business purpose: Generate a governed synchronous summary that retains critical pinned context across all positions.

        Business rules:
        - Validates authoritative scope boundaries prior to invoking the summary model so foreign records fail with zero LLM calls.
        - Runs the framework summary model through ApprovedSummaryInstructions only on scope-clean messages.
        - Appends only missing pinned identifiers, legal exceptions, verified evidence, HITL confirmations,
          unresolved predicates, and contradictions without promoting summary text into evidence.

        Execution flow:
        1. Resolve active scope pins, verify native-evicted authority and run `validate_pre_summarization_scope` before model inference.
        2. Invoke the underlying summary helper synchronously.
        3. Post-process the summary against the complete pre-trim message history.

        Failure cases:
        - Pre-summarization foreign authoritative contamination raises AssertionError with zero summary model calls.
        - Summary model failures or PINNED_SCOPE tampering raise before returning.

        Side effects:
        - Invokes the governed internal summarization model once when pre-summarization scope is valid.
        """
        pins = _resolve_pins()
        authoritative_history = recover_authoritative_offloads(messages_to_summarize, backend)
        validate_pre_summarization_scope(authoritative_history, required_pins=pins)
        raw_summary = orig_create_summary(messages_to_summarize)
        return preserve_critical_context_in_summary(
            raw_summary,
            authoritative_history,
            required_pins=pins,
            role=normalized_role,
        )

    async def _governed_acreate_summary(messages_to_summarize):
        """Business purpose: Generate a governed asynchronous summary that retains critical pinned context across all positions.

        Business rules:
        - Validates authoritative scope boundaries before invoking the async summary model so foreign records fail with zero LLM calls.
        - Mirrors synchronous critical-context preservation and isolation enforcement for async runs.

        Execution flow:
        1. Resolve active scope pins, verify native-evicted authority asynchronously and run `validate_pre_summarization_scope` before inference.
        2. Await the underlying summary helper.
        3. Post-process the summary against the complete pre-trim message history.

        Failure cases:
        - Pre-summarization foreign authoritative contamination raises AssertionError with zero async model calls.
        - Async summary failures or PINNED_SCOPE tampering raise before returning.

        Side effects:
        - Invokes the governed internal summarization model once asynchronously when scope is valid.
        """
        pins = _resolve_pins()
        authoritative_history = await arecover_authoritative_offloads(messages_to_summarize, backend)
        validate_pre_summarization_scope(authoritative_history, required_pins=pins)
        raw_summary = await orig_acreate_summary(messages_to_summarize)
        return preserve_critical_context_in_summary(
            raw_summary,
            authoritative_history,
            required_pins=pins,
            role=normalized_role,
        )

    def _governed_build_new_messages_with_path(summary_text: str, file_path: str | None):
        """Business purpose: Embed verified offload path pointers into the compaction summary without cross-scope leakage.

        Business rules:
        - Validates offload history path/contents against active scope pins before referencing the file.
        - Records `OFFLOAD_HISTORY_PATH` inside `<preserved_pinned_context>` when absent from `summary_text`.

        Execution flow:
        1. Resolve active scope pins and validate `file_path` on the configured backend.
        2. Ensure `OFFLOAD_HISTORY_PATH` is explicitly listed inside `<preserved_pinned_context>` when `file_path` is set.
        3. Delegate message construction to Deep Agents' standard `_build_new_messages_with_path`.

        Failure cases:
        - Cross-assessment or cross-tenant offload contamination raises AssertionError before state update.

        Side effects:
        - May inspect offloaded history file on the backend before building the summary message.
        """
        pins = _resolve_pins()
        validate_offload_history_scope(backend, file_path, required_pins=pins)
        augmented = summary_text
        block_body = _extract_preserved_block_body(summary_text or "")
        already_in_ledger = bool(
            file_path
            and block_body
            and "OFFLOAD_HISTORY_PATH:" in block_body
            and file_path in block_body
        )
        if file_path and not already_in_ledger:
            encoded_path = _encode_ledger_json([file_path])
            if "</preserved_pinned_context>" in augmented:
                augmented = augmented.replace(
                    "</preserved_pinned_context>",
                    f"- OFFLOAD_HISTORY_PATH: {encoded_path}\n</preserved_pinned_context>",
                    1,
                )
            else:
                augmented = (
                    f"{augmented}\n\n<preserved_pinned_context>\n"
                    f"- OFFLOAD_HISTORY_PATH: {encoded_path}\n</preserved_pinned_context>"
                )
        return orig_build_new_messages(augmented, file_path)

    # The native event is the checkpoint boundary. Keep backup bytes out of
    # summary messages, provider history and researcher/preparation graphs.
    if normalized_role == ROLE_ASSESSMENT_ROOT and required_pins_provider is not None:
        from assessment_root.history import persist_history
        native_wrap, native_awrap = configured.wrap_model_call, configured.awrap_model_call

        def checkpoint_history(response):
            """Business purpose: Bind native Root compaction to the current audit.
            Business rules:
            - Only fresh summary events with an assessment pin may carry recovery data.
            Execution flow:
            1. Inspect the native update and capture history when present.
            Failure cases:
            - Propagate rejected history without publishing an unverified checkpoint.
            Side effects:
            - Adds a private backup only to the native state update.
            """
            update = getattr(getattr(response, "command", None), "update", None)
            event = update.get("_summarization_event") if isinstance(update, dict) else None
            if isinstance(event, dict) and (pins := _resolve_pins()) and pins.get("assessmentId"):
                persist_history(event, backend, pins)
            return response

        def wrap_history(request, handler):
            """Business purpose: Checkpoint synchronous Root summaries.
            Business rules:
            - Preserve the native model response and validation policy.
            Execution flow:
            1. Run native compaction then retain recovery data.
            Failure cases:
            - Native and history failures propagate.
            Side effects:
            - Updates new summary events only.
            """
            return checkpoint_history(native_wrap(request, handler))

        async def awrap_history(request, handler):
            """Business purpose: Checkpoint asynchronous Root summaries.
            Business rules:
            - Apply the same history scope checks as synchronous compaction.
            Execution flow:
            1. Await the native response and bind a fresh summary to its history.
            Failure cases:
            - Native and history failures propagate.
            Side effects:
            - Adds recovery data to new summary events.
            """
            return checkpoint_history(await native_awrap(request, handler))

        configured.wrap_model_call = wrap_history
        configured.awrap_model_call = awrap_history

    configured._create_summary = _governed_create_summary
    configured._acreate_summary = _governed_acreate_summary
    configured._build_new_messages_with_path = _governed_build_new_messages_with_path
    return configured



def governed_general_purpose_subagent(model, *, role: str) -> dict:
    """Replace Deep Agents' auto-added `general-purpose` subagent with a governed one.

    The default spec inherits only parent middleware that overrides its own slots,
    so its model calls would bypass credential rotation, provider fallback, retry
    and billing metering. An explicit spec with the same name overrides it.
    """
    return {
        **GENERAL_PURPOSE_SUBAGENT,
        "model": model,
        "middleware": [AgentRoleMiddleware(role), *MODEL_GOVERNANCE_MIDDLEWARE],
    }
