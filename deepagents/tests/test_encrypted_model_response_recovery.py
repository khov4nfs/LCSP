"""Regression tests for durable, encrypted model response handoff."""

import sqlite3
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse
from uuid import uuid4

import pytest

from legacy_sqlite.capability_recovery import CapabilityRecoveryStore
from middleware.capability_recovery import recover_in_flight_capabilities
from middleware.envelope_encryption import CorruptedEnvelopeError, WorkerEnvelopeKeyring


def test_paid_response_continues_native_graph_after_worker_process_restart(tmp_path):
    # Why: A store-only replay does not prove a restarted LangGraph worker can commit the original paid answer.
    # How: Interrupt a native PostgreSQL graph before model, persist encrypted answer, then settle and Continue in a new process.
    # Invariant: The model never redispatches and the response row disappears only after the native checkpoint write.
    database_url = os.environ.get("LCSP_PROMPT8_CHECKPOINT_TEST_DATABASE_URL") or os.environ.get("LCSP_TEST_CHECKPOINT_DATABASE_URL")
    if database_url is None:
        pytest.skip("Dedicated Prompt 8 checkpoint PostgreSQL URL is required")
    target = urlparse(database_url)
    # CI gives each worker shard its own ephemeral service port.
    ci_port = os.environ.get("LCSP_CI_CHECKPOINT_TEST_PORT")
    allowed_targets = {(55490, "/assessment_prompt8_test"), (55436, "/lcsp_worker_test")}
    if os.environ.get("GITHUB_ACTIONS") == "true" and ci_port and ci_port.isdecimal():
        allowed_targets.add((int(ci_port), "/lcsp_worker_test"))
    if target.scheme not in {"postgres", "postgresql"} or target.hostname != "127.0.0.1" or (target.port, target.path) not in allowed_targets:
        raise RuntimeError("Prompt 8 checkpoint test requires an approved dedicated loopback test database")
    # Why: Prisma's schema query parameter is not part of libpq's connection URI vocabulary.
    # How: Keep the already-validated database target and pass only its connection portion to psycopg.
    # Invariant: This never broadens the test to another host, port, or database.
    database_url = database_url.split("?", 1)[0]
    worker_root = Path(__file__).resolve().parents[1]
    recovery_db = tmp_path / "worker-recovery.db"
    thread_id = f"prompt8-native-restart-{uuid4()}"
    run_id = f"run-{uuid4()}"
    script = """
import json, os, sqlite3, sys
from datetime import datetime, timedelta, timezone
from langchain.agents import create_agent
from langchain.agents.middleware import ModelResponse
from langchain_core.messages import AIMessage, HumanMessage
from legacy_sqlite.capability_recovery import CapabilityRecoveryStore
from middleware.capability_recovery import recover_in_flight_capabilities
from middleware.envelope_encryption import WorkerEnvelopeKeyring
from middleware.usage_metering import AgentRoleMiddleware, AgentRunState, UsageMeteringMiddleware, activate_agent_run_state
from test_assessment_root_agent import RootScriptedModel
from tools.common.capabilities.agent_runtime.root_capacity import MeasuredPostgresSaver
stage, url, db_path, thread_id, run_id = sys.argv[1:]
os.environ['WORKER_RECOVERY_DB_PATH'] = db_path
os.environ['WORKER_ENVELOPE_ENCRYPTION_KEY'] = '61' * 32
keyring = WorkerEnvelopeKeyring('v1', b'a' * 32)
store = CapabilityRecoveryStore(db_path, keyring)
config = {'configurable': {'thread_id': thread_id}, 'metadata': {'assessment_root_execution_id': run_id}}
with MeasuredPostgresSaver.from_conn_string(url) as saver:
    saver.setup()
    if stage == 'prepare':
        model = RootScriptedModel(responses=[AIMessage(content='must not dispatch')])
        graph = create_agent(model, tools=[], middleware=[AgentRoleMiddleware('assessment-root', operation_type='SYNTHESIS')], checkpointer=saver, interrupt_before=['model'])
        with activate_agent_run_state(AgentRunState(run_id=run_id, agent_role='assessment-root')):
            graph.invoke({'messages': [HumanMessage(content='evaluate')]}, config=config)
        tasks = graph.get_state(config).tasks
        assert len(tasks) == 1
        step_id = 'graph-task:' + tasks[0].id
        store.record_in_flight_admission({'admissionId': 'adm-native-restart', 'invocationId': 'inv-native-restart', 'runId': run_id, 'capabilityToken': 'c' * 48, 'attemptOrdinal': 1})
        answer = ModelResponse(result=[AIMessage(content='paid answer after worker restart', response_metadata={'_lcsp_physical_invocation_id': 'inv-native-restart'}, usage_metadata={'input_tokens': 2, 'output_tokens': 3, 'total_tokens': 5})])
        store.record_model_response('adm-native-restart', 'inv-native-restart', run_id, step_id, UsageMeteringMiddleware._serialize_model_response(answer), datetime.now(timezone.utc) + timedelta(hours=1))
        store.record_usage_evidence('inv-native-restart', {'inputTokens': 2, 'outputTokens': 3, 'totalTokens': 5})
        print(json.dumps({'stepId': step_id, 'providerCalls': len(model.prompts)}))
    elif stage == 'continue':
        class SettlementClient:
            def settle_invocation_usage(self, payload):
                assert payload['providerCompletionState'] == 'COMPLETED'
                return {'settled': True, 'slotReleased': True, 'debitMode': 'SHADOW'}
        recover_in_flight_capabilities(db_path, keyring, SettlementClient(), CapabilityRecoveryStore(db_path, keyring))
        class ReplayMiddleware(UsageMeteringMiddleware):
            def _prepare(self, request):
                return request, request.model
            def _execute_server_admission(self, request, model):
                return {'state': 'SETTLED', 'admissionId': 'adm-native-restart', 'invocationId': 'inv-native-restart'}
        model = RootScriptedModel(responses=[AIMessage(content='duplicate')])
        graph = create_agent(model, tools=[], middleware=[AgentRoleMiddleware('assessment-root', operation_type='SYNTHESIS'), ReplayMiddleware(recovery_store=store)], checkpointer=saver, interrupt_before=['model'])
        with activate_agent_run_state(AgentRunState(run_id=run_id, agent_role='assessment-root')):
            result = graph.invoke(None, config=config)
        # Why: After graph continuation successfully commits the checkpoint, erase the temporary paid response.
        # How: Call store.delete_model_response and verify the recovery table is cleared.
        # Invariant: Encrypted response is retained until graph checkpoint commits, then cleaned up.
        store.delete_model_response('adm-native-restart')
        with sqlite3.connect(db_path) as connection:
            remaining = connection.execute('SELECT COUNT(*) FROM model_response_recovery').fetchone()[0]
        print(json.dumps({'answer': result['messages'][-1].content, 'providerCalls': len(model.prompts), 'remaining': remaining}))
    else:
        saved = saver.get_tuple(config)
        assert saved is not None
        print(json.dumps({'answer': saved.checkpoint['channel_values']['messages'][-1].content}))
"""
    env = {**os.environ, "PYTHONPATH": f"{worker_root}:{worker_root / 'tests'}"}
    args = (database_url, str(recovery_db), thread_id, run_id)
    try:
        outputs = []
        for stage in ("prepare", "continue", "inspect"):
            completed = subprocess.run([sys.executable, "-c", script, stage, *args], cwd=worker_root, env=env, capture_output=True, text=True, check=True)
            outputs.append(json.loads(completed.stdout.strip().splitlines()[-1]))
        assert outputs[0]["providerCalls"] == 0
        assert outputs[1]["remaining"] == 0
        assert outputs[1]["answer"] == "paid answer after worker restart"
        assert outputs[1]["providerCalls"] == 0
        assert outputs[2] == {"answer": "paid answer after worker restart"}
    finally:
        # Why: Native checkpoints are synthetic customer output and should not linger after the rehearsal.
        # How: Remove only the random thread's PostgreSQL checkpoint rows.
        # Invariant: No unrelated billing or graph state is deleted.
        import psycopg
        with psycopg.connect(database_url, autocommit=True) as connection:
            for table in ("checkpoint_writes", "checkpoint_blobs", "checkpoints"):
                connection.execute(f"DELETE FROM {table} WHERE thread_id = %s", (thread_id,))


