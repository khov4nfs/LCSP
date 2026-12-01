from types import SimpleNamespace
from unittest.mock import MagicMock
import pytest
from langgraph.types import interrupt

from middleware.durable_budget_kernel import (
    ASSESSMENT_ROOT_SCOPE,
    RULE_SET_PREPARATION_SCOPE,
    CALL_LIMIT_EXCEEDED,
    TOKEN_LIMIT_EXCEEDED,
    WorkloadBudgetLimits,
    WorkloadCumulativeUsage,
    resolve_workload_limits,
    evaluate_workload_admission,
    record_workload_progress,
    apply_budget_extension,
)
from assessment_root.runtime_control import RootRuntimeControl


def test_resolve_workload_limits_defaults(monkeypatch):
    monkeypatch.delenv("LCSP_ASSESSMENT_MAX_MODEL_CALLS", raising=False)
    monkeypatch.delenv("LCSP_ASSESSMENT_MAX_INPUT_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_ASSESSMENT_MAX_OUTPUT_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_ASSESSMENT_MAX_TOTAL_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_ASSESSMENT_NO_PROGRESS_LIMIT", raising=False)
    monkeypatch.delenv("LCSP_RSP_MAX_MODEL_CALLS", raising=False)
    monkeypatch.delenv("LCSP_RSP_MAX_INPUT_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_RSP_MAX_OUTPUT_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_RSP_MAX_TOTAL_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_RSP_NO_PROGRESS_LIMIT", raising=False)

    root_limits = resolve_workload_limits(ASSESSMENT_ROOT_SCOPE)
    assert root_limits.max_model_calls is None
    assert root_limits.max_input_tokens is None
    assert root_limits.max_output_tokens is None
    assert root_limits.max_total_tokens is None
    assert root_limits.no_progress_limit is None

    rsp_limits = resolve_workload_limits(RULE_SET_PREPARATION_SCOPE)
    assert rsp_limits.max_model_calls is None
    assert rsp_limits.max_input_tokens is None
    assert rsp_limits.max_output_tokens is None
    assert rsp_limits.max_total_tokens is None
    assert rsp_limits.no_progress_limit is None

    # Stale LCSP_RSP_MAX_OUTPUT_TOKENS in environment must have zero effect on RSP limits
    monkeypatch.setenv("LCSP_RSP_MAX_OUTPUT_TOKENS", "50000")
    rsp_limits_stale = resolve_workload_limits(RULE_SET_PREPARATION_SCOPE)
    assert rsp_limits_stale.max_output_tokens is None

    # Assessment Root preserves support for its configured output limit
    monkeypatch.setenv("LCSP_ASSESSMENT_MAX_OUTPUT_TOKENS", "75000")
    root_limits_configured = resolve_workload_limits(ASSESSMENT_ROOT_SCOPE)
    assert root_limits_configured.max_output_tokens == 75000


def test_admin_preparation_ignores_stale_account_limits_but_keeps_usage(monkeypatch):
    # Admin claim authority removes cumulative quotas, not diagnostic observation.
    for suffix in ("MAX_MODEL_CALLS", "MAX_INPUT_TOKENS", "MAX_TOTAL_TOKENS"):
        monkeypatch.setenv(f"LCSP_RSP_{suffix}", "1")
    monkeypatch.setenv("LCSP_RSP_NO_PROGRESS_LIMIT", "2")
    admin = resolve_workload_limits(RULE_SET_PREPARATION_SCOPE, admin_metered=True)
    ordinary = resolve_workload_limits(RULE_SET_PREPARATION_SCOPE)
    usage = WorkloadCumulativeUsage(model_calls=20, input_tokens=200, output_tokens=100, total_tokens=300)
    assert (admin.max_model_calls, admin.max_input_tokens, admin.max_output_tokens, admin.max_total_tokens) == (None, None, None, None)
    assert admin.no_progress_limit == 2
    assert evaluate_workload_admission(admin, usage) == (True, None)
    assert evaluate_workload_admission(ordinary, usage) == (False, CALL_LIMIT_EXCEEDED)
    assert usage.total_tokens == 300


def test_unconstrained_workload_admission_exceeds_historical_limits(monkeypatch):
    monkeypatch.delenv("LCSP_ASSESSMENT_MAX_MODEL_CALLS", raising=False)
    monkeypatch.delenv("LCSP_ASSESSMENT_MAX_INPUT_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_ASSESSMENT_MAX_OUTPUT_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_ASSESSMENT_MAX_TOTAL_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_ASSESSMENT_NO_PROGRESS_LIMIT", raising=False)

    limits = resolve_workload_limits(ASSESSMENT_ROOT_SCOPE)
    usage = WorkloadCumulativeUsage(
        model_calls=150,
        input_tokens=5_000_000,
        output_tokens=300_000,
        total_tokens=5_300_000,
        consecutive_turns_without_progress=25,
    )
    admitted, reason = evaluate_workload_admission(limits, usage)
    assert admitted is True
    assert reason is None


def test_malformed_configuration_fails_closed(monkeypatch):
    monkeypatch.setenv("LCSP_ASSESSMENT_MAX_MODEL_CALLS", "invalid_number")
    with pytest.raises(ValueError, match="Invalid configuration for LCSP_ASSESSMENT_MAX_MODEL_CALLS"):
        resolve_workload_limits(ASSESSMENT_ROOT_SCOPE)

    monkeypatch.setenv("LCSP_ASSESSMENT_MAX_MODEL_CALLS", "-5")
    with pytest.raises(ValueError, match="Invalid configuration for LCSP_ASSESSMENT_MAX_MODEL_CALLS"):
        resolve_workload_limits(ASSESSMENT_ROOT_SCOPE)

    monkeypatch.delenv("LCSP_ASSESSMENT_MAX_MODEL_CALLS", raising=False)
    monkeypatch.setenv("LCSP_RSP_MAX_INPUT_TOKENS", "0")
    with pytest.raises(ValueError, match="Invalid configuration for LCSP_RSP_MAX_INPUT_TOKENS"):
        resolve_workload_limits(RULE_SET_PREPARATION_SCOPE)


