"""Tests for working-context policy resolution, role calibration, and authority preservation."""
from __future__ import annotations

import pytest
from deepagents.backends import StateBackend
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_openai import ChatOpenAI

from middleware.model_governance import governed_summarization_middleware
from middleware.working_context_policy import (
    ROLE_ASSESSMENT_ROOT,
    ROLE_DEFAULT,
    ROLE_REPOSITORY_RESEARCHER,
    ROLE_RULE_SET_PREPARATION,
    TRIGGER_MODE_FRACTION,
    TRIGGER_MODE_TOKENS,
    KEEP_MODE_MESSAGES,
    KEEP_MODE_FRACTION,
    WorkingContextPolicy,
    create_governed_summarization_instance,
    assert_working_context_authority_preservation,
    normalize_working_context_role,
    resolve_working_context_policy,
)


class DummyModelWithProfile:
    def __init__(self, max_input_tokens: int = 128_000, max_output_tokens: int | None = None):
        self.profile = {"max_input_tokens": max_input_tokens}
        self.options = {"max_output_tokens": max_output_tokens} if max_output_tokens else {}


class DummyModelWithoutProfile:
    def __init__(self):
        self.profile = None
        self.options = {}


def test_normalize_working_context_role():
    assert normalize_working_context_role("assessment-root") == ROLE_ASSESSMENT_ROOT
    assert normalize_working_context_role("assessment_root") == ROLE_ASSESSMENT_ROOT
    assert normalize_working_context_role("ROOT") == ROLE_ASSESSMENT_ROOT
    assert normalize_working_context_role("repository-researcher") == ROLE_REPOSITORY_RESEARCHER
    assert normalize_working_context_role("researcher") == ROLE_REPOSITORY_RESEARCHER
    assert normalize_working_context_role("rule-set-preparation") == ROLE_RULE_SET_PREPARATION
    assert normalize_working_context_role("preparation") == ROLE_RULE_SET_PREPARATION
    assert normalize_working_context_role("unknown-role") == ROLE_DEFAULT
    assert normalize_working_context_role("") == ROLE_DEFAULT


def test_resolve_working_context_policy_role_differences():
    model = DummyModelWithProfile(max_input_tokens=200_000)

    root_policy = resolve_working_context_policy(ROLE_ASSESSMENT_ROOT, model)
    researcher_policy = resolve_working_context_policy(ROLE_REPOSITORY_RESEARCHER, model)
    rsp_policy = resolve_working_context_policy(ROLE_RULE_SET_PREPARATION, model)
    default_policy = resolve_working_context_policy(ROLE_DEFAULT, model)

    # Assessment Root defaults
    assert root_policy.output_headroom_tokens == 8192
    assert root_policy.trigger == (TRIGGER_MODE_TOKENS, 160_000)
    assert root_policy.keep == (KEEP_MODE_MESSAGES, 10)
    assert root_policy.trim_tokens_to_summarize == 8192

    # Researcher defaults
    assert researcher_policy.output_headroom_tokens == 4096
    assert researcher_policy.trigger == (TRIGGER_MODE_FRACTION, 0.75)
    assert researcher_policy.keep == (KEEP_MODE_MESSAGES, 6)
    assert researcher_policy.trim_tokens_to_summarize == 4096

    # RSP defaults
    assert rsp_policy.output_headroom_tokens == 65536
    assert rsp_policy.trigger == (TRIGGER_MODE_FRACTION, 0.85)
    assert rsp_policy.keep == (KEEP_MODE_FRACTION, 0.10)
    assert rsp_policy.trim_tokens_to_summarize == 16384

    # Default
    assert default_policy.output_headroom_tokens == 4096
    assert default_policy.trigger == (TRIGGER_MODE_FRACTION, 0.80)
    assert default_policy.keep == (KEEP_MODE_MESSAGES, 10)


def test_resolve_working_context_policy_without_profile():
    model = DummyModelWithoutProfile()

    root_policy = resolve_working_context_policy(ROLE_ASSESSMENT_ROOT, model)
    assert root_policy.trigger == (TRIGGER_MODE_TOKENS, 500_000)
    assert root_policy.keep == (KEEP_MODE_MESSAGES, 10)

    researcher_policy = resolve_working_context_policy(ROLE_REPOSITORY_RESEARCHER, model)
    assert researcher_policy.trigger == (TRIGGER_MODE_TOKENS, 70000)
    assert researcher_policy.keep == (KEEP_MODE_MESSAGES, 6)


