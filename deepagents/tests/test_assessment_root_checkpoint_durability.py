"""Root checkpoint barriers with real LangGraph execution and no model or network calls."""

from __future__ import annotations

import threading
from concurrent import futures
from inspect import signature
from types import SimpleNamespace
from typing import Any, TypedDict

import pytest
from deepagents.backends import FilesystemBackend
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.pregel._checkpoint import TranscriptForks
from langgraph.pregel._executor import BackgroundExecutor
from langgraph.pregel._loop import SyncPregelLoop
from test_assessment_root_agent import (
    ASSESSMENT,
    THREAD,
    FakeClient,
    RootScriptedModel,
    _ACCEPTED_COVERAGE,
    _ACCEPTED_FACT,
    _AcceptedReferencesClient,
    _call,
    complete_root_messages,
)

from assessment_root.runner import run_assessment_root


def test_checkpoint_writer_never_waits_for_a_later_superstep(monkeypatch):
    later_write = futures.Future()
    persisted = []
    loop = SimpleNamespace(
        _delta_write_futs=[later_write],
        # Exercise LangGraph's actual transcript path even on a first checkpoint.
        _transcript_forks=TranscriptForks(None),
        checkpointer=SimpleNamespace(put=lambda *_args: persisted.append(True)),
    )
    native_wait = futures.wait

    def reject_later_writes(writes, *args, **kwargs):
        assert later_write not in writes, "checkpoint is waiting for a later superstep"
        return native_wait(writes, *args, **kwargs)

    monkeypatch.setattr(futures, "wait", reject_later_writes)
    # LangGraph 1.3 waits via Future.result(). Fail immediately on a later
    # write instead of hanging the test if the writer reads the live queue.
    monkeypatch.setattr(later_write, "result", lambda *a, **kw: pytest.fail("waited on a later write"))
    SyncPregelLoop._put_checkpoint_after_previous(
        loop, prev=None, delta_write_futs=(), config={},
        checkpoint={"channel_values": {}}, metadata={}, new_versions={},
    )

    assert persisted == [True]
    assert not later_write.done()


@pytest.mark.parametrize("commit_fails", [False, True])
def test_root_checkpoint_commit_precedes_next_step(monkeypatch, tmp_path, commit_fails):
    client = FakeClient()
    release_commit = threading.Event()
    committed = threading.Event()
    next_step_observations: list[bool] = []
    invocation_thread = threading.get_ident()

    class State(TypedDict):
        messages: list[Any]
        step: int

    class GatedSaver(InMemorySaver):
        def put(self, config, checkpoint, metadata, new_versions):
            if metadata.get("step") == 1:
                assert release_commit.wait(5), "checkpoint barrier never drained"
                if commit_fails:
                    raise RuntimeError("checkpoint_commit_failed")
            result = super().put(config, checkpoint, metadata, new_versions)
            if metadata.get("step") == 1:
                committed.set()
            return result

    saver = GatedSaver()
    # Capture the actual run-local resolved bundle, rather than comparing against
    # a later process cache after the run has exited its context.
    from runtime_instruction_bundle import instruction_content_digest, production_runtime_bundle
    bundle_digests = []

    def observe_bundle():
        bundle = production_runtime_bundle()
        bundle_digests.append(instruction_content_digest(bundle))
        return bundle

    monkeypatch.setattr("assessment_root.runner.production_runtime_bundle", observe_bundle)
    native_submit = BackgroundExecutor.submit

    # Release on a real execution-side checkpoint wait, or observe unsafe advancement without sleeps.
    def observe_checkpoint_wait(executor, task, *args, **kwargs):
        future = native_submit(executor, task, *args, **kwargs)
        if (
            getattr(task, "__func__", None) is SyncPregelLoop._put_checkpoint_after_previous
            and signature(task).bind(*args).arguments["metadata"].get("step") == 1
        ):
            native_result = future.result

            def release_when_execution_waits(timeout=None):
                if threading.get_ident() == invocation_thread:
                    release_commit.set()
                return native_result(timeout)

            monkeypatch.setattr(future, "result", release_when_execution_waits)
        return future

    def next_step(_state):
        next_step_observations.append(committed.is_set())
        release_commit.set()
        client.lifecycle_state = "COMPLETE"
        return {"step": 2}

    builder = StateGraph(State)
    builder.add_node("first", lambda _state: {"step": 1})
    builder.add_node("next", next_step)
    builder.add_edge(START, "first")
    builder.add_edge("first", "next")
    builder.add_edge("next", END)
    graph = builder.compile(checkpointer=saver).with_config({"max_concurrency": 8})
    monkeypatch.setattr(BackgroundExecutor, "submit", observe_checkpoint_wait)
    monkeypatch.setattr("assessment_root.runner.create_assessment_root_agent", lambda **_kwargs: graph)

    try:
        result = run_assessment_root(
            client,
            ASSESSMENT,
            backend_factory=lambda *_: (FilesystemBackend(root_dir=tmp_path, virtual_mode=True), None),
            model=object(),
            checkpointer=saver,
            governance=(),
        )
    finally:
        release_commit.set()

    assert result["threadId"] == THREAD
    if commit_fails:
        assert result["state"] == "FAILED"
        assert result["errorType"] == "RuntimeError"
        assert next_step_observations == []
        assert ("finish", "FAILED") in client.calls
    else:
        assert result["state"] == "SUCCEEDED"
        assert next_step_observations == [True]
        assert ("finish", "SUCCEEDED") in client.calls
        observed = saver.get_tuple({"configurable": {"thread_id": THREAD, "checkpoint_ns": ""}})
        assert observed is not None
        assert len(bundle_digests) == 1
        assert observed.metadata["runtime_instruction_bundle_sha256"] == bundle_digests[0]


