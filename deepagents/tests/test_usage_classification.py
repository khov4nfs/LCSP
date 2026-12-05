"""Regression coverage for observed agent/feature attribution, without provider calls."""
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest

from middleware.usage_metering import AgentRoleMiddleware, AgentRunState, activate_model_operation
from assessment_root.researcher import researcher_subagent


@pytest.mark.parametrize("role,feature", [
    ("root", "AGENT_MODEL"),
    ("assessment-root", "ASSESSMENT"),
    ("repository-researcher", "SOURCE_READER"),
    ("rule-set-preparation", "RULE_SET_PREPARATION"),
    ("claim-author", "RULE_SET_PREPARATION"),
    ("response-transform", "RESPONSE_TRANSFORM"),
])
def test_agent_records_an_explicit_feature(role, feature):
    assert AgentRoleMiddleware(role).operation_type == feature


@pytest.mark.parametrize("operation", ["AGENT_MODEL", "ASSESSMENT", "RULE_SET_PREPARATION", "SOURCE_READER", "SUMMARIZATION", "RESPONSE_TRANSFORM", "SYNTHESIS"])
def test_each_supported_operation_survives_execution_scope_and_telemetry(operation):
    from middleware.usage_metering import active_model_operation
    client = Mock()
    state = AgentRunState("run-1", "assessment-root", assessment_id="assessment-1", api_client=client)
    role = AgentRoleMiddleware("assessment-root", operation_type=operation)
    def handler(request):
        assert active_model_operation() == operation
        state.record_attempt(SimpleNamespace(), "inv-1", "FAILED", error=TimeoutError())
        return request
    with patch("middleware.usage_metering.provider_identity", return_value=("anthropic", "model")), \
         patch("middleware.usage_metering.model_protocol", return_value="anthropic"), \
         patch("middleware.usage_metering.model_route_config", return_value=None), \
         patch("middleware.usage_metering.effective_runtime_model", return_value=None):
        role.wrap_model_call(SimpleNamespace(), handler)
    assert client.post_settled_usage.call_args.args[0].operationType == operation


def test_researcher_does_not_inherit_root_attribution():
    parent = AgentRoleMiddleware("assessment-root")
    config = researcher_subagent([], middleware=[parent])
    roles = [m for m in config["middleware"] if isinstance(m, AgentRoleMiddleware)]
    assert len(roles) == 1
    assert roles[0].agent_role == "repository-researcher"
    assert parent.agent_role == "assessment-root"


def test_failed_attempt_persists_feature_without_a_settlement_receipt():
    client = Mock()
    state = AgentRunState("run-1", "assessment-root", assessment_id="assessment-1", api_client=client)
    model = SimpleNamespace()
    with patch("middleware.usage_metering.provider_identity", return_value=("anthropic", "model")), \
         patch("middleware.usage_metering.model_protocol", return_value="anthropic"), \
         patch("middleware.usage_metering.model_route_config", return_value=None), \
         patch("middleware.usage_metering.effective_runtime_model", return_value=None), \
         activate_model_operation("SUMMARIZATION"):
        state.record_attempt(model, "inv-1", "FAILED", error=TimeoutError())
    payload = client.post_settled_usage.call_args.args[0].model_dump(exclude_none=True)
    assert payload.get("operationType") == "SUMMARIZATION"
    assert payload["agentRole"] == "assessment-root"
    assert "totalTokens" not in payload


def test_attempt_duration_is_measured_after_start_ack_and_survives_failure():
    client = Mock()
    state = AgentRunState("run-1", "assessment-root", assessment_id="assessment-1", api_client=client)
    with patch("middleware.usage_metering.provider_identity", return_value=("anthropic", "model")), \
         patch("middleware.usage_metering.model_protocol", return_value="anthropic"), \
         patch("middleware.usage_metering.model_route_config", return_value=None), \
         patch("middleware.usage_metering.effective_runtime_model", return_value=None), \
         patch("middleware.usage_metering.time.monotonic", side_effect=[10.0, 11.25]):
        state.record_attempt(SimpleNamespace(), "inv-1", "STARTED")
        state.record_attempt(SimpleNamespace(), "inv-1", "FAILED", error=TimeoutError())
    start, failed = [call.args[0].model_dump(exclude_none=True) for call in client.post_settled_usage.call_args_list]
    assert "durationMs" not in start
    assert failed.get("durationMs") == 1250