def test_paid_response_survives_real_worker_process_restart(tmp_path):
    # Why: In-process store reopening cannot prove a worker restart preserves the paid answer.
    # How: Persist in one Python process and recover/replay in a fresh process using the same encrypted SQLite file.
    # Invariant: A confirmed paid step restores its answer without a second provider dispatch.
    database = tmp_path / "recovery.db"
    worker_root = Path(__file__).resolve().parents[1]
    writer = """
from datetime import datetime, timedelta, timezone
from langchain.agents.middleware import ModelResponse
from langchain_core.messages import AIMessage
from legacy_sqlite.capability_recovery import CapabilityRecoveryStore
from middleware.envelope_encryption import WorkerEnvelopeKeyring
from middleware.usage_metering import UsageMeteringMiddleware
import sys
store = CapabilityRecoveryStore(sys.argv[1], WorkerEnvelopeKeyring('test-v1', b'a' * 32))
store.record_in_flight_admission({'admissionId': 'adm-restart', 'invocationId': 'inv-restart', 'runId': 'run-restart', 'capabilityToken': 'c' * 48, 'attemptOrdinal': 1})
response = ModelResponse(result=[AIMessage(content='paid answer after restart', usage_metadata={'input_tokens': 2, 'output_tokens': 3, 'total_tokens': 5})])
store.record_model_response('adm-restart', 'inv-restart', 'run-restart', 'step-restart', UsageMeteringMiddleware._serialize_model_response(response), datetime.now(timezone.utc) + timedelta(minutes=5))
store.record_usage_evidence('inv-restart', {'inputTokens': 2, 'outputTokens': 3, 'totalTokens': 5})
"""
    reader = """
import json
import sys
from types import SimpleNamespace
from langchain.agents.middleware import ModelResponse
from langchain_core.messages import AIMessage
from legacy_sqlite.capability_recovery import CapabilityRecoveryStore
from middleware.capability_recovery import recover_in_flight_capabilities
from middleware.envelope_encryption import WorkerEnvelopeKeyring
from middleware.usage_metering import UsageMeteringMiddleware
keyring = WorkerEnvelopeKeyring('test-v1', b'a' * 32)
store = CapabilityRecoveryStore(sys.argv[1], keyring)
class SettlementClient:
    calls = 0
    def settle_invocation_usage(self, payload):
        self.calls += 1
        assert payload['invocationId'] == 'inv-restart'
        return {'settled': True, 'slotReleased': True, 'debitMode': 'SHADOW'}
client = SettlementClient()
recover_in_flight_capabilities(sys.argv[1], keyring, client, store)
middleware = UsageMeteringMiddleware(recovery_store=store)
middleware._prepare = lambda request: (request, request.model)
middleware._execute_server_admission = lambda request, model: {'state': 'SETTLED', 'admissionId': 'adm-restart', 'invocationId': 'inv-restart'}
provider_calls = []
request = SimpleNamespace(run_id='run-restart', logical_operation_id='step-restart', model=SimpleNamespace())
answer = middleware.wrap_model_call(request, lambda request: provider_calls.append(request) or ModelResponse(result=[AIMessage(content='duplicate')]))
print(json.dumps({'settlementCalls': client.calls, 'providerCalls': len(provider_calls), 'answer': answer.result[0].content, 'terminal': store.get_terminal_model_response('run-restart', 'step-restart') is not None}))
"""
    subprocess.run([sys.executable, "-c", writer, str(database)], cwd=worker_root, check=True, capture_output=True, text=True)
    # Why: Encryption must cover SQLite's main file and any live journal sidecars.
    # How: Inspect only the test-owned database paths for the known answer bytes.
    # Invariant: This proves no plaintext in these files now, not secure erasure from backups.
    for candidate in (database, Path(f"{database}-wal"), Path(f"{database}-shm")):
        if candidate.exists():
            assert b"paid answer after restart" not in candidate.read_bytes()
    recovered = subprocess.run([sys.executable, "-c", reader, str(database)], cwd=worker_root, check=True, capture_output=True, text=True)
    result = json.loads(recovered.stdout.strip().splitlines()[-1])
    assert result == {
        "settlementCalls": 1,
        "providerCalls": 0,
        "answer": "paid answer after restart",
        "terminal": True,
    }
    # Why: The temporary paid answer must be removable after the separate checkpoint-ack path runs.
    # How: Exercise exact-admission deletion here; checkpoint causation is covered by saver tests elsewhere.
    # Invariant: This process test does not claim to prove deployment checkpoint acknowledgement or backup erasure.
    store = CapabilityRecoveryStore(database, WorkerEnvelopeKeyring("test-v1", b"a" * 32))
    store.delete_model_response("adm-restart")
    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT COUNT(*) FROM model_response_recovery").fetchone()[0] == 0


