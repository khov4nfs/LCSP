"""Run one execution of an assessment's Root: claim -> bind thread -> invoke -> settle execution."""

from __future__ import annotations

import contextlib
from collections.abc import Mapping
from dataclasses import replace
import threading
import time
import traceback
import uuid
from typing import Any, Callable

from langchain_core.callbacks import BaseCallbackHandler
from langchain_core.messages import AIMessage
from langgraph.types import Command

from assessment_root.agent import ASSESSMENT_ARTIFACT_ROOT, create_assessment_root_agent
from assessment_root.delegation import current_allocation
from assessment_root.failure_reasons import (
    RUNTIME_FAILURE_REASONS,
    NativeCheckpointAuthorizationError,
    classify_runtime_failure,
    model_refusal_log_fields,
)
from evals.run_manifest import save_runtime_manifest, settle_runtime_manifest
from pathlib import Path
import os
from assessment_root.client import AssessmentApiError, AssessmentRuntimeClient
from assessment_root.tools import RootRun, SearchTrace, is_reviewable_human_answer
from assessment_root.runtime_control import RootRuntimeControl
from middleware.failure_policy import (
    AgentRunBudgetExceeded,
    is_retryable_provider_interruption,
    paid_retry_is_safe,
)
from middleware.usage_metering import active_agent_run_state, activate_agent_run_state
from tools.common.capabilities.platform.api_client import WorkerCallbackError
from orchestration.agent_stream import (
    active_agent_stream, AgentStreamSession, BufferedAgentStreamEmitter,
    activate_agent_stream, publish_agent_stream_event,
)
from orchestration.graph_execution import agent_graph_config
from orchestration.workflow_monitor import workflow_callbacks
from runtime_instruction_bundle import instruction_content_digest, production_runtime_bundle, root_research_bundle_pin
from tools.common.capabilities.platform.logging import get_logger

logger = get_logger(__name__)

# Execution states the runtime may report (values are API-owned; Python never derives lifecycle).
EXECUTION_SUCCEEDED = "SUCCEEDED"
EXECUTION_FAILED = "FAILED"
EXECUTION_INTERRUPTED = "INTERRUPTED"
EXECUTION_PAUSED = "PAUSED"


class NativeRootRecoveryRequired(RuntimeError):
    """Unfinished crash recovery requires operator consent before any uncertain model/tool step is repeated."""

# Customer-safe activity label keys (catalog keys, never agent/provider text).
LABEL_TASK_STARTED = "assessment.activity.taskStarted"
LABEL_TASK_FINISHED = "assessment.activity.taskFinished"

_START_MESSAGE = (
    "Start (or resume) this assessment. Call get_assessment_context first, then work through "
    "only the AssessmentRules in the current authorized audit request."
)


class TaskLineage(BaseCallbackHandler):
    """Reports native ``task()`` delegations as SUBAGENT activity with execution lineage.

    Each delegated task gets its own execution ID under its parent agent; the API checks that the
    chain ends at the Root's lease and derives thread/actor/sequence itself.
    """

    def __init__(self, client: AssessmentRuntimeClient, root_execution_id: str) -> None:
        self._client = client
        self._root = root_execution_id
        self._tasks: dict[str, tuple[str, str, str]] = {}

    def _emit(self, execution_id: str, task_id: str, parent_id: str, label: str) -> None:
        """Business purpose: Publish one delegated task lifecycle step for the Assessment timeline.

        Business rules:
        - Identity and parent come from runtime lineage; no question or report content is sent.
        Execution flow:
        1. Post the subagent task activity with its execution, parent and label.
        Failure cases:
        - An API rejection is logged and does not stop the assessment.
        Side effects:
        - Persists one activity event through the worker API.
        """
        try:
            self._client.post_activity(
                {
                    "executionId": execution_id,
                    "parentExecutionId": parent_id,
                    "taskId": task_id,
                    "actorType": "SUBAGENT",
                    "kind": "TASK",
                    "labelKey": label,
                }
            )
        except AssessmentApiError as error:  # activity is best-effort observability
            logger.warning("ASSESSMENT_TASK_ACTIVITY_REJECTED", code=error.code)

    def on_tool_start(self, serialized, input_str, *, run_id, **kwargs):  # noqa: ANN001
        """Business purpose: Observe native planning and delegated Root work without exposing tool inputs.

        Business rules:
        - Record planning invocation metadata only; never publish todo contents.
        - Associate each delegated task with a child execution under the agent that delegated it, ending at the claimed Root.
        Execution flow:
        1. Identify the native tool from its serialized metadata.
        2. Publish bounded planning telemetry for the planning tool.
        3. For a task delegation, allocate child lineage and emit its start activity.
        Failure cases:
        - Ignore unrelated or unnamed tools; rejected task activity is logged by the best-effort emitter.
        Side effects:
        - Publishes planning telemetry or records child lineage and sends start activity.
        """
        name = (serialized or {}).get("name")
        # Planning is observed at the native tool callback; never export todo text.
        if name == "write_todos":
            publish_agent_stream_event("CUSTOM_PROGRESS", status="RUNNING", data={
                "activity_kind": "HARNESS_PLANNING_INVOCATION", "durability": "DURABLE",
                "callback_id": str(run_id),
            })
        if name != "task":
            return
        # The delegation middleware binds the child identity around this call.
        allocation = current_allocation()
        child = allocation.execution_id if allocation else str(uuid.uuid4())
        parent = allocation.parent.execution_id if allocation and allocation.parent else self._root
        task_id = str(kwargs.get("tool_call_id") or run_id)[:200]
        self._tasks[str(run_id)] = (child, task_id, parent)
        self._emit(child, task_id, parent, LABEL_TASK_STARTED)

    def on_tool_end(self, output, *, run_id, **kwargs):  # noqa: ANN001
        """Business purpose: Close the lineage of a delegated task when its call returns.

        Business rules:
        - Only a previously started task is closed, once; its output is not read.
        Execution flow:
        1. Remove the stored lineage and publish the finished label.
        Failure cases:
        - Other tools and repeated callbacks publish nothing.
        Side effects:
        - May persist one activity event through the worker API.
        """
        entry = self._tasks.pop(str(run_id), None)
        if entry:
            self._emit(*entry, LABEL_TASK_FINISHED)

    def on_tool_error(self, error, *, run_id, **kwargs):  # noqa: ANN001
        self.on_tool_end(None, run_id=run_id)


BackendFactory = Callable[[dict[str, Any], dict[str, Any]], tuple[Any, Any]]


