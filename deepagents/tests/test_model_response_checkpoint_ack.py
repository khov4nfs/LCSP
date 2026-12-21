"""Checkpoint acknowledgement may erase only the exact, durably written paid response."""

from datetime import datetime, timedelta, timezone

import pytest
from langchain_core.messages import AIMessage
from langchain_core.messages import message_to_dict
from langchain_core.messages import HumanMessage
from langchain.agents import create_agent
from langchain.agents.middleware import AgentMiddleware
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.checkpoint.postgres import PostgresSaver

from middleware.api_capability_recovery import ApiCapabilityRecoveryStore
from middleware.envelope_encryption import WorkerEnvelopeKeyring
from test_api_capability_recovery_store import MemoryRecoveryApi
from tools.common.capabilities.platform import api_client as client_module
from tools.common.capabilities.agent_runtime.root_capacity import MeasuredPostgresSaver
from middleware.usage_metering import AgentRoleMiddleware, AgentRunState, UsageMeteringMiddleware, activate_agent_run_state, active_model_step_id
from test_assessment_root_agent import RootScriptedModel


def _api_store(monkeypatch):
    # Why: The checkpoint cleanup source is now server-held ciphertext, even in isolated tests.
    # How: Route WorkerApiClient to an in-memory API fake using the same encryption key as production.
    # Invariant: Test fixtures do not need or create a worker-local recovery database.
    client = MemoryRecoveryApi()
    monkeypatch.setenv("WORKER_ENVELOPE_ENCRYPTION_KEY", "61" * 32)
    monkeypatch.setenv("LCSP_API_BASE_URL", "http://127.0.0.1:3000")
    monkeypatch.setenv("LCSP_WORKER_API_KEY", "test-worker-key")
    monkeypatch.setattr(client_module, "WorkerApiClient", lambda *_: client)
    return ApiCapabilityRecoveryStore(client, WorkerEnvelopeKeyring.from_env())


def _store(tmp_path, monkeypatch):
    # Why: An acknowledged response must be deleted only after an exact native checkpoint write.
    # How: Seed one terminal encrypted artifact through the API fake.
    # Invariant: No plaintext answer is placed in the checkpoint-ack plumbing.
    store = _api_store(monkeypatch)
    # Why: LangChain Core 1.9.x auto-generates an 'lc_...' ID if id is omitted; pass id=None explicitly
    # so the stored encrypted original models a provider response without an ID while checkpointing assigns one.
    paid_message = AIMessage(content="paid", id=None, response_metadata={"_lcsp_physical_invocation_id": "inv-1"})
    store.record_model_response(
        "adm-1", "inv-1", "run-1", "graph-task:task-1",
        {"result": [message_to_dict(paid_message)], "structured_response": None},
        datetime.now(timezone.utc) + timedelta(hours=1),
    )
    store.mark_model_response_terminal("adm-1")
    return store


def _put(monkeypatch, *, fail=False):
    # Why: The test must distinguish a real saver success from an exception before persistence.
    # How: Patch only native PostgresSaver I/O while exercising the measured subclass.
    # Invariant: Cleanup cannot run before the native saver returns.
    calls = []

    def native_put(self, config, writes, task_id, task_path=""):
        calls.append((task_id, writes))
        if fail:
            raise RuntimeError("native checkpoint write failed")

    monkeypatch.setattr(PostgresSaver, "put_writes", native_put)
    return object.__new__(MeasuredPostgresSaver), calls


def test_paid_response_deleted_only_after_matching_native_model_write(tmp_path, monkeypatch):
    store = _store(tmp_path, monkeypatch)
    saver, writes = _put(monkeypatch)
    msg = AIMessage(content="paid", response_metadata={"_lcsp_physical_invocation_id": "inv-1"})
    saver.put_writes(
        {"metadata": {"assessment_root_execution_id": "run-1"}, "configurable": {}},
        [("messages", [msg])], "task-1", "~__pregel_pull, model",
    )
    assert len(writes) == 1
    assert store.get_terminal_model_response_record("run-1", "graph-task:task-1") is None


def test_checkpoint_cleanup_reads_the_production_physical_marker(tmp_path, monkeypatch):
    # Why: UsageMeteringMiddleware writes the server invocation marker into response_metadata.
    # How: Stamp via the production function, checkpoint that exact message, and require prompt cleanup.
    # Invariant: A successful native write must not retain customer ciphertext due to a metadata-field mismatch.
    store = _api_store(monkeypatch)
    response = type("StampedResponse", (), {"result": [AIMessage(content="paid")]})()
    UsageMeteringMiddleware._stamp_physical_invocation_id(response, "inv-1")
    message = response.result[0]
    store.record_model_response(
        "adm-1", "inv-1", "run-1", "graph-task:task-1",
        {"result": [message_to_dict(message)], "structured_response": None},
        datetime.now(timezone.utc) + timedelta(hours=1),
    )
    store.mark_model_response_terminal("adm-1")
    saver, _ = _put(monkeypatch)
    saver.put_writes(
        {"metadata": {"assessment_root_execution_id": "run-1"}, "configurable": {}},
        [("messages", [message])], "task-1", "~__pregel_pull, model",
    )
    assert store.get_terminal_model_response_record("run-1", "graph-task:task-1") is None


