from unittest.mock import AsyncMock, MagicMock

import pytest
from langchain.agents.middleware import ModelResponse, ModelRetryMiddleware, PIIMiddleware

from middleware.model_governance import MODEL_GOVERNANCE_MIDDLEWARE, MODEL_RETRIES
from middleware.usage_metering import UsageMeteringMiddleware
from middleware.provider_fallback import ProviderFallbackMiddleware
from middleware.token_fallback import TokenFallbackMiddleware


def test_model_governance_redacts_standard_and_lcsp_credentials() -> None:
    pii_middleware = {
        middleware.pii_type: middleware
        for middleware in MODEL_GOVERNANCE_MIDDLEWARE
        if isinstance(middleware, PIIMiddleware)
    }

    assert set(pii_middleware) == {
        "email",
        "credit_card",
        # The common governance stack also covers supported phone formats.
        "phone_number",
        "personal_data",
        "numeric_personal_data",
        "github_token",
        "bearer_token",
        "aws_access_key",
        "anthropic_key",
        "credential_assignment",
    }
    assert all(
        middleware.apply_to_output and middleware.apply_to_tool_results
        for middleware in pii_middleware.values()
    )


def test_provider_fallback_wraps_same_provider_key_rotation() -> None:
    provider_index = next(
        index
        for index, item in enumerate(MODEL_GOVERNANCE_MIDDLEWARE)
        if isinstance(item, ProviderFallbackMiddleware)
    )
    token_index = next(
        index
        for index, item in enumerate(MODEL_GOVERNANCE_MIDDLEWARE)
        if isinstance(item, TokenFallbackMiddleware)
    )
    assert provider_index < token_index


def test_usage_metering_is_the_innermost_governed_model_boundary() -> None:
    metering_index = next(
        index
        for index, item in enumerate(MODEL_GOVERNANCE_MIDDLEWARE)
        if isinstance(item, UsageMeteringMiddleware)
    )
    assert metering_index == len(MODEL_GOVERNANCE_MIDDLEWARE) - 1


@pytest.mark.parametrize("asynchronous", [False, True])
@pytest.mark.asyncio
async def test_one_native_schema_repair_requires_explicit_request_policy_and_never_becomes_unbounded(asynchronous):
    from langchain.agents.structured_output import ToolStrategy
    from langchain_core.messages import ToolMessage
    from pydantic import BaseModel
    from middleware.model_governance import OneNativeSchemaRepair, StopSchemaRepairMiddleware
    from middleware.failure_policy import StructuredOutputRejected
    class Answer(BaseModel):
        count: int
    policy = OneNativeSchemaRepair()
    request = MagicMock(response_format=ToolStrategy(Answer, handle_errors=policy), messages=[])
    response = ModelResponse(result=[ToolMessage(content=policy(ValueError("Contract rejected")), tool_call_id="native", name="Answer")])
    handler = AsyncMock(return_value=response) if asynchronous else MagicMock(return_value=response)
    guard = StopSchemaRepairMiddleware()
    async def invoke():
        return await guard.awrap_model_call(request, handler) if asynchronous else guard.wrap_model_call(request, handler)
    assert await invoke() is response
    request.messages = response.result
    with pytest.raises(StructuredOutputRejected):
        await invoke()
    request.response_format = ToolStrategy(Answer, handle_errors=OneNativeSchemaRepair())
    with pytest.raises(StructuredOutputRejected):
        await invoke()
    request.messages = []
    assert await invoke() is response
    request.response_format = ToolStrategy(Answer)
    with pytest.raises(StructuredOutputRejected):
        await invoke()
    feedback = policy(ValueError("field maxLength, input_value={'private': 'do-not-copy'}, input_type=dict"))
    assert "do-not-copy" not in feedback and "maxLength" in feedback