def test_explicitly_configured_limits_enforce_boundaries(monkeypatch):
    monkeypatch.setenv("LCSP_ASSESSMENT_MAX_MODEL_CALLS", "50")
    limits = resolve_workload_limits(ASSESSMENT_ROOT_SCOPE)
    assert limits.max_model_calls == 50

    usage = WorkloadCumulativeUsage(model_calls=50)
    admitted, reason = evaluate_workload_admission(limits, usage)
    assert admitted is False
    assert reason == CALL_LIMIT_EXCEEDED


def test_evaluate_workload_admission():
    limits = WorkloadBudgetLimits(
        max_model_calls=10,
        max_input_tokens=1000,
        max_output_tokens=500,
        max_total_tokens=1500,
        no_progress_limit=3,
    )

    usage = WorkloadCumulativeUsage(model_calls=5, input_tokens=500, output_tokens=200, total_tokens=700, consecutive_turns_without_progress=0)
    admitted, reason = evaluate_workload_admission(limits, usage)
    assert admitted is True
    assert reason is None

    # Call limit exceeded
    usage_calls = WorkloadCumulativeUsage(model_calls=10, input_tokens=500, output_tokens=200, total_tokens=700)
    admitted, reason = evaluate_workload_admission(limits, usage_calls)
    assert admitted is False
    assert reason == CALL_LIMIT_EXCEEDED

    # Token limit exceeded (input)
    usage_tokens = WorkloadCumulativeUsage(model_calls=5, input_tokens=1000, output_tokens=200, total_tokens=700)
    admitted, reason = evaluate_workload_admission(limits, usage_tokens)
    assert admitted is False
    assert reason == TOKEN_LIMIT_EXCEEDED

    # No progress limit is diagnostic-only and never blocks admission (R2)
    usage_progress = WorkloadCumulativeUsage(model_calls=5, input_tokens=500, output_tokens=200, total_tokens=700, consecutive_turns_without_progress=3)
    admitted, reason = evaluate_workload_admission(limits, usage_progress)
    assert admitted is True
    assert reason is None


def test_record_workload_progress():
    usage = WorkloadCumulativeUsage(consecutive_turns_without_progress=2)
    record_workload_progress(usage, made_progress=False)
    assert usage.consecutive_turns_without_progress == 3

    record_workload_progress(usage, made_progress=True)
    assert usage.consecutive_turns_without_progress == 0


def test_root_runtime_control_budget_denial(monkeypatch):
    client = MagicMock()
    client.heartbeat.return_value = {}
    client.root_control.return_value = None
    client.context.return_value = {
        "budgetState": {
            "workloadScope": "ASSESSMENT_ROOT",
            "limits": {
                "maxModelCalls": 5,
                "maxInputTokens": 1000,
                "maxOutputTokens": 500,
                "maxTotalTokens": 1500,
                "noProgressLimit": 3,
            },
            "cumulativeUsage": {
                "modelCalls": 5,
                "inputTokens": 200,
                "outputTokens": 100,
                "totalTokens": 300,
                "consecutiveTurnsWithoutProgress": 0,
            },
        }
    }

    control = RootRuntimeControl(client, "exec-123")
    interrupted_payload = []
    monkeypatch.setattr("assessment_root.runtime_control.interrupt", lambda payload: interrupted_payload.append(payload))

    control.before_model({}, None)
    assert len(interrupted_payload) == 1
    assert interrupted_payload[0] == {
        "reason": CALL_LIMIT_EXCEEDED,
        "targetExecutionId": "exec-123",
        "budgetDenial": True,
        "workloadScope": ASSESSMENT_ROOT_SCOPE,
    }


def test_root_runtime_control_fails_safe_on_network_error(monkeypatch):
    client = MagicMock()
    client.heartbeat.return_value = {}
    client.root_control.return_value = None
    client.context.side_effect = RuntimeError("network unreachable")

    control = RootRuntimeControl(client, "exec-failsafe")
    interrupted_payload = []
    monkeypatch.setattr("assessment_root.runtime_control.interrupt", lambda payload: interrupted_payload.append(payload))

    result = control.before_model({}, None)
    assert result is None
    assert len(interrupted_payload) == 1
    assert interrupted_payload[0] == {
        "reason": "BUDGET_UNAVAILABLE",
        "targetExecutionId": "exec-failsafe",
        "budgetDenial": True,
        "workloadScope": ASSESSMENT_ROOT_SCOPE,
    }


def test_root_runtime_control_fails_safe_on_missing_budget_state(monkeypatch):
    client = MagicMock()
    client.heartbeat.return_value = {}
    client.root_control.return_value = None
    client.context.return_value = {"otherField": "present"}

    control = RootRuntimeControl(client, "exec-failsafe-2")
    interrupted_payload = []
    monkeypatch.setattr("assessment_root.runtime_control.interrupt", lambda payload: interrupted_payload.append(payload))

    result = control.before_model({}, None)
    assert result is None
    assert len(interrupted_payload) == 1
    assert interrupted_payload[0]["reason"] == "BUDGET_UNAVAILABLE"
    assert interrupted_payload[0]["budgetDenial"] is True


def test_root_runtime_control_server_status_no_progress(monkeypatch):
    client = MagicMock()
    client.heartbeat.return_value = {}
    client.root_control.return_value = None
    client.context.return_value = {
        "budgetState": {
            "status": "NO_PROGRESS",
            "limits": {"maxModelCalls": 100},
            "cumulativeUsage": {"modelCalls": 10, "consecutiveTurnsWithoutProgress": 15},
        }
    }

    control = RootRuntimeControl(client, "exec-no-prog")
    interrupted_payload = []
    monkeypatch.setattr("assessment_root.runtime_control.interrupt", lambda payload: interrupted_payload.append(payload))

    result = control.before_model({}, None)
    assert result is None
    assert interrupted_payload == []