@contextlib.contextmanager
def _root_telemetry(claim: dict[str, Any]):
    """Business purpose: Bind one claimed Root execution to its usage and stream authority.

    Business rules:
    - The API claim supplies both the execution ID and lease token; a transport event must not supply either authority.
    - Every governed model attempt must retain the claimed lease token so billing admission can validate the active Root run.
    Execution flow:
    1. Build an optional stream session under the claimed execution identity.
    2. Copy the active usage state and attach the server-claimed execution ID and lease token.
    3. Emit boundary lifecycle events while the bound state is active.
    Failure cases:
    - A missing claim identity or downstream failure propagates; no model call receives a fabricated lease.
    Side effects:
    - Temporarily binds context-local usage and stream state and may publish lifecycle telemetry.
    """
    state = active_agent_run_state()
    parent = active_agent_stream.get()
    session = None
    if state is not None and state.api_client is not None and parent is not None:
        session = AgentStreamSession(
            assessment_id=claim["assessmentId"], run_id=claim["executionId"],
            correlation_id=parent.correlation_id, boundary_name=parent.boundary_name,
            emit_payload=BufferedAgentStreamEmitter(
                lambda payload: state.api_client.post_agent_stream_event(
                    payload, lease_token=claim["leaseToken"],
                ),
            ),
        )
    # Why: A dataclass copy drops dynamically attached fields; without the claimed lease, billing rejects every Root model call before admission.
    # How: Bind the server's lease token to the per-execution usage state after replacing its transport run ID.
    # Invariant: This token comes only from the successful API claim and is never guessed from the broker command.
    claimed_state = replace(state, run_id=claim["executionId"]) if state else None
    if claimed_state is not None:
        claimed_state.execution_lease_token = claim["leaseToken"]
    with activate_agent_run_state(claimed_state), activate_agent_stream(session):
        publish_agent_stream_event("BOUNDARY_STARTED", status="RUNNING")
        try:
            yield
        except Exception as error:
            publish_agent_stream_event("BOUNDARY_FAILED", status="FAILED", data={"exception_type": type(error).__name__})
            raise
        else:
            publish_agent_stream_event("BOUNDARY_COMPLETED", status="COMPLETED")



def _blocked_wait_tool_replay_allowed(saved: Any, context: dict[str, Any]) -> bool:
    """Business purpose: Repair a committed unavailability report whose native wait was not persisted.

    Business rules:
    - BLOCKED recovery may replay only existing-request unavailability reports or the governed wait tool.
    - The saved next node must be tools, and every saved call must reference current open dependencies.
    - Replay receives a static stop before model invocation; no new investigation or question is authorized.
    Execution flow:
    1. Check the blocked lifecycle and exclusive native tool-node continuation.
    2. Inspect saved assistant calls and validate their bounded existing-request arguments.
    3. Return whether tool-only recovery may proceed after checkpoint ancestry authorization.
    Failure cases:
    - Missing messages, foreign requests, other tools, malformed arguments or mixed node work returns false.
    Side effects:
    - Pure checkpoint inspection; creates no model call, report, fact, question or lifecycle transition.
    """
    if (context["lifecycleState"] != "BLOCKED" or tuple(saved.next) != ("tools",)
            or not saved.tasks or any(task.name != "tools" for task in saved.tasks)):
        return False
    messages = (saved.values or {}).get("messages", [])
    response = messages[-1] if messages else None
    if not isinstance(response, AIMessage) or not response.tool_calls:
        return False
    request_ids = set(context["openHumanRequestIds"])
    for call in response.tool_calls:
        args = call.get("args")
        if not isinstance(args, dict):
            return False
        if call.get("name") == "wait_for_human_requests":
            if args:
                return False
        elif call.get("name") == "report_existing_human_fact_unresolvable":
            if (set(args) != {"request_id", "unavailability_rationale", "evidence_ids"}
                    or args["request_id"] not in request_ids
                    or not isinstance(args["unavailability_rationale"], str)
                    or not args["unavailability_rationale"].strip()
                    or not isinstance(args["evidence_ids"], list) or not args["evidence_ids"]
                    or any(not isinstance(value, str) or not value for value in args["evidence_ids"])):
                return False
        else:
            return False
    return True


def _review_checkpoint_recovery_authorized(agent: Any, saved: Any, claim: dict[str, Any],
                                          context: dict[str, Any], run: RootRun) -> bool:
    """Business purpose: Recover native work or a committed wait after an authorized unknown-answer review fails.

    Business rules:
    - A failed retry may continue only its exact server-bound checkpoint and API-identified prior producer.
    - A newer unsettled wait requires same-execution recovery and matching producer metadata until the server-bound checkpoint.
    - Open dependencies retain their original unknown answer, revision and absence of a resolved fact.
    - The ancestry matches the exact selected-audit checkpoint thread, audit identity and source pins.
    - Only the original wait may predate unrelated accepted facts; legacy checkpoints retain an absent audit identity.
    - BLOCKED unfinished work permits only existing-report/wait calls with a static stop before model invocation.
    Execution flow:
    1. Validate persisted review authority, current audit/thread binding, open dependencies and pending-work shape.
    2. Match the server-bound checkpoint producer and any newer recovered execution checkpoints.
    3. Follow at most sixty-four native snapshots to prove ancestry to the original review checkpoint.
    Failure cases:
    - Missing authority, changed revisions, foreign provenance, unrelated ancestry or a bounded-history miss returns false.
    Side effects:
    - Read-only checkpoint retrieval; permits settlement of pending waits or explicitly authorized unfinished review replay.
    """
    authorized = claim.get("humanAnswerReviewCheckpointId")
    expected = claim.get("resumeCheckpointId")
    actual = (saved.config or {}).get("configurable", {}).get("checkpoint_id")
    if (not isinstance(authorized, str) or not authorized or not isinstance(expected, str) or not expected
            or not isinstance(actual, str) or context["lifecycleState"] not in {"WAITING_FOR_HUMAN", "BLOCKED"}):
        return False
    exact_bound_retry = actual == expected and expected != authorized
    unsettled_wait = actual != expected and claim.get("recoveredExecution") is True
    if not exact_bound_retry and not unsettled_wait:
        return False
    request_ids = set(context["openHumanRequestIds"])
    pending = [item for task in saved.tasks for item in task.interrupts]
    if not request_ids or any("controlRequestId" in item.value for item in pending):
        return False
    if pending:
        if any(not isinstance(item.value.get("requestIds"), list) for item in pending):
            return False
        if {request_id for item in pending for request_id in item.value["requestIds"]} != request_ids:
            return False
    elif not saved.next:
        return False
    elif context["lifecycleState"] == "BLOCKED":
        if not _blocked_wait_tool_replay_allowed(saved, context):
            return False
    elif not exact_bound_retry or claim.get("humanAnswerReviewRequired") is not True:
        return False
    rows = {row["requestId"]: row for row in context.get("humanRequests", [])}
    for request_id in request_ids:
        row = rows.get(request_id)
        answers = row.get("answers", []) if row else []
        latest = answers[-1] if answers else {}
        if (not row or row.get("status") != "OPEN" or row.get("resolvedFactId") is not None
                or row.get("checkpointId") != authorized or latest.get("checkpointId") != authorized
                # An uncertainty-held proposal can be read on the same bound review path.
                or not is_reviewable_human_answer(latest)
                or latest.get("requestRevision") != row.get("requestRevision")):
            return False
    prior_producer = claim.get("humanAnswerReviewExecutionId")
    if expected != authorized and (not isinstance(prior_producer, str) or not prior_producer):
        return False
    audit_request_id = (run.audit_request or {}).get("requestId")
    checkpoint_thread_id = claim.get("checkpointThreadId", run.thread_id)
    if checkpoint_thread_id != (audit_request_id or run.thread_id):
        return False
    provenance = {"assessment_id": run.assessment_id, "assessment_root_audit_request_id": audit_request_id,
                  "rule_set_version_id": run.pins["ruleSetVersionId"],
                  "repository_snapshot_id": run.pins["repositorySnapshotId"],
                  "repository_commit": run.pins["repositoryCommit"], "source_path_prefix": run.source_path_prefix,
                  **({"repository_set_digest": run.repository_set_digest} if run.repository_set_digest else {}),
                  **({"tenant_id": run.tenant_id} if run.tenant_id is not None else {})}
    # The same research identity must survive every ancestor in a recovered review chain.
    research_pin = root_research_bundle_pin()
    current = saved
    visited: set[str] = set()
    bound_seen = False
    for _ in range(64):
        configurable = (current.config or {}).get("configurable", {})
        checkpoint = configurable.get("checkpoint_id")
        metadata = current.metadata or {}
        if (configurable.get("thread_id") != checkpoint_thread_id or configurable.get("checkpoint_ns", "") != ""
                or not isinstance(checkpoint, str) or checkpoint in visited
                or metadata.get("root_research_bundle_sha256") != research_pin
                or any(metadata.get(key) != value for key, value in provenance.items())):
            return False
        metadata_case = metadata.get("case_revision")
        if (not isinstance(metadata_case, int) or isinstance(metadata_case, bool)
                or (checkpoint == authorized and not 0 <= metadata_case <= run.case_revision)
                or (checkpoint != authorized and metadata_case != run.case_revision)):
            return False
        if checkpoint == expected:
            if expected != authorized and metadata.get("assessment_root_execution_id") != prior_producer:
                return False
            bound_seen = True
        elif not bound_seen and metadata.get("assessment_root_execution_id") != run.execution_id:
            return False
        if checkpoint == authorized:
            return bool(visited) and bound_seen
        visited.add(checkpoint)
        parent = current.parent_config
        parent_fields = (parent or {}).get("configurable", {})
        if (parent_fields.get("thread_id") != checkpoint_thread_id or parent_fields.get("checkpoint_ns", "") != ""
                or not isinstance(parent_fields.get("checkpoint_id"), str)):
            return False
        current = agent.get_state(parent)
    return False