def test_lcsp_effective_middleware_has_no_model_call_limit() -> None:
    middleware = MODEL_GOVERNANCE_MIDDLEWARE
    assert "ModelCallLimitMiddleware" not in {
        type(item).__name__ for item in middleware
    }


@pytest.mark.parametrize("asynchronous", [False, True])
@pytest.mark.asyncio
async def test_exhausted_model_retries_preserve_original_error(monkeypatch, asynchronous) -> None:
    retry = next(
        item for item in MODEL_GOVERNANCE_MIDDLEWARE
        if isinstance(item, ModelRetryMiddleware)
    )
    monkeypatch.setattr(retry, "initial_delay", 0)
    error = RuntimeError("provider rejected structured output")
    handler = AsyncMock(side_effect=error) if asynchronous else MagicMock(side_effect=error)

    with pytest.raises(RuntimeError) as caught:
        if asynchronous:
            await retry.awrap_model_call(MagicMock(), handler)
        else:
            retry.wrap_model_call(MagicMock(), handler)

    assert caught.value is error
    assert handler.call_count == MODEL_RETRIES + 1


def test_model_retry_preserves_structured_response_after_transient_failure(monkeypatch) -> None:
    retry = next(
        item for item in MODEL_GOVERNANCE_MIDDLEWARE
        if isinstance(item, ModelRetryMiddleware)
    )
    monkeypatch.setattr(retry, "initial_delay", 0)
    response = ModelResponse(result=[], structured_response={"outcome": "FAILED"})
    handler = MagicMock(side_effect=[RuntimeError("temporary provider failure"), response])

    assert retry.wrap_model_call(MagicMock(), handler) is response
    assert handler.call_count == 2


@pytest.mark.parametrize("asynchronous", [False, True])
@pytest.mark.asyncio
async def test_schema_error_never_retries(asynchronous):
    from middleware.failure_policy import TerminalSchemaError
    retry = next(item for item in MODEL_GOVERNANCE_MIDDLEWARE if isinstance(item, ModelRetryMiddleware))
    error = TerminalSchemaError("invalid schema")
    handler = AsyncMock(side_effect=error) if asynchronous else MagicMock(side_effect=error)
    with pytest.raises(TerminalSchemaError):
        if asynchronous:
            await retry.awrap_model_call(MagicMock(), handler)
        else:
            retry.wrap_model_call(MagicMock(), handler)
    assert handler.call_count == 1


def test_retry_decision_logs_provider_request_id_without_error_text(monkeypatch):
    import httpx
    from anthropic import APIStatusError
    import middleware.model_governance as governance

    emitted = []
    monkeypatch.setattr(governance, "logger", MagicMock(warning=lambda event, **fields: emitted.append((event, fields))))
    error = APIStatusError(
        "sensitive provider body text",
        response=httpx.Response(
            200,
            headers={"x-oneapi-request-id": "provider-request-123"},
            request=httpx.Request("POST", "https://provider.invalid/v1/messages"),
        ),
        body={"error": {"type": "overloaded_error"}},
    )
    error._lcsp_paid_retry_safe = False

    assert governance._log_model_retry_decision(error) is False
    event, fields = emitted[0]
    assert event == "MODEL_RETRY_DECISION"
    assert fields["status_code"] == 200
    assert fields["error_code"] == "overloaded_error"
    assert fields["provider_request_id"] == "provider-request-123"
    assert fields["retry"] is False
    assert "sensitive provider body text" not in str(fields)


def test_schema_repair_message_stops_before_next_model_call():
    from langchain.agents.structured_output import AutoStrategy
    from langchain_core.messages import ToolMessage
    from pydantic import BaseModel
    from middleware.model_governance import StopSchemaRepairMiddleware
    from middleware.failure_policy import TerminalSchemaError

    class Answer(BaseModel):
        count: int

    request = MagicMock(response_format=AutoStrategy(Answer))
    handler = MagicMock(return_value=ModelResponse(result=[ToolMessage(
        content="Please fix the validation error", tool_call_id="one", name="Answer"
    )]))
    with pytest.raises(TerminalSchemaError) as caught:
        StopSchemaRepairMiddleware().wrap_model_call(request, handler)
    assert handler.call_count == 1
    # A provider model's own rejected output is provider-specific: fallback may move on.
    from middleware.failure_policy import StructuredOutputRejected

    assert isinstance(caught.value, StructuredOutputRejected)