def test_root_runtime_control_server_status_exhausted(monkeypatch):
    client = MagicMock()
    client.heartbeat.return_value = {}
    client.root_control.return_value = None
    client.context.return_value = {
        "budgetState": {
            "status": "EXHAUSTED",
            "limits": {"maxModelCalls": 100},
            "cumulativeUsage": {"modelCalls": 100},
        }
    }

    control = RootRuntimeControl(client, "exec-exhausted")
    interrupted_payload = []
    monkeypatch.setattr("assessment_root.runtime_control.interrupt", lambda payload: interrupted_payload.append(payload))

    result = control.before_model({}, None)
    assert result is None
    assert len(interrupted_payload) == 1
    assert interrupted_payload[0]["reason"] == "AGENT_BUDGET_REACHED"
    assert interrupted_payload[0]["budgetDenial"] is True


def test_run_assessment_root_pauses_on_budget_exhaustion(tmp_path):
    from pathlib import Path
    from langgraph.checkpoint.memory import InMemorySaver
    from deepagents.backends import FilesystemBackend
    from assessment_root.runner import run_assessment_root
    from test_assessment_root_agent import ASSESSMENT, THREAD, EXECUTION, FakeClient, RootScriptedModel, complete_root_messages

    finish_calls = []

    class BudgetExhaustedClient(FakeClient):
        def context(self):
            base = super().context()
            base["budgetState"] = {
                "workloadScope": "ASSESSMENT_ROOT",
                "limits": {
                    "maxModelCalls": 5,
                    "maxInputTokens": 1000,
                    "maxOutputTokens": 500,
                    "maxTotalTokens": 1500,
                    "noProgressLimit": 3,
                },
                "cumulativeUsage": {
                    "modelCalls": 5,
                    "inputTokens": 200,
                    "outputTokens": 100,
                    "totalTokens": 300,
                    "consecutiveTurnsWithoutProgress": 0,
                },
            }
            return base

        def finish(self, state, **metadata):
            finish_calls.append((state, metadata))
            return super().finish(state, **metadata)

    client = BudgetExhaustedClient()
    saver = InMemorySaver()
    backend = FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda claim, context: (backend, None),
        model=RootScriptedModel(responses=complete_root_messages()),
        checkpointer=saver,
        governance=(),
    )
    assert result["state"] == "PAUSED"
    assert len(finish_calls) == 1
    state, metadata = finish_calls[0]
    assert state == "PAUSED"
    assert metadata.get("reason") == CALL_LIMIT_EXCEEDED
    assert metadata.get("checkpoint_id") is not None


def test_rule_set_preparation_pauses_on_call_limit_exhaustion(tmp_path, monkeypatch):
    monkeypatch.setenv("USAGE_RECOVERY_STORE_PATH", str(tmp_path / "recovery.sqlite3"))
    from middleware import usage_metering
    monkeypatch.setattr(usage_metering, "assert_model_identity", lambda model, response=None: None)
    monkeypatch.setattr(
        usage_metering.UsageMeteringMiddleware,
        "wrap_model_call",
        lambda self, req, handler: handler(req),
    )
    monkeypatch.setenv("LCSP_RSP_MAX_MODEL_CALLS", "1")
    monkeypatch.delenv("LCSP_RSP_MAX_INPUT_TOKENS", raising=False)
    from rule_set_preparation.runner import run_rule_set_preparation
    from test_rule_set_preparation_agent import FakeApi, _packet, _call, _model, RUN_ID, INDEX_PATH
    from langchain_core.messages import AIMessage

    class BudgetAwareFakeApi(FakeApi):
        def operate_run_budget(self, payload):
            # Why: bounded preparation now pins and advances its budget through NestJS.
            # How: reuse the isolated server-budget fake while keeping this test provider-free.
            # Invariant: the local SQLite journal never substitutes for server budget authority.
            if not hasattr(self, "_server_budget"):
                from test_api_run_admission import FakeRunBudgetApi
                self._server_budget = FakeRunBudgetApi()
            return self._server_budget.operate_run_budget(payload)

        def source_review_operation(self, *args, **kwargs):
            return {"outcome": "PASSED", "frontierRevision": 1, "frontierFingerprint": "a" * 64,
                "frontierStateFingerprint": "b" * 64, "progress": {}, "records": [], "nextOffset": None}

        def fail_rule_set_preparation(self, run_id: str, reason: str) -> dict:
            self.calls.append(("fail", (run_id, reason)))
            is_budget = reason in {"AGENT_BUDGET_REACHED", "CALL_LIMIT_EXCEEDED", "TOKEN_LIMIT_EXCEEDED", "BUDGET_EXHAUSTED"}
            return {"preparationRunId": run_id, "executionState": "PAUSED" if is_budget else "FAILED"}

    packet = _packet()
    model = _model([
        _call("read_file", {"file_path": INDEX_PATH}, "read-index"),
        _call("validate_compliance_rule_set", {"packet": packet}, "validate-1"),
        AIMessage(content="DONE"),
    ])
    api = BudgetAwareFakeApi()
    from middleware.paid_admission import isolated_test_scripted_models, register_test_scripted_model
    with isolated_test_scripted_models():
        register_test_scripted_model(model, "primary", credential_salt="0" * 64)
        result = run_rule_set_preparation(api, RUN_ID, model=model, work_dir=tmp_path)
    assert result["state"] == "PAUSED"
    fail_calls = [c for c in api.calls if c[0] == "fail"]
    assert len(fail_calls) == 1
    assert fail_calls[0][1][1] == CALL_LIMIT_EXCEEDED


