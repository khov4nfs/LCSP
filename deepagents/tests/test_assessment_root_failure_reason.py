"""A failed Root run reports a bounded, customer-safe reason to the API."""

from deepagents.backends import FilesystemBackend
from langgraph.checkpoint.memory import InMemorySaver

from assessment_root.runner import run_assessment_root
from test_assessment_root_agent import ASSESSMENT, FakeClient, RootScriptedModel, complete_root_messages
from tools.common.capabilities.platform.codebase_memory import CodebaseMemoryIndexError


class CapturingClient(FakeClient):
    def __init__(self) -> None:
        super().__init__()
        self.finishes: list[tuple[str, dict]] = []

    def finish(self, state, **metadata):
        self.finishes.append((state, metadata))
        return super().finish(state, **metadata)


def test_failed_run_reports_a_bounded_reason() -> None:
    def failing_backend_factory(*_):
        raise CodebaseMemoryIndexError(
            "codebase-memory-mcp: /workspace/runtime/codebase-memory: ancestry component validation failed"
        )

    client = CapturingClient()
    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=failing_backend_factory,
        model=RootScriptedModel(responses=complete_root_messages()),
    )

    assert result["state"] == "FAILED"
    state, metadata = client.finishes[-1]
    assert state == "FAILED"
    assert metadata["reason"] == "REPOSITORY_INDEX_FAILED"
    assert "workspace" not in repr(metadata)


def test_successful_run_sends_no_reason(tmp_path) -> None:
    client = CapturingClient()
    backend = FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda *_: (backend, None),
        model=RootScriptedModel(responses=complete_root_messages()),
        checkpointer=InMemorySaver(),
        governance=(),
    )
    assert result["state"] == "SUCCEEDED"
    state, metadata = client.finishes[-1]
    assert state == "SUCCEEDED"
    assert metadata.get("reason") is None


def test_recovery_required_failure_reports_the_flag_and_a_reason(tmp_path) -> None:
    class RecoveredClient(CapturingClient):
        def claim(self, assessment_id):
            return {**super().claim(assessment_id), "recoveredExecution": True}

    client = RecoveredClient()
    backend = FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda *_: (backend, None),
        model=RootScriptedModel(responses=complete_root_messages()),
        checkpointer=InMemorySaver(),
        governance=(),
    )

    assert result["errorType"] == "NativeRootRecoveryRequired"
    state, metadata = client.finishes[-1]
    assert state == "FAILED"
    assert metadata["recovery_required"] is True
    # The recovery marker is an uncertain-work failure, not a platform fault: it carries a bounded reason.
    assert metadata["reason"] == "INTERNAL_ERROR"