def test_schema_rejection_reports_failing_fields_without_the_model_output():
    from langchain.agents.structured_output import AutoStrategy
    from langchain_core.messages import ToolMessage
    from pydantic import BaseModel
    from middleware.failure_policy import StructuredOutputRejected
    from middleware.model_governance import StopSchemaRepairMiddleware

    class Answer(BaseModel):
        count: int

    content = (
        "Error: Failed to parse structured output for tool 'Answer': 1 validation error for Answer\n"
        "findings.0.locator\n  Field required [type=missing, input_value={'secret': 'PRIVATE_TEXT'}, "
        "input_type=dict]\n Please fix your mistakes."
    )
    handler = MagicMock(return_value=ModelResponse(result=[ToolMessage(content=content, tool_call_id="one", name="Answer")]))
    with pytest.raises(StructuredOutputRejected) as caught:
        StopSchemaRepairMiddleware().wrap_model_call(MagicMock(response_format=AutoStrategy(Answer)), handler)
    assert "findings.0.locator" in str(caught.value) and "type=missing" in str(caught.value)
    assert "PRIVATE_TEXT" not in str(caught.value)


def test_provider_strategy_bypasses_schema_repair_tool_check():
    from langchain.agents.structured_output import ProviderStrategy
    from langchain_core.messages import ToolMessage
    from pydantic import BaseModel
    from middleware.model_governance import StopSchemaRepairMiddleware

    class Answer(BaseModel):
        count: int

    response = ModelResponse(result=[ToolMessage(
        content="native provider strategy should not synthesize repair tools",
        tool_call_id="one",
        name="Answer",
    )])
    request = MagicMock(response_format=ProviderStrategy(Answer))
    handler = MagicMock(return_value=response)

    assert StopSchemaRepairMiddleware().wrap_model_call(request, handler) is response
    assert handler.call_count == 1


@pytest.mark.parametrize("invalid_tool", [False, True])
def test_agent_stops_after_one_malformed_model_response(invalid_tool):
    from langchain.agents import create_agent
    from langchain.agents.structured_output import ToolStrategy
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage
    from langchain_core.outputs import ChatGeneration, ChatResult
    from langchain_core.tools import tool
    from pydantic import BaseModel
    from middleware.failure_policy import TerminalSchemaError
    from middleware.model_governance import StopSchemaRepairMiddleware

    class Answer(BaseModel):
        count: int

    class MalformedModel(BaseChatModel):
        calls: int = 0
        profile: dict[str, int] = {"max_output_tokens": 65536}

        @property
        def _llm_type(self):
            return "schema-test"

        def bind_tools(self, tools, **kwargs):
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            self.calls += 1
            message = AIMessage(content="", tool_calls=[{
                "name": "count_items" if invalid_tool else "Answer",
                "args": {"count": "not-an-integer"}, "id": "one", "type": "tool_call",
            }])
            return ChatResult(generations=[ChatGeneration(message=message)])

    # Observe execution independently of error handling, even if a tool exception is caught.
    counts = []

    @tool
    def count_items(count: int) -> int:
        """Record a validated integer item count and return the same count."""
        counts.append(count)
        return count

    model = MalformedModel()
    available_tools = [count_items] if invalid_tool else []
    agent = create_agent(
        model=model, tools=[*available_tools],
        response_format=ToolStrategy(Answer),
        middleware=[ModelRetryMiddleware(max_retries=2, retry_on=lambda e: False), StopSchemaRepairMiddleware()],
    )
    from middleware.failure_policy import MalformedToolCallSample

    # Invalid tool arguments are rejected at the model boundary (retryable sample);
    # invalid structured output stays a terminal schema error.
    expected = MalformedToolCallSample if invalid_tool else TerminalSchemaError
    with pytest.raises(expected):
        agent.invoke({"messages": [{"role": "user", "content": "count"}]})
    assert counts == []
    assert model.calls == 1


