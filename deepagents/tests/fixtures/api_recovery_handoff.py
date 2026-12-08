"""Cross-process worker recovery fixture against the live NestJS internal API."""

from __future__ import annotations

import os
import sys
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from langchain_core.messages import AIMessage
from middleware.api_capability_recovery import ApiCapabilityRecoveryStore
from middleware.envelope_encryption import WorkerEnvelopeKeyring
from middleware.usage_metering import AgentRunState
from tools.common.capabilities.platform.api_client import WorkerApiClient


def main() -> None:
    mode, admission_id, invocation_id, run_id = sys.argv[1:5]
    client = WorkerApiClient(os.environ["LCSP_API_BASE_URL"], os.environ["LCSP_WORKER_API_KEY"])
    if mode == "telemetry":
        # Why: Exercise the real worker serializer and HTTP client against NestJS without a local journal.
        # How: Submit STARTED through AgentRunState, then inspect the server row in the Node test.
        # Invariant: The Python process writes no worker SQLite file before receiving the API ACK.
        os.environ["USAGE_TELEMETRY_BACKEND"] = "API"
        # Match the canonical execution role so the worker emits its recorded assessment feature.
        state = AgentRunState(run_id=run_id, assessment_id=admission_id, agent_role="assessment-root", api_client=client)
        state.record_attempt(SimpleNamespace(provider="anthropic", model_name="claude-sonnet-4-6"), invocation_id, "STARTED")
        print("TELEMETRY_OK")
        return
    store = ApiCapabilityRecoveryStore(client, WorkerEnvelopeKeyring.from_env())
    if mode == "write":
        store.record_in_flight_admission({
            "admissionId": admission_id, "invocationId": invocation_id, "runId": run_id,
            "capabilityToken": "test-capability-12345678901234567890123456789012",
        })
        store.record_model_response(admission_id, invocation_id, run_id, "step-1", {"result": "paid-answer"},
                                    datetime.now(timezone.utc) + timedelta(hours=1))
        store.record_usage_evidence(invocation_id, {"inputTokens": 2, "outputTokens": 3, "totalTokens": 5})
        # The origin index is invocation-owned and must survive replacement of this Python process.
        store.record_physical_tool_call_causation(run_id, invocation_id, AIMessage(content="", tool_calls=[{"id": "tool-cross-process", "name": "fixture", "args": {}}]))
        print("WRITE_OK")
    elif mode == "read-pending":
        admission = store.get_in_flight_admission(admission_id)
        pending = store.get_pending_model_response_record(admission_id, invocation_id, run_id)
        assert admission is not None and admission["invocationId"] == invocation_id
        assert pending is not None and pending["response"] == {"result": "paid-answer"}
        assert store.get_usage_evidence(invocation_id) == {"inputTokens": 2, "outputTokens": 3, "totalTokens": 5}
        assert store.get_terminal_model_response_record(run_id, "step-1") is None
        # A fresh process uses the production HTTP lookup, without restoring a worker-local database.
        assert store.find_physical_invocation_for_tool_call(run_id, "tool-cross-process") == invocation_id
        print("PENDING_OK")
    elif mode == "read-terminal":
        store.mark_model_response_terminal(admission_id)
        record = store.get_terminal_model_response_record(run_id, "step-1")
        assert record is not None and record["response"] == {"result": "paid-answer"}
        print("TERMINAL_OK")
    else:
        raise ValueError("Unsupported recovery fixture mode")


if __name__ == "__main__":
    main()