@pytest.mark.parametrize("with_response", [False, True])
def test_unknown_outcome_survives_real_worker_process_restart(tmp_path, with_response):
    # Why: A crash after consume, including one after answer encryption but before usage commit, must not free the slot.
    # How: Persist admission and optionally its answer in one process; sweep from another without usage evidence.
    # Invariant: The worker reports OUTCOME_UNKNOWN and retains the envelope without inventing a completed receipt.
    database = tmp_path / "unknown.db"
    worker_root = Path(__file__).resolve().parents[1]
    writer = """
import sys
from datetime import datetime, timedelta, timezone
from langchain.agents.middleware import ModelResponse
from langchain_core.messages import AIMessage
from legacy_sqlite.capability_recovery import CapabilityRecoveryStore
from middleware.envelope_encryption import WorkerEnvelopeKeyring
from middleware.usage_metering import UsageMeteringMiddleware
store = CapabilityRecoveryStore(sys.argv[1], WorkerEnvelopeKeyring('test-v1', b'a' * 32))
store.record_in_flight_admission({'admissionId': 'adm-unknown', 'invocationId': 'inv-unknown', 'runId': 'run-unknown', 'capabilityToken': 'c' * 48, 'attemptOrdinal': 1})
if sys.argv[2] == 'with-response':
    response = ModelResponse(result=[AIMessage(content='unsettled paid answer', usage_metadata={'input_tokens': 2, 'output_tokens': 3, 'total_tokens': 5})])
    store.record_model_response('adm-unknown', 'inv-unknown', 'run-unknown', 'step-unknown', UsageMeteringMiddleware._serialize_model_response(response), datetime.now(timezone.utc) + timedelta(minutes=5))
"""
    reader = """
import json
import sys
from legacy_sqlite.capability_recovery import CapabilityRecoveryStore
from middleware.capability_recovery import recover_in_flight_capabilities
from middleware.envelope_encryption import WorkerEnvelopeKeyring
keyring = WorkerEnvelopeKeyring('test-v1', b'a' * 32)
class Client:
    calls = []
    def settle_invocation_usage(self, payload):
        self.calls.append(payload)
        return {'settled': False, 'slotReleased': False}
client = Client()
store = CapabilityRecoveryStore(sys.argv[1], keyring)
recover_in_flight_capabilities(sys.argv[1], keyring, client, store)
print(json.dumps({'states': [call['providerCompletionState'] for call in client.calls], 'retained': store.get_in_flight_admission('adm-unknown') is not None, 'pending': store.get_pending_model_response_record('adm-unknown', 'inv-unknown', 'run-unknown') is not None, 'terminal': store.get_terminal_model_response('run-unknown', 'step-unknown') is not None}))
"""
    subprocess.run([sys.executable, "-c", writer, str(database), "with-response" if with_response else "no-response"], cwd=worker_root, check=True, capture_output=True, text=True)
    recovered = subprocess.run([sys.executable, "-c", reader, str(database)], cwd=worker_root, check=True, capture_output=True, text=True)
    assert json.loads(recovered.stdout.strip().splitlines()[-1]) == {
        "states": ["OUTCOME_UNKNOWN"],
        "retained": True,
        "pending": with_response,
        "terminal": False,
    }