@pytest.mark.parametrize("strategy_type", ["tool", "auto"])
@pytest.mark.parametrize(
    "content",
    [
        "I would ask the customer about the deployment.",
        '{"count": "not-an-integer"}',
        'Here you go: {"count": 3}',
        # Only visible text can satisfy the JSON schema, even when another
        # provider block contains a syntactically valid answer.
        [{"type": "thinking", "text": '{"count": 3}'}, {"type": "text", "text": "  "}],
    ],
)
def test_text_only_answer_without_exact_schema_json_is_a_provider_rejection(strategy_type, content):
    from langchain.agents.structured_output import AutoStrategy, ToolStrategy
    from langchain_core.messages import AIMessage
    from pydantic import BaseModel
    from middleware.failure_policy import StructuredOutputRejected, is_structured_output_rejection
    from middleware.model_governance import StopSchemaRepairMiddleware

    class Answer(BaseModel):
        count: int

    strategy = ToolStrategy(Answer) if strategy_type == "tool" else AutoStrategy(Answer)
    request = MagicMock(response_format=strategy)
    handler = MagicMock(return_value=ModelResponse(result=[AIMessage(content=content)]))

    with pytest.raises(StructuredOutputRejected) as caught:
        StopSchemaRepairMiddleware().wrap_model_call(request, handler)
    # Provider fallback treats this as provider-specific and moves to the next route.
    assert is_structured_output_rejection(caught.value)


@pytest.mark.parametrize("content", [
    '{"count": 3}', '```json\n{"count": 3}\n```',
    [{"type": "reasoning", "text": "fixture"}, {"type": "text", "text": '{"count": 3}'}],
])
def test_text_only_answer_that_is_exact_schema_json_becomes_the_structured_response(content):
    from langchain.agents.structured_output import ToolStrategy
    from langchain_core.messages import AIMessage
    from pydantic import BaseModel
    from middleware.model_governance import StopSchemaRepairMiddleware

    class Answer(BaseModel):
        count: int

    message = AIMessage(content=content)
    request = MagicMock(response_format=ToolStrategy(Answer), model=MagicMock(profile={"max_output_tokens": 65536}))
    handler = MagicMock(return_value=ModelResponse(result=[message]))

    response = StopSchemaRepairMiddleware().wrap_model_call(request, handler)

    assert response.structured_response == Answer(count=3)
    assert response.result == [message]


def test_tool_calling_answer_is_left_to_the_agent_loop():
    from langchain.agents.structured_output import ToolStrategy
    from langchain_core.messages import AIMessage
    from pydantic import BaseModel
    from middleware.model_governance import StopSchemaRepairMiddleware

    class Answer(BaseModel):
        count: int

    response = ModelResponse(result=[AIMessage(content="", tool_calls=[
        {"name": "read_evidence", "args": {}, "id": "call-1", "type": "tool_call"},
    ])])
    request = MagicMock(response_format=ToolStrategy(Answer), model=MagicMock(profile={"max_output_tokens": 65536}))

    assert StopSchemaRepairMiddleware().wrap_model_call(request, MagicMock(return_value=response)) is response