def test_rule_set_preparation_pauses_on_token_limit_exhaustion(tmp_path, monkeypatch):
    monkeypatch.setenv("USAGE_RECOVERY_STORE_PATH", str(tmp_path / "recovery.sqlite3"))
    monkeypatch.delenv("LCSP_RSP_MAX_MODEL_CALLS", raising=False)
    monkeypatch.setenv("LCSP_RSP_MAX_INPUT_TOKENS", "10")
    from rule_set_preparation.runner import run_rule_set_preparation
    from test_rule_set_preparation_agent import FakeApi, _packet, _call, _model, RUN_ID, INDEX_PATH
    from langchain_core.messages import AIMessage

    class BudgetAwareFakeApi(FakeApi):
        def operate_run_budget(self, payload):
            # Why: token ceiling tests must enter the current server-owned budget path.
            # How: persist the budget envelope in the in-memory API fixture.
            # Invariant: denial is still caused by the token ceiling before provider work.
            if not hasattr(self, "_server_budget"):
                from test_api_run_admission import FakeRunBudgetApi
                self._server_budget = FakeRunBudgetApi()
            return self._server_budget.operate_run_budget(payload)

        def source_review_operation(self, *args, **kwargs):
            return {"outcome": "PASSED", "frontierRevision": 1, "frontierFingerprint": "a" * 64,
                "frontierStateFingerprint": "b" * 64, "progress": {}, "records": [], "nextOffset": None}

        def fail_rule_set_preparation(self, run_id: str, reason: str) -> dict:
            self.calls.append(("fail", (run_id, reason)))
            is_budget = reason in {"AGENT_BUDGET_REACHED", "CALL_LIMIT_EXCEEDED", "TOKEN_LIMIT_EXCEEDED", "BUDGET_EXHAUSTED"}
            return {"preparationRunId": run_id, "executionState": "PAUSED" if is_budget else "FAILED"}

    packet = _packet()
    model = _model([
        _call("read_file", {"file_path": INDEX_PATH}, "read-index"),
        AIMessage(content="DONE"),
    ])
    api = BudgetAwareFakeApi()
    from middleware.paid_admission import isolated_test_scripted_models, register_test_scripted_model
    with isolated_test_scripted_models():
        register_test_scripted_model(model, "primary", credential_salt="0" * 64)
        result = run_rule_set_preparation(api, RUN_ID, model=model, work_dir=tmp_path)
    assert result["state"] == "PAUSED"
    fail_calls = [c for c in api.calls if c[0] == "fail"]
    assert len(fail_calls) == 1
    assert fail_calls[0][1][1] == TOKEN_LIMIT_EXCEEDED


def test_rule_set_preparation_quota_durability_and_defaults(monkeypatch):
    monkeypatch.delenv("LCSP_RSP_MAX_MODEL_CALLS", raising=False)
    monkeypatch.delenv("LCSP_RSP_MAX_INPUT_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_RSP_MAX_OUTPUT_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_RSP_MAX_TOTAL_TOKENS", raising=False)
    monkeypatch.delenv("LCSP_RSP_NO_PROGRESS_LIMIT", raising=False)

    from middleware.agent_run_budget import AgentRunBudgetMiddleware
    limits = resolve_workload_limits(RULE_SET_PREPARATION_SCOPE)
    assert limits.max_model_calls is None
    assert limits.max_input_tokens is None
    assert limits.max_output_tokens is None
    assert limits.max_total_tokens is None
    assert limits.no_progress_limit is None

    # Test configured overrides
    monkeypatch.setenv("LCSP_RSP_MAX_MODEL_CALLS", "25")
    monkeypatch.setenv("LCSP_RSP_MAX_INPUT_TOKENS", "500000")
    configured_limits = resolve_workload_limits(RULE_SET_PREPARATION_SCOPE)
    assert configured_limits.max_model_calls == 25
    assert configured_limits.max_input_tokens == 500_000

    # Test durable usage updates and preservation across instances
    durable_usage = WorkloadCumulativeUsage(model_calls=5, input_tokens=1000, total_tokens=1000)
    middleware = AgentRunBudgetMiddleware(
        run_quotas={"model_calls": limits.max_model_calls, "input_tokens": limits.max_input_tokens},
        durable_usage=durable_usage,
        workload_limits=limits,
    )
    assert middleware.quota_calls == 5
    assert middleware.quota_input_tokens == 1000

    mock_request = MagicMock()
    mock_request.model = SimpleNamespace(profile={"max_output_tokens": 65536})
    mock_request.messages = []
    middleware._bounded_request(mock_request)
    assert durable_usage.model_calls == 6
    assert durable_usage.input_tokens >= 1000

    # Child middleware sharing the same durable usage inherits updated counters
    child_middleware = AgentRunBudgetMiddleware(
        run_quotas={"model_calls": limits.max_model_calls, "input_tokens": limits.max_input_tokens},
        durable_usage=durable_usage,
        workload_limits=limits,
    )
    assert child_middleware.quota_calls == 6
    child_middleware._bounded_request(mock_request)
    assert durable_usage.model_calls == 7


def test_apply_budget_extension() -> None:
    base = WorkloadBudgetLimits(
        max_model_calls=100,
        max_input_tokens=2_000_000,
        max_output_tokens=100_000,
        max_total_tokens=2_100_000,
        no_progress_limit=15,
    )
    ext = {
        "version": 1,
        "additionalModelCalls": 50,
        "additionalInputTokens": 1_000_000,
        "additionalOutputTokens": 50_000,
        "additionalTotalTokens": 1_050_000,
    }
    result = apply_budget_extension(base, ext)
    assert result.max_model_calls == 150
    assert result.max_input_tokens == 3_000_000
    assert result.max_output_tokens == 150_000
    assert result.max_total_tokens == 3_150_000
    assert result.no_progress_limit == 15

    # Legacy overrideNoProgress flag cannot clear diagnostic no_progress_limit (R2)
    result_with_legacy_override = apply_budget_extension(base, {**ext, "overrideNoProgress": True})
    assert result_with_legacy_override.no_progress_limit == 15

    # None extension leaves base unchanged
    assert apply_budget_extension(base, None) == base

    # Unbounded limits remain unbounded
    unbounded = WorkloadBudgetLimits(
        max_model_calls=None,
        max_input_tokens=None,
        max_output_tokens=None,
        max_total_tokens=None,
        no_progress_limit=None,
    )
    assert apply_budget_extension(unbounded, ext).max_model_calls is None