def test_assessment_root_large_provider_window_does_not_defer_compaction():
    # Why: The configured one-million-token route previously pushed compaction to
    # 800k tokens, so ordinary assessment calls repeatedly paid for the full history.
    # How: Keep a configured 500k cost-control ceiling for the large route.
    # Invariants: Provider output headroom and its actual context capacity stay intact.
    model = DummyModelWithProfile(max_input_tokens=1_000_000, max_output_tokens=65_536)
    policy = resolve_working_context_policy(ROLE_ASSESSMENT_ROOT, model)

    assert policy.trigger == (TRIGGER_MODE_TOKENS, 500_000)
    assert policy.output_headroom_tokens == 65_536
    assert policy.max_working_context_tokens == 1_000_000


def test_assessment_root_small_window_keeps_fractional_headroom():
    # Why: A fixed 250k trigger cannot fire for a model with an 80k input window.
    # How: Use 80% of smaller declared windows before applying the cost ceiling.
    # Invariants: Compaction still precedes the provider's context boundary.
    policy = resolve_working_context_policy(
        ROLE_ASSESSMENT_ROOT, DummyModelWithProfile(max_input_tokens=80_000)
    )
    assert policy.trigger == (TRIGGER_MODE_TOKENS, 64_000)


def test_resolve_working_context_policy_adapts_output_headroom():
    model = DummyModelWithProfile(max_input_tokens=100_000, max_output_tokens=32768)

    policy = resolve_working_context_policy(ROLE_ASSESSMENT_ROOT, model)
    # Headroom expands to 32768
    assert policy.output_headroom_tokens == 32768


def test_resolve_working_context_policy_malformed_options_fail_closed():
    model = DummyModelWithProfile()

    with pytest.raises(ValueError, match="max_output_tokens must be a positive integer"):
        resolve_working_context_policy(ROLE_ASSESSMENT_ROOT, model, options={"max_output_tokens": -5})

    with pytest.raises(ValueError, match="context_window_tokens must be a positive integer"):
        resolve_working_context_policy(ROLE_ASSESSMENT_ROOT, model, options={"context_window_tokens": "unlimited"})


def test_resolve_working_context_policy_env_overrides(monkeypatch):
    monkeypatch.setenv("LCSP_WORKING_CONTEXT_TRIGGER_TOKENS", "48_000")
    monkeypatch.setenv("LCSP_WORKING_CONTEXT_KEEP_MESSAGES", "4")
    monkeypatch.setenv("LCSP_WORKING_CONTEXT_OUTPUT_HEADROOM", "12000")

    model = DummyModelWithProfile()
    policy = resolve_working_context_policy(ROLE_ASSESSMENT_ROOT, model)

    assert policy.trigger == (TRIGGER_MODE_TOKENS, 48_000)
    assert policy.keep == (KEEP_MODE_MESSAGES, 4)
    assert policy.output_headroom_tokens == 12000


def test_assessment_root_compaction_trigger_env_override(monkeypatch):
    monkeypatch.setenv("LCSP_ROOT_COMPACTION_TRIGGER_TOKENS", "700000")
    model = DummyModelWithProfile(max_input_tokens=1_000_000, max_output_tokens=65_536)
    policy = resolve_working_context_policy(ROLE_ASSESSMENT_ROOT, model)
    assert policy.trigger == (TRIGGER_MODE_TOKENS, 700_000)


@pytest.mark.parametrize("role", [ROLE_ASSESSMENT_ROOT, ROLE_REPOSITORY_RESEARCHER, ROLE_RULE_SET_PREPARATION])
def test_governed_summarization_middleware_integration(role):
    model = ChatOpenAI(model="gpt-4o", api_key="fake-test-key")
    backend = StateBackend()

    raw_middleware = governed_summarization_middleware(
        model,
        backend=backend,
        role=role,
    )
    middleware = raw_middleware

    assert hasattr(middleware, "working_context_policy")
    assert isinstance(middleware.working_context_policy, WorkingContextPolicy)
    assert middleware.working_context_policy.role == role
    assert middleware._lc_helper.trigger == middleware.working_context_policy.trigger
    assert middleware._lc_helper.keep == middleware.working_context_policy.keep