def test_tool_call_cut_off_by_the_output_cap_is_resampled_not_terminal():
    from langchain.agents import create_agent
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage
    from langchain_core.outputs import ChatGeneration, ChatResult
    from langchain_core.tools import tool
    from middleware.failure_policy import retry_model_error
    from middleware.model_governance import StopSchemaRepairMiddleware

    executed: list[str] = []

    class TruncatingModel(BaseChatModel):
        calls: int = 0
        profile: dict[str, int] = {"max_output_tokens": 65536}

        @property
        def _llm_type(self):
            return "truncation-test"

        def bind_tools(self, tools, **kwargs):
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            self.calls += 1
            if self.calls == 1:
                # Arguments cut mid-JSON when the provider hit its output cap.
                message = AIMessage(
                    content="",
                    invalid_tool_calls=[{
                        "name": "record_command", "args": '{"command": "sed -n', "id": "one",
                        "error": None, "type": "invalid_tool_call",
                    }],
                    response_metadata={"finish_reason": "length"},
                )
            elif self.calls == 2:
                message = AIMessage(content="", tool_calls=[{
                    "name": "record_command", "args": {"command": "ls"}, "id": "two", "type": "tool_call",
                }])
            else:
                message = AIMessage(content="done")
            return ChatResult(generations=[ChatGeneration(message=message)])

    @tool
    def record_command(command: str) -> str:
        """Record a complete command for inspection and return ok without running it."""
        executed.append(command)
        return "ok"

    model = TruncatingModel()
    agent = create_agent(
        model=model, tools=[record_command],
        middleware=[
            ModelRetryMiddleware(max_retries=2, retry_on=retry_model_error, initial_delay=0),
            StopSchemaRepairMiddleware(),
        ],
    )
    agent.invoke({"messages": [{"role": "user", "content": "scan"}]})

    assert model.calls == 3
    # The cut-off call never reached the tool; only the re-sampled one ran.
    assert executed == ["ls"]


def test_complete_tool_call_is_not_mistaken_for_truncation():
    from langchain_core.messages import AIMessage
    from middleware.model_governance import StopSchemaRepairMiddleware

    response = ModelResponse(result=[AIMessage(
        content="",
        tool_calls=[{"name": "record_command", "args": {"command": "ls"}, "id": "one", "type": "tool_call"}],
        response_metadata={"finish_reason": "tool_calls"},
    )])
    request = MagicMock(response_format=None, model=MagicMock(profile={"max_output_tokens": 65536}))

    assert StopSchemaRepairMiddleware().wrap_model_call(request, MagicMock(return_value=response)) is response


def test_tool_call_with_schema_invalid_arguments_is_resampled_before_the_tool_runs():
    from langchain.agents import create_agent
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage
    from langchain_core.outputs import ChatGeneration, ChatResult
    from langchain_core.tools import tool
    from middleware.failure_policy import retry_model_error
    from middleware.model_governance import StopSchemaRepairMiddleware

    executed: list[str] = []

    class SloppyModel(BaseChatModel):
        calls: int = 0
        profile: dict[str, int] = {"max_output_tokens": 65536}

        @property
        def _llm_type(self):
            return "invalid-args-test"

        def bind_tools(self, tools, **kwargs):
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            self.calls += 1
            if self.calls == 1:
                # Completed normally, but the arguments miss the required field.
                message = AIMessage(content="", tool_calls=[{
                    "name": "record_command", "args": {"cmd": "ls"}, "id": "one", "type": "tool_call",
                }], response_metadata={"finish_reason": "tool_calls"})
            elif self.calls == 2:
                message = AIMessage(content="", tool_calls=[{
                    "name": "record_command", "args": {"command": "ls"}, "id": "two", "type": "tool_call",
                }])
            else:
                message = AIMessage(content="done")
            return ChatResult(generations=[ChatGeneration(message=message)])

    @tool
    def record_command(command: str) -> str:
        """Record a complete command for inspection and return ok without running it."""
        executed.append(command)
        return "ok"

    model = SloppyModel()
    agent = create_agent(
        model=model, tools=[record_command],
        middleware=[
            ModelRetryMiddleware(max_retries=2, retry_on=retry_model_error, initial_delay=0),
            StopSchemaRepairMiddleware(),
        ],
    )
    agent.invoke({"messages": [{"role": "user", "content": "scan"}]})

    assert model.calls == 3
    assert executed == ["ls"]