def test_intra_execution_progress_tracking_resets_on_case_revision(monkeypatch) -> None:
    client = MagicMock()
    client.heartbeat.return_value = {}
    client.root_control.return_value = None
    client.context.return_value = {
        "budgetState": {
            "limits": {"maxModelCalls": 100, "noProgressLimit": 5},
            "cumulativeUsage": {"modelCalls": 1, "consecutiveTurnsWithoutProgress": 0},
            "status": "ADMITTED",
        }
    }
    interrupted_payload = []
    monkeypatch.setattr("assessment_root.runtime_control.interrupt", lambda payload: interrupted_payload.append(payload))
    control = RootRuntimeControl(
        client,
        "exec-1",
        run=SimpleNamespace(assessment_id="test-asm"),
    )
    control._effective_context = {
        "assessmentId": "test-asm",
        "caseRevision": 2,
        "budgetState": {
            "limits": {"noProgressLimit": 5},
            "cumulativeUsage": {"consecutiveTurnsWithoutProgress": 0},
            "status": "ADMITTED",
        },
    }

    # 1. Calling repeatedly with same case_revision increments ineffective turns
    for _ in range(4):
        decision = control._evaluate_intra_execution_progress({"case_revision": 2})
        assert decision is None

    # 5th ineffective turn emits non-blocking diagnostic telemetry without interrupting
    stall_decision = control._evaluate_intra_execution_progress({"case_revision": 2})
    assert stall_decision is not None
    assert stall_decision["detection"] == "ineffective_turns_limit"
    assert stall_decision.get("blocking") is False
    assert "reason" not in stall_decision
    assert control.before_model({"case_revision": 2}, None) is None
    assert interrupted_payload == []

    # 2. When case_revision advances, ineffective counter resets to 0
    progress_decision = control._evaluate_intra_execution_progress({"case_revision": 3})
    assert progress_decision is None
    assert control._consecutive_ineffective_calls == 0
    assert control._last_case_revision == 3


def test_intra_execution_detects_repeated_identical_tool_loop(monkeypatch) -> None:
    client = MagicMock()
    client.heartbeat.return_value = {}
    client.root_control.return_value = None
    client.context.return_value = {
        "budgetState": {
            "limits": {"maxModelCalls": 100},
            "cumulativeUsage": {"modelCalls": 1},
            "status": "ADMITTED",
        }
    }
    interrupted_payload = []
    monkeypatch.setattr("assessment_root.runtime_control.interrupt", lambda payload: interrupted_payload.append(payload))
    control = RootRuntimeControl(
        client,
        "exec-loop-1",
        run=SimpleNamespace(assessment_id="test-asm"),
    )
    control._effective_context = {
        "assessmentId": "test-asm",
        "caseRevision": 1,
        "budgetState": {
            "limits": {"noProgressLimit": None},
            "status": "ADMITTED",
        },
    }

    identical_tool_state = {
        "case_revision": 1,
        "messages": [
            SimpleNamespace(
                tool_calls=[{"name": "read_file", "args": {"path": "/workspace/src/index.ts"}}]
            )
        ],
    }

    # 4 identical calls do not trip the threshold yet
    for _ in range(4):
        decision = control._evaluate_intra_execution_progress(identical_tool_state)
        assert decision is None

    # 5th identical tool invocation emits non-blocking diagnostic telemetry (no interrupt)
    stall_decision = control._evaluate_intra_execution_progress(identical_tool_state)
    assert stall_decision is not None
    assert stall_decision["detection"] == "identical_tool_loop"
    assert stall_decision.get("blocking") is False
    assert "reason" not in stall_decision
    assert control.before_model(identical_tool_state, None) is None
    assert control.after_model(identical_tool_state, None) is None
    assert interrupted_payload == []


def test_intra_execution_detects_cyclic_tool_loop(monkeypatch) -> None:
    client = MagicMock()
    client.heartbeat.return_value = {}
    client.root_control.return_value = None
    client.context.return_value = {
        "budgetState": {
            "limits": {"maxModelCalls": 100},
            "cumulativeUsage": {"modelCalls": 1},
            "status": "ADMITTED",
        }
    }
    interrupted_payload = []
    monkeypatch.setattr("assessment_root.runtime_control.interrupt", lambda payload: interrupted_payload.append(payload))
    control = RootRuntimeControl(
        client,
        "exec-cyclic-1",
        run=SimpleNamespace(assessment_id="test-asm"),
    )
    control._effective_context = {
        "assessmentId": "test-asm",
        "caseRevision": 1,
        "budgetState": {
            "limits": {"noProgressLimit": None},
            "status": "ADMITTED",
        },
    }

    state_a = {
        "case_revision": 1,
        "messages": [SimpleNamespace(tool_calls=[{"name": "tool_a", "args": {"query": "x"}}])],
    }
    state_b = {
        "case_revision": 1,
        "messages": [SimpleNamespace(tool_calls=[{"name": "tool_b", "args": {"query": "y"}}])],
    }

    # A -> B -> A -> B -> A (5 calls, no trip yet)
    for s in [state_a, state_b, state_a, state_b, state_a]:
        decision = control._evaluate_intra_execution_progress(s)
        assert decision is None

    # 6th call completes 3 cycles of A-B -> non-blocking cyclic diagnostic telemetry (no interrupt)
    stall_decision = control._evaluate_intra_execution_progress(state_b)
    assert stall_decision is not None
    assert stall_decision["detection"] == "cyclic_tool_loop_period_2"
    assert stall_decision.get("blocking") is False
    assert "reason" not in stall_decision
    assert control.before_model(state_b, None) is None
    assert control.after_model(state_b, None) is None
    assert interrupted_payload == []


