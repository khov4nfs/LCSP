"""The per-call output ceiling must reach the provider request, not only the route config.

Production: the cap was bound with ``model.bind(max_tokens=...)``, which LangChain's agent drops
when it calls ``bind_tools``; Sonnet answered with the SDK default of 4096 output tokens and every
rule-set packet was truncated mid-array.
"""

from __future__ import annotations

from typing import Any

from pathlib import Path
from types import SimpleNamespace

import pytest
from langchain.agents import create_agent
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.tools import tool
from middleware import usage_metering
from middleware.usage_metering import AgentRunState, UsageMeteringMiddleware, activate_agent_run_state, activate_model_step, output_cap_settings
from test_paid_admission import offline_server_state

CAP = 12345


class _RecordingModel(BaseChatModel):
    profile: dict[str, Any] | None = {"max_output_tokens": CAP, "max_input_tokens": 100000}
    seen: list[dict[str, Any]] = []

    @property
    def _llm_type(self) -> str:
        return "recording"

    def bind_tools(self, tools, **kwargs):  # same shape as ChatAnthropic/ChatOpenAI.bind_tools
        return self.bind(tools=tools, **kwargs)

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        self.seen.append(kwargs)
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content="done"))])


@tool
def read_thing(name: str) -> str:
    """Return the requested item name unchanged to verify tool argument delivery."""
    return name


def test_agent_with_tools_sends_the_route_output_cap_to_the_model(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(usage_metering, "assert_model_identity", lambda model, response=None: None)
    monkeypatch.setattr(usage_metering, "model_route_config", lambda _m: SimpleNamespace(route_id="primary", provider="apx", protocol="anthropic", model="claude-sonnet-5-5", options={"max_output_tokens": CAP, "context_window_tokens": 100000}))
    model = _RecordingModel(seen=[])
    state = AgentRunState(run_id="cap-run", agent_role="rule-set-preparation")
    state.store = tmp_path / "cap.sqlite3"
    recovery_store = offline_server_state(state)
    agent = create_agent(model=model, tools=[read_thing], middleware=[UsageMeteringMiddleware(recovery_store=recovery_store)])
    with activate_agent_run_state(state), activate_model_step("cap-step"):
        agent.invoke({"messages": [{"role": "user", "content": "go"}]})
    assert model.seen[0].get("max_tokens") == CAP


def test_cap_parameter_is_accepted_by_each_native_chat_client() -> None:
    from langchain_anthropic import ChatAnthropic
    from langchain_google_genai import ChatGoogleGenerativeAI
    from langchain_openai import ChatOpenAI

    messages = [HumanMessage("hi")]
    anthropic = ChatAnthropic(model="claude-sonnet-4-6-free", api_key="k", profile={"max_output_tokens": CAP})
    settings = output_cap_settings(anthropic)
    assert settings == {"max_tokens": CAP}
    assert anthropic._get_request_payload(messages, **settings)["max_tokens"] == CAP
    assert anthropic._get_request_payload(messages)["max_tokens"] == 4096  # the silent default it replaces

    openai = ChatOpenAI(model="mercury-2.5", api_key="k", base_url="https://example.invalid/v1",
                        profile={"max_output_tokens": CAP})
    settings = output_cap_settings(openai)
    payload = openai._get_request_payload(messages, **settings)
    assert CAP in (payload.get("max_tokens"), payload.get("max_completion_tokens"))

    gemini = ChatGoogleGenerativeAI(model="gemini-3.5-flash-lite", api_key="k", profile={"max_output_tokens": CAP})
    settings = output_cap_settings(gemini)
    assert settings == {"max_output_tokens": CAP}
    assert gemini._prepare_request(messages, **settings)["config"].max_output_tokens == CAP
