"""RED acceptance tests for moving attempt telemetry off worker SQLite."""

from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import pytest
from langchain_core.exceptions import ModelError

from middleware.usage_metering import AgentRunState, UsageMeteringMiddleware
from legacy_sqlite import usage_recovery


def test_cold_runtime_import_does_not_load_legacy_sqlite_telemetry():
    # Why: Every worker imports metering, but production API telemetry has no need to load the SQLite journal.
    # How: Inspect a fresh interpreter after importing the governed middleware without running a model.
    # Invariant: The legacy adapter remains available to explicitly injected tests only.
    result = subprocess.run(
        [sys.executable, "-c", "import sys; import middleware.usage_metering; "
         "assert 'legacy_sqlite.usage_recovery' not in sys.modules"],
        cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, check=False,
    )
    assert result.returncode == 0, result.stderr


class RecordingClient:
    def __init__(self, error=None):
        self.error = error
        self.payloads = []

    def post_settled_usage(self, payload):
        self.payloads.append(payload)
        if self.error is not None:
            raise self.error
        return {"accepted": True}


def test_attempt_telemetry_is_acknowledged_by_api_without_worker_sqlite(tmp_path, monkeypatch):
    # Why: A replacement worker cannot drain a callback that exists only in the old container.
    # How: Require the server callback to acknowledge STARTED before this method returns.
    # Invariant: No local SQLite journal is opened on the API-backed path.
    journal = tmp_path / "usage.sqlite3"
    monkeypatch.setenv("USAGE_RECOVERY_STORE_PATH", str(journal))
    monkeypatch.setenv("USAGE_TELEMETRY_BACKEND", "API")
    client = RecordingClient()
    state = AgentRunState(run_id="run-1", assessment_id="assessment-1", agent_role="planner", api_client=client)
    state.record_attempt(SimpleNamespace(provider="openai", model_name="gpt-test"), "inv-1", "STARTED")
    assert len(client.payloads) == 1
    assert client.payloads[0].attemptStatus == "STARTED"
    assert not Path(journal).exists()


def test_attempt_telemetry_ignores_legacy_sqlite_switch_without_explicit_store(tmp_path, monkeypatch):
    # Why: A stale environment variable cannot make a new worker write its only attempt record locally.
    # How: Select the old backend while leaving the local test adapter uninjected.
    # Invariant: The NestJS ACK precedes dispatch and no SQLite journal is created.
    journal = tmp_path / "forbidden.sqlite3"
    monkeypatch.setenv("USAGE_RECOVERY_STORE_PATH", str(journal))
    monkeypatch.setenv("USAGE_TELEMETRY_BACKEND", "SQLITE")
    client = RecordingClient()
    state = AgentRunState(run_id="run-1", assessment_id="assessment-1", agent_role="planner", api_client=client)
    state.record_attempt(SimpleNamespace(provider="openai", model_name="gpt-test"), "inv-1", "STARTED")
    assert len(client.payloads) == 1
    assert not journal.exists()


def test_null_injected_telemetry_store_does_not_open_default_sqlite_path(tmp_path, monkeypatch):
    # Why: A caller may leave a legacy store attribute set to None during worker setup.
    # How: Require a typed failure without falling back to the environment's SQLite path.
    # Invariant: Only a concrete, explicitly supplied test path may use the legacy journal.
    journal = tmp_path / "forbidden.sqlite3"
    monkeypatch.setenv("USAGE_RECOVERY_STORE_PATH", str(journal))
    state = AgentRunState(run_id="run-1", assessment_id="assessment-1", agent_role="planner", api_client=RecordingClient())
    state.store = None
    with pytest.raises(ModelError, match="Durable usage commit failed"):
        state.record_attempt(SimpleNamespace(provider="openai", model_name="gpt-test"), "inv-1", "STARTED")
    assert not journal.exists()


def test_attempt_telemetry_api_failure_stops_before_dispatch_and_creates_no_sqlite(tmp_path, monkeypatch):
    # Why: A failed ACK must never be treated as a durable pre-dispatch attempt.
    # How: Propagate a typed metering failure instead of falling back to SQLite.
    # Invariant: Provider dispatch is the caller's next step and must not be reached.
    journal = tmp_path / "usage.sqlite3"
    monkeypatch.setenv("USAGE_RECOVERY_STORE_PATH", str(journal))
    monkeypatch.setenv("USAGE_TELEMETRY_BACKEND", "API")
    state = AgentRunState(run_id="run-1", assessment_id="assessment-1", agent_role="planner", api_client=RecordingClient(RuntimeError("api down")))
    with pytest.raises(ModelError, match="Durable usage commit failed"):
        state.record_attempt(SimpleNamespace(provider="openai", model_name="gpt-test"), "inv-1", "STARTED")
    assert not journal.exists()


def test_api_telemetry_mode_does_not_start_legacy_sqlite_drainer(tmp_path, monkeypatch):
    # Why: A background drainer can recreate the SQLite journal even when model calls use NestJS.
    # How: Watch thread creation while startup requests recovery in API mode.
    # Invariant: Production startup must not open a local telemetry journal.
    monkeypatch.setenv("USAGE_TELEMETRY_BACKEND", "API")
    started = []
    monkeypatch.setattr(usage_recovery.threading, "Thread", lambda **kwargs: started.append(kwargs))
    usage_recovery.start_background_worker(tmp_path / "usage.sqlite3", RecordingClient())
    assert started == []


def test_api_outage_after_provider_response_stops_before_settlement_without_redispatch(tmp_path, monkeypatch):
    # Why: If NestJS cannot accept the paid answer, a replacement worker cannot recover it from RAM.
    # How: Simulate the response-store API failing after one provider result, before settlement.
    # Invariant: The call remains unresolved, with zero terminal settlement and no local SQLite fallback.
    journal = tmp_path / "usage.sqlite3"
    monkeypatch.setenv("USAGE_TELEMETRY_BACKEND", "API")
    monkeypatch.setenv("USAGE_RECOVERY_STORE_PATH", str(journal))

    class OfflineResponseStore:
        def record_model_response(self, *_args):
            raise ConnectionError("nestjs unavailable")

    class SettlementSpy:
        def __init__(self):
            self.calls = []

        def settle_invocation_usage(self, payload):
            self.calls.append(payload)
            return {"settled": True, "slotReleased": True}

    client = SettlementSpy()
    middleware = UsageMeteringMiddleware(recovery_store=OfflineResponseStore())
    model = SimpleNamespace(provider="openai", protocol="openai", model_name="gpt-test")
    request = SimpleNamespace(model=model, run_id="run-1", logical_operation_id="step-1")
    admission = {"admissionId": "adm-1", "invocationId": "inv-1",
                 "_prepared_request": request, "_api_client": client}
    monkeypatch.setattr(middleware, "_prepare", lambda incoming: (incoming, model))
    monkeypatch.setattr(middleware, "_execute_server_admission", lambda _request, _model: admission)
    provider_calls = []

    with pytest.raises(ConnectionError, match="nestjs unavailable"):
        middleware.wrap_model_call(
            request,
            lambda _request: (provider_calls.append("called"), SimpleNamespace(
                content="paid answer",
                usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
                response_metadata={"id": "resp-1"},
            ))[1],
        )
    assert provider_calls == ["called"]
    assert client.calls == []
    assert not journal.exists()