def test_malformed_tool_call_reason_names_the_invalid_fields_but_not_their_values():
    from langchain_core.messages import AIMessage
    from langchain_core.tools import StructuredTool
    from middleware.model_governance import _malformed_tool_call_reason
    from pydantic import BaseModel

    class TaskArgs(BaseModel):
        description: str
        subagent_type: str

    task = StructuredTool.from_function(
        func=lambda description, subagent_type: "ok", name="task", description="Delegate a complete brief to the named subagent and return an acknowledgement.",
        args_schema=TaskArgs,
    )
    call = {"name": "task", "args": {"description": ["PRIVATE_LEGAL_TEXT"]}, "id": "one", "type": "tool_call"}
    reason = _malformed_tool_call_reason(
        MagicMock(tools=[task], model=MagicMock(profile={"max_output_tokens": 65536})),
        ModelResponse(result=[AIMessage(content="", tool_calls=[call])]),
    )
    assert reason == (
        "Model emitted invalid arguments for tool task "
        "(description:string_type; subagent_type:missing)"
    )


def test_truncated_tool_call_mislabeled_end_turn_by_the_gateway_is_still_an_output_cap_hit():
    """Production: APX reported stop_reason end_turn for a 4096-token (capped) packet, so it reached the validator cut off."""
    from langchain_core.messages import AIMessage
    from langchain_core.tools import StructuredTool
    from middleware.model_governance import _malformed_tool_call_reason
    from pydantic import BaseModel

    class Packet(BaseModel):
        legalRequirements: list[str] = []

    validate = StructuredTool.from_function(
        func=lambda legalRequirements=(): "ok", name="validate", description="Check a legal requirements packet and return an acknowledgement for valid input.", args_schema=Packet,
    )
    call = {"name": "validate", "args": {"legalRequirements": ["partial"]}, "id": "one", "type": "tool_call"}

    def reason(output_tokens: int, model=None) -> str | None:
        message = AIMessage(content="", tool_calls=[call], response_metadata={"stop_reason": "end_turn"},
                            usage_metadata={"input_tokens": 10, "output_tokens": output_tokens, "total_tokens": 10 + output_tokens})
        return _malformed_tool_call_reason(
            MagicMock(tools=[validate], model=model or MagicMock(profile={"max_output_tokens": 4096})),
            ModelResponse(result=[message]),
        )

    assert reason(4096) == "Model output hit the output-token cap while emitting tool calls"
    assert reason(4095) is None
    # A route missing max_output_tokens fails closed instead of falling back to 4096.
    with pytest.raises(ValueError, match="max_output_tokens"):
        reason(4096, MagicMock(profile=None, options=None))
    # A route that declares a larger ceiling is judged against that ceiling.
    assert reason(4096, MagicMock(profile={"max_output_tokens": 64000})) is None
    assert reason(64000, MagicMock(profile={"max_output_tokens": 64000})) is not None