def _validate_resumed_checkpoint_scope(
    saved: Any,
    *,
    assessment_id: str,
    run: RootRun,
    claim: dict[str, Any],
    audit_request_id: str | None,
    expected_thread_id: str,
    expected_checkpoint_id: str | None,
    human_wait_recovery: bool,
) -> None:
    """Business purpose: Fail closed on any foreign, corrupted, or unverified checkpoint state before graph invocation or replay.

    Business rules:
    - Enforces configurable thread and root namespace isolation alongside assessment, audit request, source prefix, repository pins, and rule-set version.
    - Rejects null, non-mapping, missing, or malformed checkpoint metadata rather than skipping missing keys.
    - Permits pre-tenant legacy checkpoints ONLY when server-authoritative `resumeCheckpointId` ownership and all core pins match without ambiguity.
    - Validates checkpointed summary messages and offload history paths against current assessment/tenant pins before loading context.
    - Native-evicted governed JSON must match its checkpointed receipt before scope validation; untrusted scratch bytes never supply authority.

    Execution flow:
    1. Validate configurable `thread_id` and empty `checkpoint_ns`.
    2. Validate presence, type, and exact match of core identity and pin fields in `saved.metadata` plus tenant ownership rules.
    3. Verify receipt-bound native tool artifacts and checkpoint message scope.
    4. Verify checkpointed `_summarization_event` and offload history file scope when present on `saved.values`.

    Failure cases:
    - Any mismatch, malformed metadata, missing required field, ambiguous legacy ownership, or cross-scope summary/offload artifact raises `RuntimeError`.

    Side effects:
    - Read-only inspection over `saved` and optional read-only backend check of offload history paths; performs no graph invoke or domain write.
    """
    saved_config = getattr(saved, "config", None)
    if not isinstance(saved_config, Mapping) or not isinstance(saved_config.get("configurable"), Mapping):
        raise NativeCheckpointAuthorizationError("native Root checkpoint config is malformed")
    configurable = saved_config["configurable"]
    actual = configurable.get("checkpoint_id")
    if not actual:
        return
    if configurable.get("thread_id") != expected_thread_id:
        raise NativeCheckpointAuthorizationError("native Root checkpoint thread does not match the authorized audit request")
    if configurable.get("checkpoint_ns", "") != "":
        raise NativeCheckpointAuthorizationError("native Root checkpoint namespace must remain root-empty")
    if claim.get("assessmentId") != assessment_id:
        raise NativeCheckpointAuthorizationError("server claim assessmentId does not match active assessment")
    if "checkpointNamespace" in claim and claim.get("checkpointNamespace") != assessment_id:
        raise NativeCheckpointAuthorizationError("server claim checkpointNamespace does not match active assessment")

    raw_meta = getattr(saved, "metadata", None)
    if not isinstance(raw_meta, Mapping) or len(raw_meta) == 0:
        raise NativeCheckpointAuthorizationError("native Root checkpoint metadata is missing or empty")
    saved_metadata = raw_meta
    # Research checkpoints cannot cross candidate arms or enter ordinary execution.
    if saved_metadata.get("root_research_bundle_sha256") != root_research_bundle_pin():
        raise NativeCheckpointAuthorizationError("native Root research harness checkpoint pin mismatch")

    required_core = (
        ("assessment_id", assessment_id),
        ("rule_set_version_id", run.pins["ruleSetVersionId"]),
        ("repository_snapshot_id", run.pins["repositorySnapshotId"]),
        ("repository_commit", run.pins["repositoryCommit"]),
    )
    for key, expected_val in required_core:
        val = saved_metadata.get(key)
        if not isinstance(val, str) or not val or val != expected_val:
            raise NativeCheckpointAuthorizationError(f"native Root checkpoint {key} is missing or does not match the assessment")

    if "source_path_prefix" in saved_metadata:
        if saved_metadata.get("source_path_prefix") != run.source_path_prefix:
            raise NativeCheckpointAuthorizationError("native Root checkpoint source scope does not match the assessment")
    elif run.source_path_prefix is not None:
        raise NativeCheckpointAuthorizationError("native Root checkpoint source scope metadata is missing")

    if "assessment_root_audit_request_id" in saved_metadata:
        if saved_metadata.get("assessment_root_audit_request_id") != audit_request_id:
            raise NativeCheckpointAuthorizationError("native Root checkpoint audit scope does not match the assessment")
    elif audit_request_id is not None:
        raise NativeCheckpointAuthorizationError("native Root checkpoint audit scope metadata is missing")

    if run.repository_set_digest is not None:
        if saved_metadata.get("repository_set_digest") != run.repository_set_digest:
            raise NativeCheckpointAuthorizationError("native Root checkpoint repository set digest does not match the assessment")
    elif "repository_set_digest" in saved_metadata and saved_metadata.get("repository_set_digest") is not None:
        raise NativeCheckpointAuthorizationError("native Root checkpoint repository set digest is unexpected for single-repo run")

    if "case_revision" in saved_metadata:
        meta_case_rev = saved_metadata.get("case_revision")
        if isinstance(meta_case_rev, bool) or not isinstance(meta_case_rev, int) or meta_case_rev < 0 or meta_case_rev > run.case_revision:
            raise NativeCheckpointAuthorizationError("native Root checkpoint case_revision is invalid or ahead of authoritative state")

    has_tenant_meta = "tenant_id" in saved_metadata
    meta_tenant = saved_metadata.get("tenant_id")
    meta_owner = saved_metadata.get("owner_id") or saved_metadata.get("workspace_id")
    if run.tenant_id is not None:
        if meta_owner is not None and meta_owner != run.tenant_id:
            raise NativeCheckpointAuthorizationError("native Root checkpoint ownership does not match the assessment tenant")
        if has_tenant_meta:
            if not isinstance(meta_tenant, str) or not meta_tenant or meta_tenant != run.tenant_id:
                raise NativeCheckpointAuthorizationError("native Root checkpoint tenant identity does not match the assessment")
        else:
            # Legacy pre-P19 checkpoint without tenant_id metadata: require exact server-bound checkpoint ID.
            verified_legacy_ownership = (
                expected_checkpoint_id is not None
                and actual == expected_checkpoint_id
                and claim.get("assessmentId") == assessment_id
            )
            if not verified_legacy_ownership:
                raise NativeCheckpointAuthorizationError("native Root checkpoint lacks verifiable tenant ownership")
    elif (has_tenant_meta and meta_tenant is not None) or meta_owner is not None:
        raise NativeCheckpointAuthorizationError("native Root checkpoint contains unbound tenant identity")

    del human_wait_recovery

    values = getattr(saved, "values", None)
    if isinstance(values, Mapping):
        from middleware.working_context_policy import (
            assert_working_context_authority_preservation,
            classify_critical_legal_evidence_context,
            recover_authoritative_offloads,
            validate_offload_history_scope,
        )

        expected_pins = {
            "assessmentId": assessment_id,
            **({"tenantId": run.tenant_id} if run.tenant_id is not None else {}),
        }
        msgs = values.get("messages") or []
        if msgs:
            # Scope-check the original authority, not the clipped native preview.
            # Do not inject the recovered payload into the graph or checkpoint.
            try:
                authority_view = recover_authoritative_offloads(
                    msgs, run.backend, artifacts_root=ASSESSMENT_ARTIFACT_ROOT,
                )
            except AssertionError as exc:
                raise NativeCheckpointAuthorizationError(f"native Root checkpoint authority recovery failed: {exc}") from exc
            classified = classify_critical_legal_evidence_context(authority_view, required_pins=expected_pins)
            if classified["foreignContamination"]:
                raise NativeCheckpointAuthorizationError(
                    "native Root checkpoint messages contain foreign scope contamination: "
                    + ", ".join(classified["foreignContamination"])
                )
        event = values.get("_summarization_event")
        if isinstance(event, Mapping):
            summary_msg = event.get("summary_message")
            summary_content = getattr(summary_msg, "content", None) if summary_msg is not None else None
            if isinstance(summary_content, str) and summary_content.strip():
                try:
                    assert_working_context_authority_preservation(
                        summary_content,
                        list(msgs),
                        required_pins=expected_pins,
                    )
                except AssertionError as exc:
                    raise NativeCheckpointAuthorizationError(f"native Root checkpoint summary failed scope isolation: {exc}") from exc
            offload_path = event.get("file_path")
            if offload_path:
                try:
                    validate_offload_history_scope(
                        run.backend,
                        offload_path,
                        required_pins=expected_pins,
                        require_readable=True,
                    )
                except AssertionError as exc:
                    raise NativeCheckpointAuthorizationError(f"native Root checkpoint offload history failed scope isolation: {exc}") from exc