@pytest.mark.parametrize("confirmed_no_usage", [False, True])
@pytest.mark.parametrize("status", [500, 502, 503, 520])
def test_root_requests_delayed_retry_only_after_confirmed_no_usage(tmp_path, confirmed_no_usage, status):
    """A temporary failure can request continuation only with metering proof and pending work."""
    import httpx
    from anthropic import APIStatusError
    from langchain.agents.middleware import AgentMiddleware

    from middleware.failure_policy import mark_paid_retry_safety

    class FailProviderOnce(AgentMiddleware):
        fail = True

        def wrap_model_call(self, request, handler):
            # Interrupt the next model node after a rule has already been saved.
            if self.fail and any(kind == "decision" for kind, _ in client.calls):
                self.fail = False
                error = APIStatusError(
                    "provider unavailable",
                    response=httpx.Response(status, request=httpx.Request("POST", "https://provider.invalid")),
                    body={"error": {
                        "type": "new_api_error",
                        "message": "system cpu overloaded (current: 91.2%, threshold: 90%)",
                    }} if status == 503 else {"error": {"type": "api_error"}} if status == 500 else {"status": status, "title": "Gateway error"},
                )
                mark_paid_retry_safety(error, confirmed_no_usage=confirmed_no_usage)
                raise error
            return handler(request)

    # Seed accepted references so the first write precedes the simulated outage.
    class CaptureFinish(_AcceptedReferencesClient):
        resume_checkpoint = None
        checkpoint_override = False

        def claim(self, assessment_id):
            return {
                **super().claim(assessment_id),
                "resumeCheckpointId": self.resume_checkpoint,
                "checkpointRetryOverride": self.checkpoint_override,
            }

        def finish(self, state, **metadata):
            self.finish_metadata = metadata
            return super().finish(state, **metadata)

    client = CaptureFinish()
    decision = _call("submit_rule_decision", {
        "assessment_rule_id": "ER-1",
        "applicability": "NOT_APPLICABLE",
        "rationale": "Out of scope.",
        "legal_context_ids": ["LR-1"],
        "references": [
            {"type": "CONFIRMED_FACT", "id": _ACCEPTED_FACT},
            {"type": "ASSESSMENT_EVIDENCE", "id": _ACCEPTED_COVERAGE},
        ],
    }, "first-rule")
    model = RootScriptedModel(responses=[decision, *complete_root_messages()])
    saver = InMemorySaver()
    backend = FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    options = dict(
        backend_factory=lambda *_: (backend, None),
        model=model,
        checkpointer=saver,
        governance=[FailProviderOnce()],
    )
    failure = run_assessment_root(client, ASSESSMENT, **options)
    assert failure["state"] == "FAILED"
    assert failure["checkpointId"]
    assert sum(kind == "decision" for kind, _ in client.calls) == 1
    assert client.finish_metadata.get("retry_from_checkpoint", False) is confirmed_no_usage
    if confirmed_no_usage:
        client.resume_checkpoint = failure["checkpointId"]
        resumed = run_assessment_root(client, ASSESSMENT, **options)
        assert resumed["state"] == "SUCCEEDED"


    # An administrator may continue the unknown branch only from its runnable checkpoint.
    if not confirmed_no_usage:
        client.resume_checkpoint = failure["checkpointId"]
        client.checkpoint_override = True
        resumed = run_assessment_root(client, ASSESSMENT, **options)
        assert resumed["state"] == "SUCCEEDED"

    assert sum(kind == "decision" for kind, _ in client.calls) == 1