# Match the size of the Fogewise rejection and keep a recovery path to the original file.
def test_anthropic_root_compacts_oversized_tool_tail_before_dispatch():
    from langchain.agents.middleware import ModelRequest
    from langchain_anthropic import ChatAnthropic

    model = ChatAnthropic(
        model="claude-sonnet-4-6", api_key="fixture-only",
        profile={"max_input_tokens": 1_000_000},
    )
    middleware = governed_summarization_middleware(
        model, backend=StateBackend(), role=ROLE_ASSESSMENT_ROOT, governance=[],
    )
    tool_result = ToolMessage(content="x" * 2_458_063, tool_call_id="read-1", id="result-1")
    request = ModelRequest(model=model, messages=[
        AIMessage(content="", tool_calls=[{
            "name": "read_file", "args": {"file_path": "/src/evidence.txt"}, "id": "read-1",
        }]),
        tool_result,
    ])
    dispatched = []

    middleware.wrap_model_call(request, dispatched.append)

    assert len(dispatched) == 1
    assert len(dispatched[0].messages[-1].content) < 5_000
    assert "/src/evidence.txt" in dispatched[0].messages[-1].content
    assert dispatched[0].messages[-1].tool_call_id == tool_result.tool_call_id
    assert len(tool_result.content) == 2_458_063


def test_assert_working_context_authority_preservation():
    messages = [
        HumanMessage(content="Assess repository at commit a000000000000000000000000000000000000001"),
        AIMessage(content="Accepted fact fact-101 based on Evidence ev-202"),
    ]

    valid_summary = "Repository commit a000000000000000000000000000000000000001 was assessed. Fact fact-101 accepted."
    assert assert_working_context_authority_preservation(
        valid_summary,
        messages,
        required_pins={"commit": "a000000000000000000000000000000000000001"},
    ) is True

    # Empty summary fails
    with pytest.raises(AssertionError, match="summary text must be a non-empty string"):
        assert_working_context_authority_preservation("", messages)

    # Missing required pin fails
    missing_pin_summary = "Repository was assessed without details."
    with pytest.raises(AssertionError, match="required pin commit="):
        assert_working_context_authority_preservation(
            missing_pin_summary,
            messages,
            required_pins={"commit": "a000000000000000000000000000000000000001"},
        )



def test_native_constructor_uses_resolved_policy_and_explicit_counter(monkeypatch):
    model = ChatOpenAI(model="gpt-4o", api_key="fake-test-key")
    monkeypatch.setenv("LCSP_WORKING_CONTEXT_TRIGGER_TOKENS", "48000")
    monkeypatch.setenv("LCSP_WORKING_CONTEXT_KEEP_MESSAGES", "4")

    def count(messages):
        return len(list(messages))

    middleware = create_governed_summarization_instance(
        model, StateBackend(), ROLE_ASSESSMENT_ROOT, "Summarize {messages}",
        token_counter=count,
    )
    policy = middleware.working_context_policy
    assert middleware.token_counter is count
    assert middleware._lc_helper.trigger == policy.trigger == ("tokens", 48000)
    assert middleware._lc_helper.keep == policy.keep == ("messages", 4)
    assert middleware._lc_helper.trim_tokens_to_summarize == policy.trim_tokens_to_summarize
    assert middleware._truncate_args_trigger == policy.truncate_args_settings["trigger"]
    assert middleware._truncate_args_keep == policy.truncate_args_settings["keep"]


def test_saved_limits_match_admin_validation_for_small_models(monkeypatch):
    # A role default or legacy env must not invalidate a pair accepted by Admin.
    monkeypatch.setenv("LCSP_WORKING_CONTEXT_OUTPUT_HEADROOM", "65536")
    options = {"context_window_tokens": 32768, "max_output_tokens": 4096,
               "compaction_trigger_tokens": 28672}
    model = DummyModelWithProfile(max_input_tokens=32768)
    policy = resolve_working_context_policy(ROLE_RULE_SET_PREPARATION, model, options=options)
    assert policy.trigger == (TRIGGER_MODE_TOKENS, 28672)
    assert policy.output_headroom_tokens == 4096
    # Conversely, a small legacy headroom cannot admit an overflowing configuration.
    monkeypatch.setenv("LCSP_WORKING_CONTEXT_OUTPUT_HEADROOM", "1")
    with pytest.raises(ValueError, match="insufficient output headroom"):
        resolve_working_context_policy(ROLE_RULE_SET_PREPARATION, model,
                                       options={**options, "compaction_trigger_tokens": 28673})