def test_gateway_empty_tool_arguments_are_resampled_until_a_complete_call_arrives(monkeypatch):
    """Production: APX returned `task` calls with `{}` for about half of the samples of one request."""
    from langchain.agents import create_agent
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage
    from langchain_core.outputs import ChatGeneration, ChatResult
    from langchain_core.tools import tool
    from middleware.model_governance import StopSchemaRepairMiddleware

    retry = next(item for item in MODEL_GOVERNANCE_MIDDLEWARE if isinstance(item, ModelRetryMiddleware))
    monkeypatch.setattr(retry, "initial_delay", 0)
    delegated: list[str] = []

    class FlakyGatewayModel(BaseChatModel):
        calls: int = 0
        profile: dict[str, int] = {"max_output_tokens": 65536}

        @property
        def _llm_type(self):
            return "flaky-gateway"

        def bind_tools(self, tools, **kwargs):
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            self.calls += 1
            if self.calls <= MODEL_RETRIES:  # every retry but the last still gets empty arguments
                message = AIMessage(content="", tool_calls=[
                    {"name": "task", "args": {}, "id": f"empty-{self.calls}", "type": "tool_call"}])
            elif self.calls == MODEL_RETRIES + 1:
                message = AIMessage(content="", tool_calls=[{
                    "name": "task", "args": {"description": "read it", "subagent_type": "reader"},
                    "id": "full", "type": "tool_call"}])
            else:
                message = AIMessage(content="done")
            return ChatResult(generations=[ChatGeneration(message=message)])

    @tool
    def task(description: str, subagent_type: str) -> str:
        """Send a complete brief to the named subagent and acknowledge delegation."""
        delegated.append(subagent_type)
        return "ok"

    model = FlakyGatewayModel()
    agent = create_agent(model=model, tools=[task], middleware=[retry, StopSchemaRepairMiddleware()])
    agent.invoke({"messages": [{"role": "user", "content": "delegate"}]})

    assert delegated == ["reader"]
    assert model.calls == MODEL_RETRIES + 2


@pytest.mark.asyncio
@pytest.mark.parametrize("asynchronous", [False, True])
async def test_pii_fingerprint_update_preserves_history_and_rechecks_edited_messages(asynchronous):
    from langchain_core.messages import HumanMessage

    # A clean message with a graph ID updates the scan cache without replacing history.
    guard = next(item for item in MODEL_GOVERNANCE_MIDDLEWARE
                 if isinstance(item, PIIMiddleware) and item.pii_type == "email")
    state = {"messages": [HumanMessage(id="question", content="Review the repository")]}
    delta = await guard.abefore_model(state, None) if asynchronous else guard.before_model(state, None)
    assert "messages" not in delta
    assert delta["pii_input_fingerprints"][guard.name]["question"]
    state.update(delta)
    assert guard.before_model(state, None) is None

    # Reusing a message ID must not exempt new content from redaction.
    state["messages"] = [HumanMessage(id="question", content="Contact user@example.org")]
    changed = await guard.abefore_model(state, None) if asynchronous else guard.before_model(state, None)
    assert "user@example.org" not in changed["messages"][0].content
    assert changed["pii_input_fingerprints"] != delta["pii_input_fingerprints"]


@pytest.mark.asyncio
@pytest.mark.parametrize("asynchronous", [False, True])
async def test_tool_failure_feedback_is_safe_and_does_not_swallow_terminal_errors(asynchronous):
    from types import SimpleNamespace
    from langchain_core.tools import ToolException
    from middleware.failure_policy import TerminalSchemaError
    from middleware.model_governance import StopSchemaRepairMiddleware
    import json

    # Only an explicit tool failure is recoverable. Never send raw exception details to the model.
    request = SimpleNamespace(tool_call={"name": "lookup", "id": "call-1"})
    guard = StopSchemaRepairMiddleware()
    handler = (AsyncMock if asynchronous else MagicMock)(side_effect=ToolException("private source path"))
    if asynchronous:
        reply = await guard.awrap_tool_call(request, handler)
    else:
        reply = guard.wrap_tool_call(request, handler)
    assert (reply.name, reply.tool_call_id, reply.status) == ("lookup", "call-1", "error")
    assert json.loads(reply.content) == {"ok": False, "code": "TOOL_EXECUTION_FAILED", "retryable": False}
    handler.assert_called_once_with(request)

    # Schema stops must still reach the existing failure policy, without a retry.
    handler.side_effect = TerminalSchemaError("terminal")
    with pytest.raises(TerminalSchemaError):
        if asynchronous:
            await guard.awrap_tool_call(request, handler)
        else:
            guard.wrap_tool_call(request, handler)
