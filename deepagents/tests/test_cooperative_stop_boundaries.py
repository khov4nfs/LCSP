"""Regression tests for cooperative Stop checks at tool, post-model, and slot boundaries."""
from __future__ import annotations

import threading
from types import SimpleNamespace

from langgraph.errors import GraphInterrupt
import pytest

from assessment_root.delegation import Allocation, ResearcherDelegationMiddleware
from assessment_root.runtime_control import RootRuntimeControl


def _stop_client(execution_id: str = "exec-stop-1") -> SimpleNamespace:
    return SimpleNamespace(
        heartbeat=lambda: None,
        root_control=lambda: {
            "targetRunId": execution_id,
            "state": "STOP_REQUESTED",
            "requestId": "req-stop-1",
        },
        context=lambda: {"budgetState": {"status": "OK", "limits": {}, "cumulativeUsage": {}}},
    )


def test_root_runtime_control_stops_before_tool_call_when_stop_requested(monkeypatch) -> None:
    """RootRuntimeControl must interrupt in wrap_tool_call before executing the next tool."""
    import assessment_root.runtime_control as runtime_control_mod

    monkeypatch.setattr(
        runtime_control_mod,
        "interrupt",
        lambda payload: (_ for _ in ()).throw(GraphInterrupt((payload,))),
    )
    client = _stop_client("exec-stop-1")
    control = RootRuntimeControl(client, "exec-stop-1")
    called = False

    def _handler(_request):
        nonlocal called
        called = True
        return "tool-result"

    req = SimpleNamespace(tool_call={"name": "read_legal_source", "args": {}, "id": "tc-1"})
    with pytest.raises(GraphInterrupt):
        control.wrap_tool_call(req, _handler)
    assert called is False


def test_researcher_middleware_stops_in_after_model_and_wrap_tool_call(monkeypatch) -> None:
    """ResearcherDelegationMiddleware must honor STOP_REQUESTED in after_model and wrap_tool_call."""
    import assessment_root.delegation as delegation_mod

    monkeypatch.setattr(
        delegation_mod,
        "interrupt",
        lambda payload: (_ for _ in ()).throw(GraphInterrupt((payload,))),
    )
    client = _stop_client("exec-stop-2")
    run = SimpleNamespace(execution_id="exec-stop-2", client=client)
    mw = ResearcherDelegationMiddleware(run, Allocation("exec-stop-2"))

    with pytest.raises(GraphInterrupt):
        mw.after_model({"messages": []}, None)

    called = False

    def _handler(_request):
        nonlocal called
        called = True
        return "tool-result"

    req = SimpleNamespace(tool_call={"name": "search_code_text", "args": {}, "id": "tc-2"})
    with pytest.raises(GraphInterrupt):
        mw.wrap_tool_call(req, _handler)
    assert called is False


def test_researcher_middleware_stops_after_acquiring_slot_and_releases_permit(monkeypatch) -> None:
    """STOP_REQUESTED observed after waiting for a model slot must interrupt before dispatch and release the slot."""
    import assessment_root.delegation as delegation_mod

    monkeypatch.setattr(
        delegation_mod,
        "interrupt",
        lambda payload: (_ for _ in ()).throw(GraphInterrupt((payload,))),
    )
    client = _stop_client("exec-stop-3")
    run = SimpleNamespace(execution_id="exec-stop-3", client=client)
    permits = threading.BoundedSemaphore(1)
    mw = ResearcherDelegationMiddleware(run, Allocation("exec-stop-3"), permits=permits)
    called = False

    def _handler(_request):
        nonlocal called
        called = True
        return "model-result"

    req = SimpleNamespace(tools=[], override=lambda **kw: SimpleNamespace(tools=kw.get("tools", [])))
    with pytest.raises(GraphInterrupt):
        mw.wrap_model_call(req, _handler)
    assert called is False
    # Permit must be released even when GraphInterrupt is raised inside the slot context.
    assert permits.acquire(blocking=False) is True
    permits.release()