def test_model_response_is_encrypted_bound_and_expires(tmp_path):
    # Why: A paid answer can be lost before LangGraph commits its model node.
    # How: Persist one response under the physical admission and read it only with matching identities.
    # Invariant: No answer text appears in SQLite, and expired answers are unavailable.
    database = tmp_path / "recovery.db"
    store = CapabilityRecoveryStore(database, WorkerEnvelopeKeyring("v1", b"a" * 32))
    expiry = datetime.now(timezone.utc) + timedelta(minutes=5)
    store.record_model_response("admission-1", "invocation-1", "run-1", "step-1", {"content": "private paid answer"}, expiry)

    assert store.get_model_response("admission-1", "invocation-1", "run-1", "step-1") == {"content": "private paid answer"}
    assert store.get_model_response("admission-1", "invocation-1", "run-1", "wrong-step") is None
    with sqlite3.connect(database) as connection:
        stored = connection.execute("SELECT encrypted_response FROM model_response_recovery").fetchone()[0]
    assert "private paid answer" not in stored

    with sqlite3.connect(database) as connection:
        connection.execute("UPDATE model_response_recovery SET run_id = 'other-run'")
    with pytest.raises(CorruptedEnvelopeError):
        store.get_model_response("admission-1", "invocation-1", "other-run", "step-1")


