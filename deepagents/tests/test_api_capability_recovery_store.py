"""Contract tests for recovery through NestJS rather than a worker-local SQLite file."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from middleware.envelope_encryption import WorkerEnvelopeKeyring
from middleware.api_capability_recovery import ApiCapabilityRecoveryStore


class MemoryRecoveryApi:
    """Minimal API fake that retains only ciphertext and immutable identities."""

    def __init__(self) -> None:
        self.rows: dict[tuple[str, str], dict] = {}
        self.calls: list[tuple[str, dict]] = []
        self.causation: set[tuple[str, str, str]] = set()

    def recovery_operation(self, payload: dict) -> dict:
        self.calls.append((payload["operation"], payload))
        key = (payload.get("admissionId", ""), payload["kind"])
        operation = payload["operation"]
        if operation == "PUT_CAUSATION":
            self.causation.update((payload["runId"], tool_id, payload["invocationId"]) for tool_id in payload["toolCallIds"])
            return {"stored": True}
        if operation == "FIND_CAUSATION":
            origins = {invocation for run, tool, invocation in self.causation
                       if run == payload["runId"] and tool == payload["toolCallId"]}
            return {"invocationId": next(iter(origins)) if len(origins) == 1 else None}
        if operation == "PUT":
            self.rows[key] = {**payload, "version": self.rows.get(key, {}).get("version", 0) + 1,
                              "terminalAck": False}
            return {"stored": True}
        if operation == "REPLACE_PENDING":
            row = self.rows[key]
            assert row["version"] == payload["expectedVersion"] and row["terminalAck"] is False
            row["ciphertext"] = payload["ciphertext"]
            row["version"] += 1
            return {"stored": True}
        if operation == "GET":
            return {"record": self.rows.get(key)}
        if operation == "LIST":
            return {"records": [row for row in self.rows.values() if row["kind"] == payload["kind"] and
                    all(row.get(field) == payload[field] for field in ("admissionId", "invocationId", "runId", "stepId", "terminalAck") if field in payload)]}
        if operation == "DELETE":
            self.rows.pop(key, None)
            return {"deleted": True}
        if operation == "MARK_TERMINAL":
            self.rows[key]["terminalAck"] = True
            self.rows[key]["version"] += 1
            return {"marked": True}
        raise AssertionError(operation)

    def settle_invocation_usage(self, payload: dict) -> dict:
        self.calls.append(("SETTLE", payload))
        # Exercise retries only when the fake billing authority returns the same terminal receipt as production.
        if payload.get("providerCompletionState") == "FAILED" and payload.get("finishReason") in {
            "QUOTA_EXCEEDED", "CREDENTIAL_REJECTED", "MODEL_UNAVAILABLE", "RATE_LIMITED", "FIRST_OUTPUT_TIMEOUT",
        }:
            return {"settled": False, "state": "CONFIRMED_NO_USAGE", "slotReleased": True, "debitMode": "SHADOW"}
        return {"settled": True, "slotReleased": True, "debitMode": "SHADOW"}


def test_api_recovery_store_persists_encrypted_capability_before_consume_without_sqlite(tmp_path):
    # Why: Crash recovery must survive worker replacement without a worker-local database.
    # How: The API fake receives only ciphertext, then a new store instance decrypts it.
    # Invariant: The capability token never appears in the HTTP payload or a local file.
    client = MemoryRecoveryApi()
    keyring = WorkerEnvelopeKeyring("v1", b"a" * 32)
    store = ApiCapabilityRecoveryStore(client, keyring)
    admission = {
        "admissionId": "adm-1", "invocationId": "inv-1", "runId": "run-1",
        "capabilityToken": "secret-token-12345678901234567890123456789012",
    }
    store.record_in_flight_admission(admission)
    assert "secret-token" not in str(client.calls)
    assert list(tmp_path.iterdir()) == []
    restarted = ApiCapabilityRecoveryStore(client, keyring)
    assert restarted.get_in_flight_admission("adm-1") == admission
    assert restarted.list_all_admission_ids() == ["adm-1"]


def test_runtime_recovery_module_has_no_sqlite_adapter():
    # Why: Every new worker imports recovery at startup and must not carry the retired local store.
    # How: Require the runtime module to expose only recovery orchestration, not SQLite persistence.
    # Invariant: Isolated legacy tests may import a separate adapter explicitly.
    import middleware.capability_recovery as runtime_recovery

    assert "sqlite3" not in vars(runtime_recovery)
    assert "CapabilityRecoveryStore" not in vars(runtime_recovery)


def test_api_recovery_store_keeps_paid_answer_until_terminal_checkpoint_ack():
    # Why: A replacement worker must replay the original paid answer without provider redispatch.
    # How: Recover by run and step only after server terminal acknowledgement.
    # Invariant: Pending and expired ciphertext are never exposed for graph replay.
    client = MemoryRecoveryApi()
    store = ApiCapabilityRecoveryStore(client, WorkerEnvelopeKeyring("v1", b"a" * 32))
    store.record_model_response(
        "adm-1", "inv-1", "run-1", "step-1", {"result": "paid-answer"},
        datetime.now(timezone.utc) + timedelta(hours=1),
    )
    assert store.get_terminal_model_response_record("run-1", "step-1") is None
    store.update_model_response_before_terminal("adm-1", "inv-1", "run-1", "step-1",
                                               {"result": "paid-answer", "paymentRequired": True})
    store.mark_model_response_terminal("adm-1")
    assert store.get_terminal_model_response_record("run-1", "step-1") == {
        "admissionId": "adm-1", "invocationId": "inv-1",
        "response": {"result": "paid-answer", "paymentRequired": True},
    }
    store.delete_model_response("adm-1")
    assert store.get_terminal_model_response_record("run-1", "step-1") is None


def test_api_recovery_store_keeps_physical_tool_causation_unambiguous():
    # Why: Moving the response journal cannot silently drop the evaluator's physical origin evidence.
    # How: Two invocations may emit the same provider tool ID; only a unique origin is returned.
    # Invariant: Ambiguous origin remains NOT_EVALUATED instead of inventing DOMAIN_REJECTED.
    from langchain_core.messages import AIMessage

    client = MemoryRecoveryApi()
    store = ApiCapabilityRecoveryStore(client, WorkerEnvelopeKeyring("v1", b"a" * 32))
    response = AIMessage(content="", tool_calls=[{"id": "tool-1", "name": "rule", "args": {}}])
    for number in (1, 2):
        store.record_in_flight_admission({
            "admissionId": f"adm-{number}", "invocationId": f"inv-{number}",
            "runId": "run-1", "capabilityToken": "secret-token-12345678901234567890123456789012",
        })
    assert store.record_physical_tool_call_causation("run-1", "inv-1", response) == 1
    assert store.find_physical_invocation_for_tool_call("run-1", "tool-1") == "inv-1"
    store.record_physical_tool_call_causation("run-1", "inv-2", response)
    assert store.find_physical_invocation_for_tool_call("run-1", "tool-1") is None


def test_output_causation_requires_server_capable_store_instead_of_sqlite_fallback(monkeypatch, tmp_path):
    # Why: A partially configured recovery adapter must not restore local causation authority.
    # How: Give the middleware an adapter without the API causation method and require a typed failure.
    # Invariant: No SQLite file is created and no physical invocation origin is fabricated.
    import pytest
    from langchain_core.messages import AIMessage
    from middleware.failure_policy import PaidAdmissionError
    from middleware.usage_metering import UsageMeteringMiddleware

    class IncompleteStore:
        db_path = tmp_path / "forbidden.db"

    middleware = object.__new__(UsageMeteringMiddleware)
    monkeypatch.setattr(middleware, "_get_recovery_store", lambda: IncompleteStore())
    monkeypatch.setattr(middleware, "_response_recovery_identity", lambda _request: ("run-1", "step-1"))
    response = AIMessage(content="", tool_calls=[{"id": "tool-1", "name": "rule", "args": {}}])
    with pytest.raises(PaidAdmissionError, match="CAPABILITY_RECOVERY_STORE_UNAVAILABLE"):
        middleware._persist_output_causation(object(), "inv-1", response)
    assert not (tmp_path / "forbidden.db").exists()


def test_rule_authoring_rejection_resolves_causation_through_api(monkeypatch):
    # Why: Downstream evaluators must not reopen a worker-local SQLite file after recovery migration.
    # How: Resolve the physical ID through the same internal API client.
    # Invariant: A missing or ambiguous origin leaves the verdict unassigned.
    from rule_set_preparation.claim_inventory import attach_physical_invocation_to_rejection
    from tools.common.capabilities.platform import api_client as client_module

    client = MemoryRecoveryApi()
    client.causation.add(("run-1", "tool-1", "inv-1"))
    monkeypatch.setenv("WORKER_RECOVERY_BACKEND", "API")
    monkeypatch.setenv("LCSP_API_BASE_URL", "http://127.0.0.1:3000")
    monkeypatch.setenv("LCSP_WORKER_API_KEY", "test-worker-key")
    monkeypatch.setattr(client_module, "WorkerApiClient", lambda *_: client)
    result = attach_physical_invocation_to_rejection("run-1", {"toolCallId": "tool-1"})
    assert result["physicalInvocationId"] == "inv-1"


def test_rule_authoring_rejection_ignores_legacy_sqlite_switch(monkeypatch):
    # Why: A stale worker environment must not grant verdict authority from container-local causation.
    # How: Set the old SQLite switch while providing only the server-owned causation result.
    # Invariant: A replacement worker uses NestJS even when no local database exists.
    from rule_set_preparation.claim_inventory import attach_physical_invocation_to_rejection
    from tools.common.capabilities.platform import api_client as client_module

    client = MemoryRecoveryApi()
    client.causation.add(("run-1", "tool-1", "inv-1"))
    monkeypatch.setenv("WORKER_RECOVERY_BACKEND", "SQLITE")
    monkeypatch.setenv("LCSP_API_BASE_URL", "http://127.0.0.1:3000")
    monkeypatch.setenv("LCSP_WORKER_API_KEY", "test-worker-key")
    monkeypatch.setattr(client_module, "WorkerApiClient", lambda *_: client)
    result = attach_physical_invocation_to_rejection("run-1", {"toolCallId": "tool-1"})
    assert result["physicalInvocationId"] == "inv-1"


def test_api_startup_recovery_settles_saved_usage_without_local_db_or_provider_dispatch(tmp_path):
    # Why: A new worker must finish a paid call using server-held ciphertext after the old host disappears.
    # How: Inject the API store into the existing sweeper and verify terminal settlement and answer replay.
    # Invariant: No local SQLite path is opened and no model/provider callback is available to redispatch.
    from middleware.capability_recovery import recover_in_flight_capabilities

    client = MemoryRecoveryApi()
    keyring = WorkerEnvelopeKeyring("v1", b"a" * 32)
    store = ApiCapabilityRecoveryStore(client, keyring)
    store.record_in_flight_admission({
        "admissionId": "adm-1", "invocationId": "inv-1", "runId": "run-1",
        "capabilityToken": "secret-token-12345678901234567890123456789012",
    })
    store.record_model_response("adm-1", "inv-1", "run-1", "step-1", {"result": "paid-answer"},
                                datetime.now(timezone.utc) + timedelta(hours=1))
    store.record_usage_evidence("inv-1", {"inputTokens": 2, "outputTokens": 3, "totalTokens": 5, "finishReason": "length"})
    results = recover_in_flight_capabilities(tmp_path / "must-not-exist.db", keyring, client, store)
    assert results == [{"settled": True, "slotReleased": True, "debitMode": "SHADOW"}]
    assert store.list_all_admission_ids() == []
    assert store.get_terminal_model_response_record("run-1", "step-1")["response"] == {"result": "paid-answer"}
    assert not (tmp_path / "must-not-exist.db").exists()
    assert [name for name, _ in client.calls if name == "SETTLE"] == ["SETTLE"]


    assert next(payload for name, payload in client.calls if name == "SETTLE")["finishReason"] == "length"

def test_startup_sweep_uses_api_even_with_legacy_sqlite_switch(tmp_path, monkeypatch):
    # Why: A stale backend variable must not divert crash recovery to a container-local file.
    # How: Seed encrypted material in the API fake, select the old switch, then run the startup entry point.
    # Invariant: Startup settles server-held evidence and does not create the supplied SQLite path.
    from middleware.capability_recovery import sweep_and_recover_capabilities_on_startup

    client = MemoryRecoveryApi()
    keyring = WorkerEnvelopeKeyring("v1", b"a" * 32)
    store = ApiCapabilityRecoveryStore(client, keyring)
    store.record_in_flight_admission({
        "admissionId": "adm-legacy-switch", "invocationId": "inv-legacy-switch", "runId": "run-legacy-switch",
        "capabilityToken": "secret-token-12345678901234567890123456789012",
    })
    store.record_usage_evidence("inv-legacy-switch", {"inputTokens": 2, "outputTokens": 3, "totalTokens": 5})
    local_path = tmp_path / "forbidden.db"
    monkeypatch.setenv("WORKER_RECOVERY_BACKEND", "SQLITE")
    result = sweep_and_recover_capabilities_on_startup(client, local_path, keyring)
    assert result == [{"settled": True, "slotReleased": True, "debitMode": "SHADOW"}]
    assert not local_path.exists()


def test_direct_recovery_requires_explicit_store_instead_of_opening_sqlite(tmp_path):
    # Why: An accidental direct sweeper call must not create a second worker-local authority.
    # How: Omit the store and point at a nonexistent path; require fail-closed before any file is created.
    # Invariant: Production startup supplies the API store and legacy tests inject their local adapter.
    import pytest
    from middleware.capability_recovery import recover_in_flight_capabilities

    local_path = tmp_path / "forbidden.db"
    with pytest.raises(RuntimeError, match="explicit recovery store"):
        recover_in_flight_capabilities(local_path, WorkerEnvelopeKeyring("v1", b"a" * 32), MemoryRecoveryApi())
    assert not local_path.exists()


def test_checkpoint_ack_uses_api_even_with_legacy_sqlite_switch(tmp_path, monkeypatch):
    # Why: A replacement worker's checkpoint must erase server ciphertext without depending on a local file.
    # How: Checkpoint the exact paid message while a stale SQLite switch points at a nonexistent path.
    # Invariant: Only the matching terminal response is deleted through the authenticated API store.
    from langchain_core.messages import AIMessage, message_to_dict
    from tools.common.capabilities.agent_runtime.root_capacity import MeasuredPostgresSaver
    from tools.common.capabilities.platform import api_client as client_module

    client = MemoryRecoveryApi()
    monkeypatch.setenv("WORKER_ENVELOPE_ENCRYPTION_KEY", "61" * 32)
    monkeypatch.setenv("WORKER_RECOVERY_BACKEND", "SQLITE")
    monkeypatch.setenv("WORKER_RECOVERY_DB_PATH", str(tmp_path / "must-not-exist.db"))
    monkeypatch.setenv("LCSP_API_BASE_URL", "http://127.0.0.1:3000")
    monkeypatch.setenv("LCSP_WORKER_API_KEY", "test-worker-key")
    monkeypatch.setattr(client_module, "WorkerApiClient", lambda *_: client)
    store = ApiCapabilityRecoveryStore(client, WorkerEnvelopeKeyring.from_env())
    message = AIMessage(content="paid", response_metadata={"_lcsp_physical_invocation_id": "inv-1"})
    store.record_model_response(
        "adm-1", "inv-1", "run-1", "graph-task:task-1",
        {"result": [message_to_dict(message)], "structured_response": None},
        datetime.now(timezone.utc) + timedelta(hours=1),
    )
    store.mark_model_response_terminal("adm-1")
    MeasuredPostgresSaver._delete_checkpointed_model_response(
        {"metadata": {"assessment_root_execution_id": "run-1"}},
        [("messages", [message])], "task-1", "~__pregel_pull, model",
    )
    assert store.get_terminal_model_response_record("run-1", "graph-task:task-1") is None
    assert not (tmp_path / "must-not-exist.db").exists()


def test_middleware_uses_api_store_by_default_without_opening_worker_db(monkeypatch, tmp_path):
    # Why: The production factory must select the server journal, not merely expose an unused adapter.
    # How: Configure internal API credentials and inspect the lazy store chosen by the middleware.
    # Invariant: A legacy recovery path does not create a SQLite file in API mode.
    from middleware.usage_metering import UsageMeteringMiddleware

    db_path = tmp_path / "forbidden.db"
    monkeypatch.setenv("WORKER_RECOVERY_BACKEND", "API")
    monkeypatch.setenv("WORKER_RECOVERY_DB_PATH", str(db_path))
    monkeypatch.setenv("LCSP_API_BASE_URL", "http://127.0.0.1:3000")
    monkeypatch.setenv("LCSP_WORKER_API_KEY", "test-worker-key")
    assert isinstance(UsageMeteringMiddleware()._get_recovery_store(), ApiCapabilityRecoveryStore)
    assert not db_path.exists()


def test_middleware_ignores_legacy_sqlite_switch_for_recovery_store(monkeypatch, tmp_path):
    # Why: Standalone governed runners must not bypass the server artifact store through a stale switch.
    # How: Set the former SQLite mode with valid API credentials and inspect the factory result.
    # Invariant: No worker-local recovery file is created before a paid call.
    from middleware.usage_metering import UsageMeteringMiddleware

    db_path = tmp_path / "forbidden.db"
    monkeypatch.setenv("WORKER_RECOVERY_BACKEND", "SQLITE")
    monkeypatch.setenv("WORKER_RECOVERY_DB_PATH", str(db_path))
    monkeypatch.setenv("LCSP_API_BASE_URL", "http://127.0.0.1:3000")
    monkeypatch.setenv("LCSP_WORKER_API_KEY", "test-worker-key")
    store = UsageMeteringMiddleware()._get_recovery_store()
    assert isinstance(store, ApiCapabilityRecoveryStore)
    assert not db_path.exists()


def test_api_recovery_replays_completed_missing_usage_without_sqlite_or_invented_tokens(tmp_path):
    # Completion is independent from financial evidence: a replacement worker restores the saved answer only.
    from middleware.capability_recovery import recover_in_flight_capabilities

    class PendingUsageApi(MemoryRecoveryApi):
        def settle_invocation_usage(self, payload):
            self.calls.append(("SETTLE", payload))
            assert payload["providerCompletionState"] == "COMPLETED"
            assert payload["finishReason"] == "max_tokens"
            assert "inputTokens" not in payload and "outputTokens" not in payload
            return {"settled": False, "state": "USAGE_PENDING", "slotReleased": True}

    client = PendingUsageApi()
    keyring = WorkerEnvelopeKeyring("v1", b"a" * 32)
    store = ApiCapabilityRecoveryStore(client, keyring)
    store.record_in_flight_admission({"admissionId": "adm-1", "invocationId": "inv-1", "runId": "run-1", "capabilityToken": "secret-token-12345678901234567890123456789012"})
    store.record_model_response("adm-1", "inv-1", "run-1", "step-1", {"result": "existing-answer"}, datetime.now(timezone.utc) + timedelta(hours=1))
    store.record_usage_evidence("inv-1", {"providerCompletionState": "COMPLETED", "finishReason": "max_tokens"})
    restarted = ApiCapabilityRecoveryStore(client, keyring)
    results = recover_in_flight_capabilities(tmp_path / "never-created.db", keyring, client, restarted)
    assert results == [{"settled": False, "state": "USAGE_PENDING", "slotReleased": True}]
    assert restarted.list_all_admission_ids() == []
    assert restarted.get_terminal_model_response_record("run-1", "step-1")["response"] == {"result": "existing-answer"}
    assert list(tmp_path.iterdir()) == []
    assert [name for name, _ in client.calls if name == "SETTLE"] == ["SETTLE"]