def test_intra_execution_factual_progress_resets_loop_detector() -> None:
    client = MagicMock()
    control = RootRuntimeControl(
        client,
        "exec-facts-1",
        run=SimpleNamespace(assessment_id="test-asm"),
    )
    control._effective_context = {
        "assessmentId": "test-asm",
        "caseRevision": 1,
        "budgetState": {
            "limits": {"noProgressLimit": 10},
            "status": "ADMITTED",
        },
    }
    control._last_case_revision = 1
    control._last_facts_count = 1

    state_idle = {
        "case_revision": 1,
        "facts": ["fact-1"],
        "messages": [SimpleNamespace(tool_calls=[{"name": "grep", "args": {"pattern": "foo"}}])],
    }

    # 3 identical calls accumulate
    for _ in range(3):
        control._evaluate_intra_execution_progress(state_idle)
    assert len(control._recent_tool_signatures) == 3

    # New fact established -> progress made!
    state_progress = {
        "case_revision": 1,
        "facts": ["fact-1", "fact-2"],
        "messages": [SimpleNamespace(tool_calls=[{"name": "grep", "args": {"pattern": "foo"}}])],
    }
    decision = control._evaluate_intra_execution_progress(state_progress)
    assert decision is None
    assert len(control._recent_tool_signatures) == 0
    assert control._consecutive_ineffective_calls == 0



def test_rule_set_preparation_restores_usage_across_fresh_instances(tmp_path) -> None:
    from rule_set_preparation.tools import RuleSetPreparationContext

    mock_api = MagicMock()
    # Instance 1: runs and records usage
    ctx1 = RuleSetPreparationContext(run_id="run-1", api=mock_api, source_root=tmp_path)
    ctx1.cumulative_usage.model_calls = 5
    ctx1.cumulative_usage.input_tokens = 120_000
    ctx1.cumulative_usage.output_tokens = 6_000
    ctx1.cumulative_usage.total_tokens = 126_000
    ctx1.persist_usage()

    # Verify receipt was written to work/receipts/usage.json
    usage_file = tmp_path / "work" / "receipts" / "usage.json"
    assert usage_file.exists()

    # Instance 2: completely new object for the SAME run (e.g. restart / takeover), restores from disk
    ctx2 = RuleSetPreparationContext(run_id="run-1", api=mock_api, source_root=tmp_path)
    assert ctx2.cumulative_usage.model_calls == 0  # before restore
    ctx2.restore_usage()
    assert ctx2.cumulative_usage.model_calls == 5
    assert ctx2.cumulative_usage.input_tokens == 120_000
    assert ctx2.cumulative_usage.output_tokens == 6_000
    assert ctx2.cumulative_usage.total_tokens == 126_000

    # Instance 3: foreign run_id must reject disk receipt mismatch to prevent cross-run pollution
    ctx_foreign = RuleSetPreparationContext(run_id="run-foreign", api=mock_api, source_root=tmp_path)
    ctx_foreign.restore_usage()
    assert ctx_foreign.cumulative_usage.model_calls == 0
    assert ctx_foreign.cumulative_usage.total_tokens == 0

    # Instance 4: adopts usage from API bundle matching runId
    ctx4 = RuleSetPreparationContext(run_id="run-4", api=mock_api, source_root=tmp_path)
    # Rejects mismatched runId
    ctx4.adopt_usage({
        "runId": "different-run",
        "modelCalls": 10,
        "inputTokens": 250_000,
        "outputTokens": 12_000,
        "totalTokens": 262_000,
    })
    assert ctx4.cumulative_usage.model_calls == 0

    # Accepts matching runId
    ctx4.adopt_usage({
        "runId": "run-4",
        "modelCalls": 10,
        "inputTokens": 250_000,
        "outputTokens": 12_000,
        "totalTokens": 262_000,
    })
    assert ctx4.cumulative_usage.model_calls == 10
    assert ctx4.cumulative_usage.total_tokens == 262_000


def test_rule_set_preparation_has_no_cumulative_output_quota_even_with_stale_env(monkeypatch) -> None:
    from middleware.agent_run_budget import AgentRunBudgetMiddleware
    from middleware.durable_budget_kernel import (
        RULE_SET_PREPARATION_SCOPE,
        resolve_workload_limits,
    )
    from middleware import usage_metering

    # Even if stale LCSP_RSP_MAX_OUTPUT_TOKENS is configured in environment, it has no effect
    monkeypatch.setenv("LCSP_RSP_MAX_OUTPUT_TOKENS", "100")
    limits = resolve_workload_limits(RULE_SET_PREPARATION_SCOPE)
    assert limits.max_output_tokens is None

    # Quotas resolved for RSP have output_tokens as None
    durable = WorkloadCumulativeUsage(model_calls=0, input_tokens=0, output_tokens=0, total_tokens=0)
    quotas = {
        "model_calls": limits.max_model_calls,
        "input_tokens": limits.max_input_tokens,
        "output_tokens": limits.max_output_tokens,
        "total_tokens": limits.max_total_tokens,
    }
    mw = AgentRunBudgetMiddleware(run_quotas=quotas, durable_usage=durable)

    req = SimpleNamespace(
        messages=[SimpleNamespace(content="Generate claims")],
        model=SimpleNamespace(profile={"max_output_tokens": 65536}),
    )
    # First call produces 500 output tokens (exceeding historical 100 limit)
    mw.wrap_model_call(
        req,
        lambda r: SimpleNamespace(
            result=[SimpleNamespace(content="Result 1", usage_metadata={"input_tokens": 500, "output_tokens": 500})],
        ),
    )
    assert durable.output_tokens == 500

    # Second call produces another 800 output tokens: NOT paused, continues unconstrained
    mw.wrap_model_call(
        req,
        lambda r: SimpleNamespace(
            result=[SimpleNamespace(content="Result 2", usage_metadata={"input_tokens": 500, "output_tokens": 800})],
        ),
    )
    assert durable.output_tokens == 1300
    assert durable.total_tokens == 2300

    # Silent 4096 fallback constant has been retired (ASM-USAGE-01)
    assert not hasattr(usage_metering, "DEFAULT_MAX_OUTPUT_TOKENS")