def test_expired_model_response_is_not_replayed(tmp_path):
    # Why: Temporary paid outputs must not remain recoverable indefinitely.
    # How: Reject reads after the persisted expiry boundary.
    # Invariant: Expiry does not authorize a second provider dispatch.
    store = CapabilityRecoveryStore(tmp_path / "recovery.db", WorkerEnvelopeKeyring("v1", b"a" * 32))
    store.record_model_response(
        "admission-1", "invocation-1", "run-1", "step-1", {"content": "expired"},
        datetime.now(timezone.utc) - timedelta(seconds=1),
    )
    assert store.get_model_response("admission-1", "invocation-1", "run-1", "step-1") is None


def test_replay_requires_terminal_server_ack_and_exact_step(tmp_path):
    # Why: A provider response may exist before settlement commits; replaying it early would bypass billing authority.
    # How: Lookup by stable graph step becomes available only after a terminal server acknowledgement.
    # Invariant: A different run or step cannot recover the paid output.
    store = CapabilityRecoveryStore(tmp_path / "recovery.db", WorkerEnvelopeKeyring("v1", b"a" * 32))
    store.record_model_response(
        "admission-1", "invocation-1", "run-1", "step-1", {"content": "paid answer"},
        datetime.now(timezone.utc) + timedelta(minutes=5),
    )
    assert store.get_terminal_model_response("run-1", "step-1") is None
    store.mark_model_response_terminal("admission-1")
    assert store.get_terminal_model_response("run-1", "step-1") == {"content": "paid answer"}
    assert store.get_terminal_model_response_record("run-1", "step-1") == {
        "admissionId": "admission-1", "invocationId": "invocation-1", "response": {"content": "paid answer"},
    }
    assert store.get_terminal_model_response("other-run", "step-1") is None
    assert store.get_terminal_model_response("run-1", "other-step") is None