def run_assessment_root(
    client: AssessmentRuntimeClient,
    assessment_id: str,
    *,
    backend_factory: BackendFactory,
    model: Any | None = None,
    checkpointer: Any | None = None,
    store: Any | None = None,
    governance: Any | None = None,
    extra_callbacks: list[Any] | None = None,
    delegation_enabled: bool = True,
) -> dict[str, Any]:
    """Business purpose: Investigate one customer assessment on its server-owned durable thread.

    Business rules:
    - Claim authority owns execution identity; a concurrent held lease cannot start duplicate work.
    - Benchmark callers may disable the native delegate for both initial and resumed trials; production retains the default.
    - An unclean running Root may settle proven HITL/Stop/COMPLETE, but unfinished model/tool work fails closed for operator replay.
    - Resume native pending work only when the claim binds its exact checkpoint, or when an existing
      server-authorized transport or human-wait recovery applies; an unbound checkpoint is rejected.
    - A leased human-wait recovery with an open server request may replay unfinished native work
      to persist its interrupt after the human-request side effect committed before a crash.
    - Native checkpoints must retain the same audit identity and immutable source prefix; missing legacy metadata means null only.
    - A failed execution resumes under a new execution identity on the same thread, and success
      requires authoritative COMPLETE.
    - Proven review recovery settles pending waits without invocation; an exact server-bound failed checkpoint
      with unfinished work may continue under validated original answer authority and a new retry execution.
    - Only an explicit server review claim whose latest unknown answers bind the pending checkpoint may
      resume OPEN dependencies for non-factual investigation; ordinary deliveries retain the human wait.
    - With a checkpointer, persist each superstep before advancing so queued checkpoint puts
      cannot exhaust the executor while waiting for delta writes scheduled by later steps.
    Execution flow:
    1. Claim the execution and load its pinned context under the failure/cleanup boundary.
    2. Hydrate the pinned repository, verify checkpoint binding, and invoke or resume the graph
       with synchronous checkpoint durability before advancing to another step.
    3. Settle success, a durable human/control interrupt, or failure through the runtime API, retaining
       only a server-bound checkpoint or one created by this execution.
    Failure cases:
    - Context, hydration, checkpoint and model failures settle FAILED; pending work with no matching
      server checkpoint authorization is not invoked, and missing decisions cannot become success.
    Side effects:
    - Renews the execution lease, runs governed evidence/decision tools and persists an eligible checkpoint
      with the execution settlement.
    """
    claim = client.claim(assessment_id)
    if claim.get("lifecycleState") == "COMPLETE":
        # Finalization already committed before the crash; only settle its execution acknowledgement.
        client.finish(EXECUTION_SUCCEEDED)
        return {"state": EXECUTION_SUCCEEDED, "executionId": claim["executionId"], "threadId": claim["threadId"], "errorType": None, "checkpointId": None}

    heartbeat_stop = threading.Event()

    def _heartbeat_worker() -> None:
        """Business purpose: Keep the claimed Root execution lease alive while its investigation is running.

        Business rules:
        - Renew only this client’s current execution; the shared stop event ends renewal when the run settles.
        Execution flow:
        1. Wait for the heartbeat interval while watching the stop event.
        2. Attempt to renew the existing execution lease and continue until cleanup signals stop.
        Failure cases:
        - Transient heartbeat failures are best effort; the API remains authoritative for lease and recovery decisions.
        Side effects:
        - Sends heartbeat requests; does not create another execution, model call or decision.
        """
        while not heartbeat_stop.wait(60.0):
            try:
                client.heartbeat()
            except Exception:
                pass

    heartbeat_thread = threading.Thread(target=_heartbeat_worker, daemon=True)
    heartbeat_thread.start()

    final_state = EXECUTION_FAILED
    error_type: str | None = None
    failure_reason: str | None = None
    run: RootRun | None = None
    agent: Any | None = None
    graph_config: dict[str, Any] | None = None
    checkpoint_id: str | None = None
    starting_checkpoint_id: str | None = None
    retry_from_checkpoint = False
    checkpoint_authorized = False
    human_wait_recovery = False
    graph_invoke_started = False
    blocked_tool_replay = False
    request_ids: list[str] | None = None
    control_request_id: str | None = None
    pause_reason: str | None = None
    try:
        if claim.get("assessmentId") != assessment_id:
            raise NativeCheckpointAuthorizationError("server claim assessmentId does not match requested assessment")
        if "checkpointNamespace" in claim and claim.get("checkpointNamespace") != assessment_id:
            raise NativeCheckpointAuthorizationError("server claim checkpointNamespace does not match requested assessment")
        context = client.context()
        if "assessmentId" in context and context.get("assessmentId") != assessment_id:
            raise RuntimeError("API context assessmentId does not match claimed assessment")
        audit_request_id = (context.get("auditRequest") or {}).get("requestId")
        expected_checkpoint_thread_id = audit_request_id or claim["threadId"]
        if claim.get("checkpointThreadId", claim["threadId"]) != expected_checkpoint_thread_id:
            raise NativeCheckpointAuthorizationError("server checkpoint thread does not match the authorized audit request")
        # The factory hydrates the pinned repository for THIS thread and returns the backend
        from orchestration.context import LCSPRunContext

        # Legacy claim/context language fields are tolerated while output stays Vietnamese.
        response_language = "vi"
        backend, activation = backend_factory(claim, context)
        run = RootRun(
            client=client,
            assessment_id=assessment_id,
            thread_id=claim["threadId"],
            execution_id=claim["executionId"],
            backend=backend,
            response_language=response_language,
        )
        run.adopt_context(context)
        # Why: Run the lightweight Phase-2 Group-Level Applicability Gate once per live multi-rule run
        # so assessment-root receives pre-triaged INCLUDE/UNKNOWN vs EXCLUDE hints (~15-20s via Haiku)
        # instead of blindly inspecting all 194 rules sequentially on Opus.
        # How: Guarded to live runs (model is None) with >= 15 authorized rules and wrapped fail-safe;
        # never drops or hides any authorized rule from API coverage.
        if model is None and os.getenv("LCSP_PHASE2_GROUP_GATE", "1").strip() != "0":
            try:
                selected_ids_raw = (run.audit_request or {}).get("selectedRuleIds")
                selected_ids = set(selected_ids_raw) if isinstance(selected_ids_raw, list) and selected_ids_raw else None
                rule_set_payload = client.rule_set()
                total_authorized = (
                    len(selected_ids)
                    if selected_ids is not None
                    else len(rule_set_payload.get("assessmentRules") or [])
                )
                if total_authorized >= 15:
                    from assessment_root.rule_selector import (
                        build_dynamic_intake_clusterer,
                        build_intake_scope_questions,
                        build_phase2_context_summary,
                        evaluate_rule_set_gate,
                        save_stage2_gate_checkpoint,
                    )

                    gate_t0 = time.monotonic()
                    # Feed both the API business context (assessmentName/Description + confirmed facts)
                    # and the Phase-1 repository_scanner AI inventory into the Haiku Group-Level Gate.
                    gate_summary = build_phase2_context_summary(
                        context,
                        code_inventory=getattr(backend, "ai_inventory", None),
                    )
                    gate_result = evaluate_rule_set_gate(
                        rule_set=rule_set_payload,
                        selected_rule_ids=selected_ids,
                        context_summary=gate_summary,
                    )
                    run.phase2_gate_result = gate_result
                    run.phase2_authorized_rule_ids = (
                        set(selected_ids)
                        if selected_ids is not None
                        else {
                            str(r.get("assessmentRuleId"))
                            for r in (rule_set_payload.get("assessmentRules") or [])
                            if isinstance(r, dict) and r.get("assessmentRuleId")
                        }
                    )
                    gate_ms = int((time.monotonic() - gate_t0) * 1000)
                    logger.info(
                        "PHASE2_GROUP_GATE_COMPLETED",
                        assessment_id=assessment_id,
                        total_rules=len(gate_result.decisions),
                        kept_count=len(gate_result.kept_rules),
                        excluded_count=len(gate_result.excluded_rules),
                        failed_groups=list(gate_result.failed_groups),
                        duration_ms=gate_ms,
                    )
                    # Dynamically cluster UNKNOWN rules into high-leverage factual Intake questions (domain-agnostic).
                    unknown_count = sum(1 for v in gate_result.decisions.values() if v == "UNKNOWN")
                    if unknown_count >= 15:
                        intake_t0 = time.monotonic()
                        run.phase2_intake_questions = build_intake_scope_questions(
                            gate_result,
                            context_summary=gate_summary,
                            cluster_fn=build_dynamic_intake_clusterer(),
                            max_questions=8,
                        )
                        logger.info(
                            "PHASE2_DYNAMIC_INTAKE_CLUSTERED",
                            assessment_id=assessment_id,
                            unknown_count=unknown_count,
                            question_count=len(run.phase2_intake_questions),
                            duration_ms=int((time.monotonic() - intake_t0) * 1000),
                        )
                    # Publish live Phase-2 Gate progress to the UI Progress tab without blocking execution on telemetry errors.
                    try:
                        client.post_activity({
                            "executionId": run.execution_id,
                            "actorType": "ROOT",
                            "kind": "PHASE2_GROUP_GATE",
                            "labelKey": f"phase2.gate.completed:total={len(gate_result.decisions)},excluded={len(gate_result.excluded_rules)},kept={len(gate_result.kept_rules)}",
                        })
                    except Exception:
                        pass
                    ckpt_dir = os.getenv("LCSP_SAVE_GATE_CHECKPOINT_DIR", "").strip()
                    if ckpt_dir:
                        save_stage2_gate_checkpoint(
                            Path(ckpt_dir) / assessment_id / "stage2_live_gate.json",
                            gate_result,
                            metadata={
                                "assessmentId": assessment_id,
                                "executionId": run.execution_id,
                                "ruleSetVersionId": run.pins.get("ruleSetVersionId"),
                                "repositoryCommit": run.pins.get("repositoryCommit"),
                                "durationMs": gate_ms,
                                "intakeQuestions": run.phase2_intake_questions,
                            },
                        )
                    # When dynamic Intake HITL is enabled and the user has not answered intake facts yet,
                    # defer P1/P2 parallel Sonnet evaluation until resume so we don't spend Sonnet tokens
                    # on UNKNOWN rules that will be resolved immediately once the user answers on the UI.
                    will_pause_for_intake = (
                        os.getenv("LCSP_PHASE2_DYNAMIC_INTAKE_HITL", "0").strip() == "1"
                        and bool(getattr(run, "phase2_intake_questions", None))
                        and not (context.get("openHumanRequestIds") or [])
                        and not (context.get("facts") or [])
                    )
                    # P1/P2 opt-in parallel Sonnet pre-evaluation over the shared code AI inventory & context.
                    if os.getenv("LCSP_PHASE2_PARALLEL_EVAL", "0").strip() == "1" and not will_pause_for_intake:
                        from assessment_root.batch_evaluator import (
                            run_parallel_rule_group_evaluation,
                            save_parallel_eval_checkpoint,
                        )

                        p2_t0 = time.monotonic()
                        p2_summary = run_parallel_rule_group_evaluation(
                            candidate_rules=list(gate_result.kept_rules),
                            excluded_rules=list(gate_result.excluded_rules),
                            context_summary=gate_summary,
                        )
                        run.phase2_parallel_eval = p2_summary
                        p2_ms = int((time.monotonic() - p2_t0) * 1000)
                        logger.info(
                            "PHASE2_PARALLEL_EVAL_COMPLETED",
                            assessment_id=assessment_id,
                            confirmed_na=len(p2_summary.confirmed_not_applicable),
                            evaluated_items=len(p2_summary.evaluated_items),
                            escalated_to_opus=len(p2_summary.escalated_to_opus),
                            failed_shards=list(p2_summary.failed_shards),
                            duration_ms=p2_ms,
                        )
                        try:
                            client.post_activity({
                                "executionId": run.execution_id,
                                "actorType": "ROOT",
                                "kind": "PHASE2_PARALLEL_EVAL",
                                "labelKey": f"phase2.parallel.completed:confirmedNa={len(p2_summary.confirmed_not_applicable)},evaluated={len(p2_summary.evaluated_items)},escalated={len(p2_summary.escalated_to_opus)}",
                            })
                        except Exception:
                            pass
                        if ckpt_dir:
                            save_parallel_eval_checkpoint(
                                Path(ckpt_dir) / assessment_id / "stage2_parallel_eval.json",
                                p2_summary,
                                metadata={
                                    "assessmentId": assessment_id,
                                    "executionId": run.execution_id,
                                    "durationMs": p2_ms,
                                },
                            )
                        # Opt-in governed fast-path: persist P1-confirmed NOT_APPLICABLE decisions via POST /decisions
                        # when accepted CONFIRMED_FACT records already exist in context.
                        if os.getenv("LCSP_PHASE2_FAST_PATH_COMMIT", "0").strip() == "1":
                            from assessment_root.batch_evaluator import commit_confirmed_not_applicable_decisions

                            rule_versions = {
                                str(r.get("assessmentRuleId")): str(r.get("assessmentRuleVersion") or "")
                                for r in (rule_set_payload.get("assessmentRules") or [])
                                if isinstance(r, dict) and r.get("assessmentRuleId")
                            }
                            fact_ids = [
                                str(f.get("factId"))
                                for f in (context.get("facts") or [])
                                if isinstance(f, dict) and f.get("factId") and f.get("state") == "ACCEPTED"
                            ]
                            accepted_na, failed_na = commit_confirmed_not_applicable_decisions(
                                client=client,
                                run=run,
                                confirmed_items=p2_summary.confirmed_not_applicable,
                                rule_versions=rule_versions,
                                confirmed_fact_ids=fact_ids,
                            )
                            logger.info(
                                "PHASE2_FAST_PATH_NA_COMMITTED",
                                assessment_id=assessment_id,
                                accepted_count=len(accepted_na),
                                failed_count=len(failed_na),
                            )
            except Exception as gate_exc:
                # Fail-safe invariant: transient gate failure must never block or fail the assessment.
                logger.warning(
                    "PHASE2_GROUP_GATE_SKIPPED",
                    assessment_id=assessment_id,
                    error_type=type(gate_exc).__name__,
                )
        claim_tenant = claim.get("tenantId") or claim.get("workspaceId") or claim.get("ownerId")
        if claim_tenant is not None:
            if not isinstance(claim_tenant, str) or not claim_tenant.strip():
                raise RuntimeError("assessment claim tenant scope is malformed")
            claim_tenant_str = claim_tenant.strip()
            if run.tenant_id is not None and claim_tenant_str != run.tenant_id:
                raise RuntimeError("assessment claim tenant identity does not match API context")
            run.tenant_id = claim_tenant_str
        # Candidate overlays are permitted only for explicitly injected offline graph probes.
        # This is an additional restriction, never an authorization to disable production governance.
        research_pin = root_research_bundle_pin()
        if research_pin is not None and (model is None or governance != () or checkpointer is None):
            raise NativeCheckpointAuthorizationError("native Root research harness requires an offline probe")
        # Root submits through the pinned evidence and risk gates. The optional
        # model reviewer belongs to explicit evaluations because an unreadable
        # reviewer response can block production settlement on every resubmission.
        agent = create_assessment_root_agent(
            run=run,
            model=model,
            checkpointer=checkpointer,
            store=store,
            governance=governance,
            middleware=[RootRuntimeControl(client, run.execution_id, run=run)],
            # Preserve the evaluation arm across construction/recovery; no customer-facing toggle.
            delegation_enabled=delegation_enabled,
        )
        # Checkpoint metadata is a historical observation, not an authorization pin.
        # Root construction and inference use this same cached/context-scoped bundle.
        harness_bundle = production_runtime_bundle()
        graph_config = agent_graph_config({
            # Selected requests use their immutable request UUID as an isolated native root thread.
            # The root namespace stays empty; checkpoint_ns is reserved for LangGraph subgraphs.
            "configurable": {
                "thread_id": claim.get("checkpointThreadId") or run.thread_id,
                "checkpoint_ns": "",
            },
            "metadata": {"assessment_id": assessment_id, "assessment_root_execution_id": run.execution_id,
                         "assessment_root_audit_request_id": audit_request_id,
                         **({"tenant_id": run.tenant_id} if run.tenant_id is not None else {}),
                         "rule_set_version_id": run.pins["ruleSetVersionId"],
                         "repository_snapshot_id": run.pins["repositorySnapshotId"],
                         "repository_commit": run.pins["repositoryCommit"], "source_path_prefix": run.source_path_prefix,
                         **({"repository_set_digest": run.repository_set_digest} if run.repository_set_digest else {}),
                         "case_revision": run.case_revision,
                         "runtime_instruction_bundle_id": harness_bundle.bundle_id,
                         "runtime_instruction_bundle_sha256": instruction_content_digest(harness_bundle),
                         **({"root_research_bundle_sha256": research_pin} if research_pin is not None else {})},
            "callbacks": [run.trace, TaskLineage(client, run.execution_id), *(extra_callbacks or []), *workflow_callbacks()],
            "run_name": "lcsp-assessment-root",
        })
        run_context = LCSPRunContext(
            assessment_id=assessment_id,
            thread_id=run.thread_id,
            response_language=response_language,
        )
        with activation or contextlib.nullcontext(), _root_telemetry(claim):
            from runtime_instruction_bundle import runtime_instruction
            packet: Any = {"messages": [{"role": "user", "content": runtime_instruction("assessment-root.resume")}]}
            if checkpointer is not None:
                saved = agent.get_state(graph_config)
                expected = claim.get("resumeCheckpointId")
                actual = saved.config.get("configurable", {}).get("checkpoint_id") if isinstance(getattr(saved, "config", None), Mapping) else None
                starting_checkpoint_id = actual if isinstance(actual, str) else None
                pending = [item for task in getattr(saved, "tasks", ()) for item in getattr(task, "interrupts", ())]
                control_wait = [item for item in pending if "controlRequestId" in item.value]
                # Why: R2 retires NO_PROGRESS_LIMIT_EXCEEDED as a budget pause reason; only call/token/unavailable limits classify as budget_wait.
                # How: Exclude NO_PROGRESS_LIMIT_EXCEEDED from the checkpoint reason allowlist.
                # Invariant: Saved payment and call/token/unavailable interrupts settle EXECUTION_PAUSED.
                budget_wait = [
                    item for item in pending
                    if item.value.get("budgetDenial")
                    or item.value.get("reason") in {
                        "AGENT_BUDGET_REACHED",
                        "BUDGET_EXHAUSTED",
                        "CALL_LIMIT_EXCEEDED",
                        "TOKEN_LIMIT_EXCEEDED",
                        "BUDGET_UNAVAILABLE",
                        "PAYMENT_REQUIRED",
                    }
                ]
                payment_wait = [item for item in pending if item.value.get("reason") == "PAYMENT_REQUIRED"]
                recovered = claim.get("recoveredExecution", False)
                human_wait_recovery = (
                    claim.get("lifecycleState", context.get("lifecycleState"))
                    in {"WAITING_FOR_HUMAN", "BLOCKED"}
                    and bool(context["openHumanRequestIds"])
                    and bool(pending or saved.next)
                )
                if actual:
                    _validate_resumed_checkpoint_scope(
                        saved,
                        assessment_id=assessment_id,
                        run=run,
                        claim=claim,
                        audit_request_id=audit_request_id,
                        expected_thread_id=expected_checkpoint_thread_id,
                        expected_checkpoint_id=expected,
                        human_wait_recovery=human_wait_recovery,
                    )
                review_checkpoint_recovery = _review_checkpoint_recovery_authorized(agent, saved, claim, context, run)
                review_origin = claim.get("humanAnswerReviewCheckpointId")
                if review_origin and (actual != expected or expected != review_origin) and not review_checkpoint_recovery:
                    raise NativeCheckpointAuthorizationError("review recovery checkpoint lacks server-bound ancestry proof")
                if expected and actual != expected and (not recovered or (pending and not control_wait and not budget_wait)) and not review_checkpoint_recovery:
                    raise NativeCheckpointAuthorizationError("server checkpoint binding does not match native Root checkpoint")
                if actual and expected is None and not recovered and not human_wait_recovery:
                    raise NativeCheckpointAuthorizationError("native Root checkpoint has no server checkpoint authorization")
                checkpoint_authorized = (
                    (expected is not None and actual == expected)
                    or bool(recovered)
                    or human_wait_recovery
                )
                if (pending or saved.next) and not actual:
                    raise NativeCheckpointAuthorizationError("native pending work has no checkpoint identity")
                if review_checkpoint_recovery:
                    if pending:
                        # A durable review wait is settled without consuming its interrupt.
                        checkpoint_id = actual
                        request_ids = sorted(context["openHumanRequestIds"])
                        final_state = EXECUTION_INTERRUPTED
                    else:
                        if context["lifecycleState"] == "BLOCKED":
                            # Eligibility was checked inside the ancestry proof; a static model
                            # stop also prevents reasoning if the replayed tool unexpectedly returns.
                            blocked_tool_replay = True
                        else:
                            run.authorize_human_answer_review(
                                {**claim, "resumeCheckpointId": review_origin}, context)
                        packet = None
                elif control_wait and (not expected or recovered):
                    if not checkpoint_authorized:
                        raise NativeCheckpointAuthorizationError("native Stop checkpoint lacks server authorization")
                    # A single Stop can be observed by several parallel researchers.
                    if any(
                        item.value.get("targetExecutionId") != run.execution_id
                        or item.value.get("controlRequestId") != control_wait[0].value["controlRequestId"]
                        for item in control_wait
                    ):
                        raise NativeCheckpointAuthorizationError("native Stop checkpoint does not match server execution")
                    checkpoint_id = actual
                    control_request_id = control_wait[0].value["controlRequestId"]
                    final_state = EXECUTION_PAUSED
                elif budget_wait and (not expected or recovered):
                    if not checkpoint_authorized:
                        raise NativeCheckpointAuthorizationError("native budget pause checkpoint lacks server authorization")
                    # Parallel branches can observe the same budget pause at one checkpoint.
                    if any(item.value.get("targetExecutionId") != run.execution_id for item in budget_wait):
                        raise NativeCheckpointAuthorizationError("native budget pause checkpoint does not match server execution")
                    checkpoint_id = actual
                    pause_reason = budget_wait[0].value["reason"]
                    final_state = EXECUTION_PAUSED
                elif payment_wait:
                    # Why: Adding a fresh user packet at this pending after_model interrupt restarts the paid model node.
                    # How: Resume the exact server-bound native interrupt so execution advances past the settled response.
                    # Invariant: A top-up never authorizes a duplicate provider dispatch for the completed invocation.
                    if any(item.value.get("targetExecutionId") != run.execution_id for item in payment_wait):
                        raise NativeCheckpointAuthorizationError("native payment checkpoint does not match server execution")
                    if not checkpoint_authorized:
                        raise NativeCheckpointAuthorizationError("native payment checkpoint lacks server authorization")
                    # Resume every paid branch with the same verified execution binding.
                    packet = Command(resume={item.id: {"paymentContinued": True} for item in payment_wait})
                elif pending and context["openHumanRequestIds"]:
                    if not checkpoint_authorized:
                        raise NativeCheckpointAuthorizationError("human interrupt checkpoint lacks server authorization")
                    if claim.get("humanAnswerReviewRequired") is True:
                        # An unknown response authorizes review, never factual resolution. The
                        # server and answer audit must bind this exact pending native checkpoint.
                        if not expected or actual != expected:
                            raise NativeCheckpointAuthorizationError("human answer review checkpoint does not match server authority")
                        run.authorize_human_answer_review(claim, context)
                        packet = Command(resume={item.id: {"review": True} for item in pending})
                    else:
                        # Redelivery/crash settlement retains the durable wait without invoking
                        # graph work or consuming its human-resolution interrupt.
                        checkpoint_id = actual
                        request_ids = sorted({request_id for item in pending for request_id in item.value["requestIds"]})
                        final_state = EXECUTION_INTERRUPTED
                elif pending:
                    if not checkpoint_authorized:
                        raise NativeCheckpointAuthorizationError("human resume lacks server checkpoint authorization")
                    packet = Command(resume={item.id: {"resolved": True} for item in pending})
                elif saved.next:
                    # A killed worker resumes native pending work rather than adding a new turn.
                    if not checkpoint_authorized:
                        raise NativeCheckpointAuthorizationError("server checkpoint binding missing for native pending work")
                    packet = None
            if claim.get("checkpointRetryOverride") and not (
                checkpoint_authorized
                and starting_checkpoint_id == claim.get("resumeCheckpointId")
                and packet is None
                and final_state not in {EXECUTION_INTERRUPTED, EXECUTION_PAUSED}
            ):
                # Operator consent covers native pending work only, never a fresh turn or human answer.
                raise NativeRootRecoveryRequired("Override has no runnable work at the authorized checkpoint")
            if final_state not in {EXECUTION_INTERRUPTED, EXECUTION_PAUSED}:
                if claim.get("recoveredExecution") and not human_wait_recovery:
                    raise NativeRootRecoveryRequired("Uncertain native work retained for audited operator replay")
                graph_invoke_started = True
                output = agent.invoke(
                    packet,
                    config=graph_config,
                    context=run_context,
                    durability="sync" if checkpointer is not None else None,
                    **({"interrupt_before": ["model"]} if blocked_tool_replay else {}),
                )
                interrupts = output.get("__interrupt__", ())
                if interrupts:
                    saved = agent.get_state(graph_config)
                    checkpoint_id = saved.config["configurable"]["checkpoint_id"]
                    controls = [item for item in interrupts if "controlRequestId" in item.value]
                    # Why: R2 retires NO_PROGRESS_LIMIT_EXCEEDED as an execution pause reason; only call/token/unavailable limits trigger EXECUTION_PAUSED.
                    # How: Exclude NO_PROGRESS_LIMIT_EXCEEDED from the post-invoke budget_pauses reason set.
                    # Invariant: Genuine payment/budget denials and stop requests settle EXECUTION_PAUSED.
                    budget_pauses = [
                        item for item in interrupts
                        if item.value.get("budgetDenial")
                        or item.value.get("reason") in {
                            "AGENT_BUDGET_REACHED",
                            "BUDGET_EXHAUSTED",
                            "CALL_LIMIT_EXCEEDED",
                            "TOKEN_LIMIT_EXCEEDED",
                            "BUDGET_UNAVAILABLE",
                            "PAYMENT_REQUIRED",
                        }
                    ]
                    if controls:
                        # Record one Stop request even if multiple branches saw its signal.
                        if any(
                            item.value.get("targetExecutionId") != run.execution_id
                            or item.value.get("controlRequestId") != controls[0].value["controlRequestId"]
                            for item in controls
                        ):
                            raise NativeCheckpointAuthorizationError("native Stop checkpoint does not match server execution")
                        control_request_id = controls[0].value["controlRequestId"]
                        final_state = EXECUTION_PAUSED
                    elif budget_pauses:
                        pause_reason = budget_pauses[0].value["reason"]
                        final_state = EXECUTION_PAUSED
                    else:
                        request_ids = sorted({request_id for item in interrupts for request_id in item.value["requestIds"]})
                        final_state = EXECUTION_INTERRUPTED
                else:
                    terminal = client.context()
                    if terminal["openHumanRequestIds"]:
                        raise RuntimeError("open human blockers without a native interrupt")
                    selected_done = (terminal.get("auditRequest") or {}).get("status") == "COMPLETED"
                    if terminal["lifecycleState"] != "COMPLETE" and not selected_done:
                        raise RuntimeError("Root graph ended before authoritative audit completion")
                    final_state = EXECUTION_SUCCEEDED
    except AgentRunBudgetExceeded as budget_error:
        final_state = EXECUTION_PAUSED
        pause_reason = "AGENT_BUDGET_REACHED"
        if (
            checkpointer is not None
            and agent is not None
            and graph_config is not None
            and (checkpoint_authorized or graph_invoke_started)
        ):
            try:
                saved = agent.get_state(graph_config)
                current = (
                    saved.config.get("configurable", {}).get("checkpoint_id")
                    if saved.config
                    else None
                )
                if isinstance(current, str) and current and (
                    checkpoint_authorized
                    or current != starting_checkpoint_id
                ):
                    checkpoint_id = current
            except Exception:
                pass
        logger.info(
            "ASSESSMENT_ROOT_BUDGET_EXCEEDED",
            assessment_id=assessment_id,
            error=str(budget_error),
        )
    except Exception as error:  # noqa: BLE001 - settled as an execution failure below
        final_state = EXECUTION_FAILED
        error_type = type(error).__name__
        failure_reason = classify_runtime_failure(error)
        # A transient error alone never authorizes replay of a paid attempt.
        safe_provider_failure = paid_retry_is_safe(error) and is_retryable_provider_interruption(error)
        # Why: A denied wallet admission is customer-recoverable, but arbitrary worker failures must stay failures.
        # How: Match both the billing HTTP status and canonical problem code before considering a native pause.
        # Invariant: Only a durably captured checkpoint can authorize later customer Continue; no provider call is retried here.
        payment_required = (
            isinstance(error, WorkerCallbackError)
            and error.status_code == 402
            and error.error_code == "BILLING_PAYMENT_REQUIRED"
        )
        if (
            checkpointer is not None
            and agent is not None
            and graph_config is not None
            and (checkpoint_authorized or graph_invoke_started)
        ):
            try:
                saved = agent.get_state(graph_config)
                current = (
                    saved.config.get("configurable", {}).get("checkpoint_id")
                    if saved.config
                    else None
                )
                if isinstance(current, str) and current and (
                    checkpoint_authorized
                    or current != starting_checkpoint_id
                ):
                    checkpoint_id = current
                    # Resume only pending graph work; a completed graph would need a new input.
                    retry_from_checkpoint = (
                        safe_provider_failure
                        and bool(saved.next)
                        and not any(task.interrupts for task in saved.tasks)
                    )
            except Exception as checkpoint_error:  # preserve the original run failure
                logger.warning(
                    "ASSESSMENT_ROOT_FAILURE_CHECKPOINT_CAPTURE_FAILED",
                    error_type=type(checkpoint_error).__name__,
                    assessment_id=assessment_id,
                )
        if payment_required and checkpoint_id:
            final_state = EXECUTION_PAUSED
            pause_reason = "PAYMENT_REQUIRED"
            error_type = None
            failure_reason = None
            logger.info("ASSESSMENT_ROOT_PAYMENT_REQUIRED", assessment_id=assessment_id)
        elif failure_reason == RUNTIME_FAILURE_REASONS["MODEL_REFUSAL"]:
            # Keep the original checkpoint and failure settlement, with only bounded
            # provider metadata in the operator log and a stable reason in the API.
            logger.warning(
                "ASSESSMENT_ROOT_MODEL_REFUSAL",
                assessment_id=assessment_id,
                execution_id=claim["executionId"],
                call_phase=run.instruction_phase.value if run is not None else None,
                **model_refusal_log_fields(error),
            )
        else:
            logger.error(
                "ASSESSMENT_ROOT_RUN_FAILED",
                error_type=error_type,
                error_message=str(error)[:300],
                assessment_id=assessment_id,
                # Plain frames only: a rich traceback would print local variables such as the lease token.
                error_traceback="".join(traceback.format_exception(error))[-2500:],
            )
    finally:
        heartbeat_stop.set()
    if final_state == EXECUTION_INTERRUPTED:
        client.finish(final_state, checkpoint_id=checkpoint_id, request_ids=request_ids)
    elif final_state == EXECUTION_PAUSED:
        client.finish(
            final_state,
            checkpoint_id=checkpoint_id,
            control_request_id=control_request_id,
            reason=pause_reason,
        )
    elif error_type == NativeRootRecoveryRequired.__name__:
        client.finish(EXECUTION_FAILED, checkpoint_id=checkpoint_id, recovery_required=True, reason=failure_reason)
    elif final_state == EXECUTION_FAILED and checkpoint_id and retry_from_checkpoint:
        client.finish(
            final_state, checkpoint_id=checkpoint_id, reason=failure_reason, retry_from_checkpoint=True
        )
    elif final_state == EXECUTION_FAILED and checkpoint_id:
        client.finish(final_state, checkpoint_id=checkpoint_id, reason=failure_reason)
    else:
        client.finish(final_state, reason=failure_reason)
    # The exact resolved prompt/tool configuration is available for every run.
    # Eval receipts are opt-in, immutable and never inferred from checkpoint memory.
    manifest = None
    if run is not None and run.prompt_manifest is not None:
        manifest = settle_runtime_manifest(
            {**run.prompt_manifest, "internalModelManifests": [run.internal_model_manifests[key] for key in sorted(run.internal_model_manifests)]}, selected_skill_hashes=run.used_skill_hashes,
        )
        receipt_dir = os.environ.get("LCSP_EVAL_MANIFEST_DIR")
        if receipt_dir:
            save_runtime_manifest(Path(receipt_dir) / f"{run.execution_id}.json", manifest)
    return {
        "promptManifestSha256": manifest["manifestSha256"] if manifest else None,
        "runtimeToolInventory": list(run.runtime_tool_inventory) if run is not None else [],
        "state": final_state,
        "executionId": claim["executionId"],
        "threadId": claim["threadId"],
        "errorType": error_type,
        "checkpointId": checkpoint_id,
    }