@pytest.mark.parametrize("wrong", ["run", "task", "invocation", "path", "channel"])
def test_checkpoint_ack_keeps_response_when_binding_is_wrong(tmp_path, monkeypatch, wrong):
    store = _store(tmp_path, monkeypatch)
    saver, _ = _put(monkeypatch)
    run_id = "other-run" if wrong == "run" else "run-1"
    task_id = "other-task" if wrong == "task" else "task-1"
    invocation = "other-invocation" if wrong == "invocation" else "inv-1"
    path = "~__pregel_pull, tools" if wrong == "path" else "~__pregel_pull, model"
    channel = "other" if wrong == "channel" else "messages"
    saver.put_writes(
        {"metadata": {"assessment_root_execution_id": run_id}, "configurable": {}},
        [(channel, [AIMessage(content="paid", response_metadata={"_lcsp_physical_invocation_id": invocation})])],
        task_id, path,
    )
    assert store.get_terminal_model_response_record("run-1", "graph-task:task-1") is not None


def test_failed_native_write_keeps_paid_response(tmp_path, monkeypatch):
    store = _store(tmp_path, monkeypatch)
    saver, _ = _put(monkeypatch, fail=True)
    msg = AIMessage(content="paid", response_metadata={"_lcsp_physical_invocation_id": "inv-1"})
    with pytest.raises(RuntimeError, match="native checkpoint write failed"):
        saver.put_writes(
            {"metadata": {"assessment_root_execution_id": "run-1"}, "configurable": {}},
            [("messages", [msg])], "task-1", "~__pregel_pull, model",
        )
    assert store.get_terminal_model_response_record("run-1", "graph-task:task-1") is not None


def test_checkpoint_ack_keeps_response_when_provider_message_id_changes(tmp_path, monkeypatch):
    # Why: Ignoring a LangGraph-generated ID must not allow deletion when the provider supplied a real ID.
    # How: Store an explicit provider message ID and persist the same answer with a different ID.
    # Invariant: The encrypted response remains until the exact original message is checkpointed.
    store = _api_store(monkeypatch)
    original = AIMessage(
        content="paid",
        id="provider-message-id",
        response_metadata={"_lcsp_physical_invocation_id": "inv-1"},
    )
    store.record_model_response(
        "adm-1", "inv-1", "run-1", "graph-task:task-1",
        {"result": [message_to_dict(original)], "structured_response": None},
        datetime.now(timezone.utc) + timedelta(hours=1),
    )
    store.mark_model_response_terminal("adm-1")
    saver, _ = _put(monkeypatch)
    different = AIMessage(
        content="paid",
        id="different-message-id",
        response_metadata={"_lcsp_physical_invocation_id": "inv-1"},
    )
    saver.put_writes(
        {"metadata": {"assessment_root_execution_id": "run-1"}, "configurable": {}},
        [("messages", [different])], "task-1", "~__pregel_pull, model",
    )
    assert store.get_terminal_model_response_record("run-1", "graph-task:task-1") is not None


def test_native_graph_model_pending_write_deletes_only_matching_paid_answer(tmp_path, monkeypatch):
    # Why: Synthetic saver arguments might not reflect the actual LangGraph model write shape.
    # How: Run a real graph with native InMemorySaver pending writes and invoke the same ack filter after persistence.
    # Invariant: Cleanup follows the native model write and leaves the graph answer available from checkpoint.
    store = _api_store(monkeypatch)
    saved_step_ids = []

    class PersistResponse(AgentMiddleware):
        def wrap_model_call(self, request, handler):
            response = handler(request)
            UsageMeteringMiddleware._stamp_physical_invocation_id(response, "inv-1")
            saved_step_ids.append(active_model_step_id())
            store.record_model_response(
                "adm-1", "inv-1", "run-1", saved_step_ids[-1],
                {"result": [message_to_dict(message) for message in response.result], "structured_response": None},
                datetime.now(timezone.utc) + timedelta(hours=1),
            )
            store.mark_model_response_terminal("adm-1")
            return response

    class NativeSpy(InMemorySaver):
        def put_writes(self, config, writes, task_id, task_path=""):
            saved = super().put_writes(config, writes, task_id, task_path)
            MeasuredPostgresSaver._delete_checkpointed_model_response(config, writes, task_id, task_path)
            return saved

    saver = NativeSpy()
    model = RootScriptedModel(responses=[AIMessage(content="paid answer")])
    agent = create_agent(
        model, tools=[],
        middleware=[AgentRoleMiddleware("assessment-root", operation_type="SYNTHESIS"), PersistResponse()],
        checkpointer=saver,
    )
    with activate_agent_run_state(AgentRunState(run_id="run-1", agent_role="assessment-root")):
        result = agent.invoke(
            {"messages": [HumanMessage(content="evaluate")]},
            config={"configurable": {"thread_id": "thread-1"},
                    "metadata": {"assessment_root_execution_id": "run-1"}},
        )
    assert result["messages"][-1].content == "paid answer"
    assert len(saved_step_ids) == 1
    assert store.get_terminal_model_response_record("run-1", saved_step_ids[0]) is None