def test_unknown_usage_larger_than_hard_ceiling_fails_closed(monkeypatch) -> None:
    from middleware.agent_run_budget import AgentRunBudgetMiddleware
    from middleware.failure_policy import AgentRunBudgetExceeded
    from types import SimpleNamespace

    # Configure explicit hard ceiling on total tokens: 50,000 tokens
    quotas = {"model_calls": 10, "input_tokens": 100_000, "total_tokens": 50_000}
    mw = AgentRunBudgetMiddleware(run_quotas=quotas)

    # Model on a route with max_output_tokens = 65,536 (larger than 50,000 ceiling)
    model = SimpleNamespace(profile={"max_output_tokens": 65536})
    req = SimpleNamespace(messages=[SimpleNamespace(content="Analyze legal obligations")], model=model)

    # Must fail closed with TOKEN_LIMIT_EXCEEDED before dispatch because route exposure exceeds hard ceiling
    with pytest.raises(AgentRunBudgetExceeded) as exc_info:
        mw._bounded_request(req)
    assert exc_info.value.reason == "TOKEN_LIMIT_EXCEEDED"


def test_restart_with_in_flight_usage_retains_conservative_reservation(tmp_path) -> None:
    from middleware.agent_run_budget import AgentRunBudgetMiddleware
    from rule_set_preparation.tools import RuleSetPreparationContext

    mock_api = MagicMock()
    # Instance 1: prepares request and begins dispatch
    ctx1 = RuleSetPreparationContext(run_id="run-inflight", api=mock_api, source_root=tmp_path)
    quotas = {"model_calls": 10, "input_tokens": 50_000, "total_tokens": 60_000}
    mw1 = AgentRunBudgetMiddleware(
        run_quotas=quotas,
        durable_usage=ctx1.cumulative_usage,
        persist_callback=ctx1.persist_usage,
    )

    req = SimpleNamespace(
        messages=[SimpleNamespace(content="Long prompt input to verify reservation " * 50)],
        model=SimpleNamespace(profile={"max_output_tokens": 8192}),
    )
    # Bounded request is evaluated before dispatch: reserves in-flight input and updates disk receipt
    bounded_req = mw1._bounded_request(req)
    assert bounded_req is not None
    assert ctx1.cumulative_usage.model_calls == 1
    assert ctx1.cumulative_usage.input_tokens > 0

    # Simulate crash before provider responds (handler never returned, _settle_quota never ran)
    # Instance 2 resumes from disk receipt
    ctx2 = RuleSetPreparationContext(run_id="run-inflight", api=mock_api, source_root=tmp_path)
    ctx2.restore_usage()

    # The in-flight reservation must NOT be lost or reset to zero
    assert ctx2.cumulative_usage.model_calls == 1
    assert ctx2.cumulative_usage.input_tokens == ctx1.cumulative_usage.input_tokens
    assert ctx2.cumulative_usage.total_tokens == ctx1.cumulative_usage.total_tokens


def test_settle_quota_estimates_conservative_output_when_metadata_missing() -> None:
    from middleware.agent_run_budget import AgentRunBudgetMiddleware

    durable = WorkloadCumulativeUsage(model_calls=1, input_tokens=1000, output_tokens=0, total_tokens=1000)
    quotas = {"model_calls": 10, "input_tokens": 100_000, "total_tokens": 150_000}
    mw = AgentRunBudgetMiddleware(run_quotas=quotas, durable_usage=durable)

    req = SimpleNamespace(
        messages=[SimpleNamespace(content="Analyze legal sources")],
        model=SimpleNamespace(profile={"max_output_tokens": 8192}),
    )
    # Response with NO usage_metadata
    resp_no_metadata = SimpleNamespace(
        result=[SimpleNamespace(content="Here is a detailed legal analysis with fifty characters!")],
    )

    mw._settle_quota(req, resp_no_metadata)
    # Output tokens must NOT be zero
    assert mw.quota_output_tokens > 0
    assert durable.output_tokens > 0
    assert durable.total_tokens == durable.input_tokens + durable.output_tokens


def test_rule_set_preparation_restores_usage_with_unmeasured_tokens_fallback() -> None:
    from rule_set_preparation.tools import RuleSetPreparationContext

    mock_api = MagicMock()
    ctx = RuleSetPreparationContext(run_id="run-unmeasured", api=mock_api)
    # Bundle reports 3 model calls with unmeasuredModelCalls=3 but 0 measured total tokens
    ctx.restore_usage({"modelCalls": 3, "totalTokens": 0, "unmeasuredModelCalls": 3})

    assert ctx.cumulative_usage.model_calls == 3
    # Authoritative measured tokens remain faithfully 0 without arbitrary static inflation
    assert ctx.cumulative_usage.input_tokens == 0
    assert ctx.cumulative_usage.output_tokens == 0
    assert ctx.cumulative_usage.total_tokens == 0
    # Unmeasured attempts are faithfully tracked as telemetry
    assert ctx.cumulative_usage.unmeasured_model_calls == 3


def test_middleware_preserves_cumulative_counters_across_restarts() -> None:
    from middleware.agent_run_budget import AgentRunBudgetMiddleware

    # Worker 1 runs and exhausts part of the budget
    durable1 = WorkloadCumulativeUsage()
    quotas = {"model_calls": 5, "total_tokens": 10_000}
    mw1 = AgentRunBudgetMiddleware(run_quotas=quotas, durable_usage=durable1)

    req1 = SimpleNamespace(
        messages=[SimpleNamespace(content="Step 1")],
        model=SimpleNamespace(profile={"max_output_tokens": 4096}),
    )
    mw1.wrap_model_call(
        req1,
        lambda r: SimpleNamespace(
            result=[SimpleNamespace(content="Done step 1", usage_metadata={"input_tokens": 2000, "output_tokens": 500})],
        ),
    )
    assert durable1.model_calls == 1
    assert durable1.total_tokens == 2500

    # Worker 2: Fresh instance simulating worker crash / resume with restored durable_usage
    durable2 = WorkloadCumulativeUsage(
        model_calls=durable1.model_calls,
        input_tokens=durable1.input_tokens,
        output_tokens=durable1.output_tokens,
        total_tokens=durable1.total_tokens,
    )
    mw2 = AgentRunBudgetMiddleware(run_quotas=quotas, durable_usage=durable2)

    assert mw2.quota_calls == 1
    assert mw2.quota_total_tokens == 2500

    # Execute step 2 on new instance
    req2 = SimpleNamespace(
        messages=[SimpleNamespace(content="Step 2")],
        model=SimpleNamespace(profile={"max_output_tokens": 4096}),
    )
    mw2.wrap_model_call(
        req2,
        lambda r: SimpleNamespace(
            result=[SimpleNamespace(content="Done step 2", usage_metadata={"input_tokens": 3000, "output_tokens": 800})],
        ),
    )

    # Cumulative total must reflect both steps
    assert durable2.model_calls == 2
    assert durable2.input_tokens == 5000
    assert durable2.output_tokens == 1300
    assert durable2.total_tokens == 6300