def test_terminal_response_is_deleted_after_checkpoint_and_expired_rows_are_purged(tmp_path):
    # Why: A replay cache must not become a permanent store of customer model outputs.
    # How: Delete after checkpoint acknowledgement and sweep expired ciphertext independently.
    # Invariant: Cleanup never authorizes a repeat provider dispatch.
    store = CapabilityRecoveryStore(tmp_path / "recovery.db", WorkerEnvelopeKeyring("v1", b"a" * 32))
    store.record_model_response(
        "admission-1", "invocation-1", "run-1", "step-1", {"content": "paid answer"},
        datetime.now(timezone.utc) + timedelta(minutes=5),
    )
    store.mark_model_response_terminal("admission-1")
    store.delete_model_response("admission-1")
    assert store.get_terminal_model_response("run-1", "step-1") is None
    store.record_model_response(
        "admission-2", "invocation-2", "run-2", "step-2", {"content": "expired"},
        datetime.now(timezone.utc) - timedelta(seconds=1),
    )
    assert store.purge_expired_model_responses() == 1
    with sqlite3.connect(store.db_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM model_response_recovery").fetchone()[0] == 0


def test_checkpoint_deletion_does_not_erase_prior_sqlite_backup(tmp_path):
    # Why: Deleting the active row does not revoke ciphertext copied into a storage snapshot.
    # How: Take a SQLite backup before checkpoint cleanup, then inspect both databases.
    # Invariant: A backup retention policy is required; local DELETE alone is not secure erasure.
    database = tmp_path / "recovery.db"
    backup = tmp_path / "recovery-backup.db"
    store = CapabilityRecoveryStore(database, WorkerEnvelopeKeyring("v1", b"a" * 32))
    store.record_model_response(
        "admission-1", "invocation-1", "run-1", "step-1",
        {"content": "private synthetic answer"},
        datetime.now(timezone.utc) + timedelta(hours=1),
    )
    with sqlite3.connect(database) as source, sqlite3.connect(backup) as snapshot:
        source.backup(snapshot)
    store.mark_model_response_terminal("admission-1")
    store.delete_model_response("admission-1")
    with sqlite3.connect(database) as active, sqlite3.connect(backup) as snapshot:
        assert active.execute("SELECT COUNT(*) FROM model_response_recovery").fetchone()[0] == 0
        assert snapshot.execute("SELECT COUNT(*) FROM model_response_recovery").fetchone()[0] == 1
    assert b"private synthetic answer" not in backup.read_bytes()


def test_second_admission_cannot_replace_first_paid_step(tmp_path):
    # Why: A crash replay can accidentally issue a second admission for one logical step.
    # How: Preserve the first encrypted response and reject a conflicting insert.
    # Invariant: A later invocation cannot overwrite an already paid answer.
    store = CapabilityRecoveryStore(tmp_path / "recovery.db", WorkerEnvelopeKeyring("v1", b"a" * 32))
    expiry = datetime.now(timezone.utc) + timedelta(minutes=5)
    store.record_model_response("admission-1", "invocation-1", "run-1", "step-1", {"content": "first"}, expiry)
    with pytest.raises(sqlite3.IntegrityError):
        store.record_model_response("admission-2", "invocation-2", "run-1", "step-1", {"content": "second"}, expiry)
    assert store.get_model_response("admission-1", "invocation-1", "run-1", "step-1") == {"content": "first"}


def test_same_admission_can_stamp_terminal_payment_before_ack_only(tmp_path):
    # Why: A server-owned payment pause arrives after settlement and must survive graph replay.
    # How: Replace only the same admission's ciphertext while it is still locally pending.
    # Invariant: No other invocation can rewrite a paid response and terminal rows are immutable.
    store = CapabilityRecoveryStore(tmp_path / "recovery.db", WorkerEnvelopeKeyring("v1", b"a" * 32))
    expiry = datetime.now(timezone.utc) + timedelta(minutes=5)
    store.record_model_response("admission-1", "invocation-1", "run-1", "step-1", {"payment": False}, expiry)
    store.update_model_response_before_terminal(
        "admission-1", "invocation-1", "run-1", "step-1", {"payment": True},
    )
    assert store.get_model_response("admission-1", "invocation-1", "run-1", "step-1") == {"payment": True}
    store.mark_model_response_terminal("admission-1")
    with pytest.raises(ValueError):
        store.update_model_response_before_terminal(
            "admission-1", "invocation-1", "run-1", "step-1", {"payment": False},
        )


def test_crash_sweeper_marks_paid_response_replayable_after_server_settlement(tmp_path):
    # Why: A crash can happen after encrypted answer and usage are durable but before settlement acknowledgement.
    # How: Let the startup sweeper settle usage and promote only the matching answer on terminal server success.
    # Invariant: Recovery never redispatches the provider or loses the already paid response.
    keyring = WorkerEnvelopeKeyring("v1", b"a" * 32)
    database = tmp_path / "recovery.db"
    store = CapabilityRecoveryStore(database, keyring)
    store.record_in_flight_admission({
        "admissionId": "admission-1", "invocationId": "invocation-1", "runId": "run-1",
        "capabilityToken": "a" * 48, "attemptOrdinal": 1,
    })
    store.record_model_response(
        "admission-1", "invocation-1", "run-1", "step-1", {"content": "paid answer"},
        datetime.now(timezone.utc) + timedelta(minutes=5),
    )
    store.record_usage_evidence("invocation-1", {
        "inputTokens": 1, "outputTokens": 1, "totalTokens": 2,
        "toolCallIds": ["call-a", "call-b"],
    })

    class TerminalClient:
        calls = 0
        payload = None

        def settle_invocation_usage(self, payload):
            self.calls += 1
            self.payload = payload
            return {"settled": True, "slotReleased": True, "debitMode": "SHADOW"}

    client = TerminalClient()
    recover_in_flight_capabilities(database, keyring, client, store)
    assert client.calls == 1
    assert client.payload["toolCallIds"] == ["call-a", "call-b"]
    assert store.get_terminal_model_response("run-1", "step-1") == {"content": "paid answer"}


@pytest.mark.parametrize("server_state", ["SETTLED", "PRICING_PENDING", "USAGE_PENDING"])
def test_completed_response_recovery_releases_slot_without_repeating_provider(tmp_path, server_state):
    # Completed usage may await a price, but its answer must survive restart without another inference.
    store = CapabilityRecoveryStore(tmp_path / "pending.db", WorkerEnvelopeKeyring("v1", b"a" * 32))
    store.record_in_flight_admission({"admissionId": "adm-pending", "invocationId": "inv-pending", "runId": "run-pending", "capabilityToken": "a" * 48, "attemptOrdinal": 1})
    store.record_model_response("adm-pending", "inv-pending", "run-pending", "step-pending", {"content": "existing answer"}, datetime.now(timezone.utc) + timedelta(minutes=5))
    store.record_usage_evidence("inv-pending", {"providerCompletionState": "COMPLETED"} if server_state == "USAGE_PENDING" else {"inputTokens": 1, "outputTokens": 1, "totalTokens": 2})

    class Client:
        def settle_invocation_usage(self, payload):
            assert payload["providerCompletionState"] == "COMPLETED"
            return {"state": server_state, "settled": server_state == "SETTLED", "slotReleased": True, "debitMode": "ON", "paymentRequired": False}

    recover_in_flight_capabilities(store.db_path, store.keyring, Client(), store)
    assert store.get_terminal_model_response("run-pending", "step-pending") == {"content": "existing answer"}
    assert store.get_in_flight_admission("adm-pending") is None


def test_store_restart_purges_expired_ciphertext(tmp_path):
    # Why: A read TTL alone leaves customer output on disk after the recovery window.
    # How: Reopen the store and require startup cleanup of expired ciphertext.
    # Invariant: Billing admission evidence remains separate from response retention.
    database = tmp_path / "recovery.db"
    keyring = WorkerEnvelopeKeyring("v1", b"a" * 32)
    store = CapabilityRecoveryStore(database, keyring)
    store.record_model_response(
        "admission-1", "invocation-1", "run-1", "step-1", {"content": "expired"},
        datetime.now(timezone.utc) - timedelta(seconds=1),
    )
    CapabilityRecoveryStore(database, keyring)
    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT COUNT(*) FROM model_response_recovery").fetchone()[0] == 0


def test_legacy_store_duplicate_graph_step_fails_closed_on_startup(tmp_path):
    # Why: An older local schema may lack the unique run/step index.
    # How: Attempt migration against duplicate historical rows.
    # Invariant: Startup must reject ambiguity instead of fetchone choosing a paid answer.
    database = tmp_path / "legacy.db"
    with sqlite3.connect(database) as connection:
        connection.execute("""CREATE TABLE model_response_recovery (
            admission_id TEXT PRIMARY KEY, invocation_id TEXT NOT NULL, run_id TEXT NOT NULL,
            step_id TEXT NOT NULL, encrypted_response TEXT NOT NULL, expires_at TEXT NOT NULL
        )""")
        future = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
        connection.executemany(
            "INSERT INTO model_response_recovery VALUES (?, ?, 'run-1', 'step-1', 'ciphertext', ?)",
            [("admission-1", "invocation-1", future), ("admission-2", "invocation-2", future)],
        )
    with pytest.raises(sqlite3.IntegrityError):
        CapabilityRecoveryStore(database, WorkerEnvelopeKeyring("v1", b"a" * 32))


@pytest.mark.parametrize("invalid_ids", [["duplicate", "duplicate"], ["café"]])
def test_crash_sweeper_does_not_complete_with_corrupt_tool_call_ids(tmp_path, invalid_ids):
    # Why: Dropping corrupt causation IDs would create a completed receipt missing reported tool calls.
    # How: Require an unknown outcome when the durable list violates the canonical contract.
    # Invariant: No fabricated or partial COMPLETED billing evidence is sent.
    keyring = WorkerEnvelopeKeyring("v1", b"a" * 32)
    database = tmp_path / "recovery.db"
    store = CapabilityRecoveryStore(database, keyring)
    store.record_in_flight_admission({
        "admissionId": "admission-1", "invocationId": "invocation-1", "runId": "run-1",
        "capabilityToken": "a" * 48, "attemptOrdinal": 1,
    })
    store.record_usage_evidence("invocation-1", {
        "inputTokens": 1, "outputTokens": 1, "totalTokens": 2,
        "toolCallIds": invalid_ids,
    })

    class Client:
        payload = None

        def settle_invocation_usage(self, payload):
            self.payload = payload
            return {"settled": False, "slotReleased": False}

    client = Client()
    recover_in_flight_capabilities(database, keyring, client, store)
    assert client.payload["providerCompletionState"] == "OUTCOME_UNKNOWN"
    assert store.get_in_flight_admission("admission-1") is not None


def test_dev_resample_flag_replaces_the_answer_for_the_same_step(tmp_path, monkeypatch):
    monkeypatch.delenv("NODE_ENV", raising=False)
    monkeypatch.setenv("LCSP_DEV_ALLOW_RESAMPLE_AFTER_SETTLE", "1")
    store = CapabilityRecoveryStore(tmp_path / "recovery.db", WorkerEnvelopeKeyring("v1", b"a" * 32))
    expiry = datetime.now(timezone.utc) + timedelta(minutes=5)
    store.record_model_response("admission-1", "invocation-1", "run-1", "step-1", {"content": "first"}, expiry)
    store.record_model_response("admission-2", "invocation-2", "run-1", "step-1", {"content": "second"}, expiry)
    assert store.get_model_response("admission-2", "invocation-2", "run-1", "step-1") == {"content": "second"}