def test_input_prompt_much_larger_than_4096_tokens_accurately_accounted() -> None:
    """Verifies that large prompts (e.g. 35,000 tokens) are reserved at full size, not truncated to 4096."""
    from middleware.agent_run_budget import AgentRunBudgetMiddleware

    durable = WorkloadCumulativeUsage()
    quotas = {"model_calls": 5, "input_tokens": 100_000, "total_tokens": 150_000}
    mw = AgentRunBudgetMiddleware(run_quotas=quotas, durable_usage=durable)

    # Prompt with ~35,000 tokens (approx 140,000 chars)
    large_text = "Nghị định 13/2023/NĐ-CP về bảo vệ dữ liệu cá nhân " * 2800
    req = SimpleNamespace(
        messages=[SimpleNamespace(content=large_text)],
        model=SimpleNamespace(profile={"max_output_tokens": 4096}),
    )

    bounded = mw._bounded_request(req)
    assert bounded is not None
    # Reserved input must accurately reflect the large prompt (> 20,000 tokens), not 4096
    assert durable.input_tokens > 20_000
    assert durable.output_tokens == 4096

    # Response reports actual measured tokens
    resp = SimpleNamespace(
        result=[SimpleNamespace(
            content="Summary",
            usage_metadata={"input_tokens": 34850, "output_tokens": 820},
        )],
    )
    mw._settle_quota(req, resp)
    assert durable.input_tokens == 34850
    assert durable.output_tokens == 820
    assert durable.total_tokens == 35670


def test_route_output_caps_of_32768_and_65536_applied_as_exposure() -> None:
    """Verifies that route-specific output caps (32k, 65k) are reserved as physical exposure."""
    from middleware.agent_run_budget import AgentRunBudgetMiddleware
    from middleware.failure_policy import AgentRunBudgetExceeded

    # Route 1: Assessment / Mercury-3 with 32,768 output tokens
    # Hard ceiling: 30,000 tokens. Total exposure = prompt (100) + out_cap (32,768) = 32,868 > 30,000
    mw_32k = AgentRunBudgetMiddleware(
        run_quotas={"model_calls": 5, "total_tokens": 30_000},
        durable_usage=WorkloadCumulativeUsage(),
    )
    req_32k = SimpleNamespace(
        messages=[SimpleNamespace(content="Audit checklist")],
        model=SimpleNamespace(profile={"max_output_tokens": 32768}),
    )
    with pytest.raises(AgentRunBudgetExceeded) as exc_32k:
        mw_32k._bounded_request(req_32k)
    assert exc_32k.value.reason == "TOKEN_LIMIT_EXCEEDED"

    # Route 2: Preparation / Inception with 65,536 output tokens
    # Hard ceiling: 60,000 tokens. Total exposure = prompt (100) + out_cap (65,536) = 65,636 > 60,000
    mw_65k = AgentRunBudgetMiddleware(
        run_quotas={"model_calls": 5, "total_tokens": 60_000},
        durable_usage=WorkloadCumulativeUsage(),
    )
    req_65k = SimpleNamespace(
        messages=[SimpleNamespace(content="Rule set authoring")],
        model=SimpleNamespace(profile={"max_output_tokens": 65536}),
    )
    with pytest.raises(AgentRunBudgetExceeded) as exc_65k:
        mw_65k._bounded_request(req_65k)
    assert exc_65k.value.reason == "TOKEN_LIMIT_EXCEEDED"

    # Route 2 under sufficient ceiling (80,000 tokens) admits successfully and reserves full 65,536
    mw_admitted = AgentRunBudgetMiddleware(
        run_quotas={"model_calls": 5, "total_tokens": 80_000},
        durable_usage=WorkloadCumulativeUsage(),
    )
    admitted = mw_admitted._bounded_request(req_65k)
    assert admitted is not None
    assert mw_admitted.durable_usage.output_tokens == 65536


def test_concurrent_threads_competing_for_final_reservation() -> None:
    """Two concurrent threads attempting the final reservation under a hard ceiling."""
    import concurrent.futures
    from middleware.agent_run_budget import AgentRunBudgetMiddleware
    from middleware.failure_policy import AgentRunBudgetExceeded

    durable = WorkloadCumulativeUsage()
    # Total ceiling only allows 1 request of ~5,000 tokens (out_cap 4096 + prompt)
    quotas = {"model_calls": 10, "total_tokens": 6_000}
    mw = AgentRunBudgetMiddleware(run_quotas=quotas, durable_usage=durable)

    req1 = SimpleNamespace(messages=[SimpleNamespace(content="Thread 1")], model=SimpleNamespace(profile={"max_output_tokens": 4096}))
    req2 = SimpleNamespace(messages=[SimpleNamespace(content="Thread 2")], model=SimpleNamespace(profile={"max_output_tokens": 4096}))

    successes = 0
    denials = 0

    def attempt(req):
        nonlocal successes, denials
        try:
            mw._bounded_request(req)
            successes += 1
        except AgentRunBudgetExceeded:
            denials += 1

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
        f1 = executor.submit(attempt, req1)
        f2 = executor.submit(attempt, req2)
        concurrent.futures.wait([f1, f2])

    # Exactly one thread is admitted, and the second is rejected atomically
    assert successes == 1
    assert denials == 1
    assert durable.model_calls == 1





