"""Quota-bounded recursive delegation over the native blocking ``task`` tool (LCSP-442).

Native ``task`` keeps execution, context isolation, subgraph checkpoints and interrupts. This
module only adds a ``quota`` argument, enforces it per agent, and lets researchers reach the
same native tool.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import threading
import time
import uuid
from contextlib import asynccontextmanager, contextmanager, nullcontext
from contextvars import ContextVar
from typing import Any

from deepagents.middleware.subagents import TaskToolSchema
from langchain.agents.middleware import AgentMiddleware
from langchain.tools import ToolRuntime
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.tools import BaseTool, StructuredTool
from langgraph.errors import GraphRecursionError
from langgraph.types import Command, interrupt
from pydantic import Field

from orchestration.workflow_monitor import delegation_observation, record_queue_wait
from tools.common.capabilities.platform.logging import get_logger

MAX_RESEARCHERS_PER_ASSESSMENT = 20
# The wider tree stays off until paid admission is verified with more researchers.
DEFAULT_RESEARCHERS_PER_ASSESSMENT = 4
RESEARCHER_QUOTA_ENV = "LCSP_RESEARCHERS_PER_ASSESSMENT"
# "off" keeps every researcher a leaf, so flat and recursive setups can be benchmarked apart.
RESEARCHER_RECURSION_ENV = "LCSP_RESEARCHER_RECURSION"
# Matches the API's per-wallet in-flight limit (PILOT_MAX_IN_FLIGHT_INVOCATIONS_PER_WALLET).
MAX_CONCURRENT_RESEARCH_MODEL_CALLS = 3
WORKSPACE_DIR = "/.lcsp/agent/research"
logger = get_logger(__name__)


def researchers_per_assessment() -> int:
    """Business purpose: Decide how many researchers one Assessment may hold at the same time.

    Business rules:
    - The ceiling is twenty; the default keeps today's four until an operator raises it.
    Execution flow:
    1. Read the operator setting and clamp it between one and the ceiling.
    Failure cases:
    - A missing or non-numeric setting uses the default.
    Side effects:
    - Reads one environment variable.
    """
    try:
        wanted = int(os.environ.get(RESEARCHER_QUOTA_ENV, DEFAULT_RESEARCHERS_PER_ASSESSMENT))
    except ValueError:
        wanted = DEFAULT_RESEARCHERS_PER_ASSESSMENT
    return max(1, min(wanted, MAX_RESEARCHERS_PER_ASSESSMENT))


def recursion_enabled() -> bool:
    """Business purpose: Let an operator compare flat delegation with recursive delegation.

    Business rules:
    - Recursion is on unless the setting says exactly off.
    Execution flow:
    1. Read the operator setting.
    Failure cases:
    - A missing or unrecognized value keeps recursion on.
    Side effects:
    - Reads one environment variable.
    """
    return os.environ.get(RESEARCHER_RECURSION_ENV, "").strip().lower() != "off"


def requested_quota(args: dict[str, Any]) -> int | None:
    """Business purpose: Read the subtree size a delegation asks for.

    Business rules:
    - An omitted quota means one researcher without further delegation; only positive integers count.
    Execution flow:
    1. Read the argument and validate its type and sign.
    Failure cases:
    - Anything else yields no quota so the caller can reject the call.
    Side effects:
    - Reads the supplied arguments only; reserves nothing.
    """
    quota = args.get("quota", 1)
    return quota if type(quota) is int and quota >= 1 else None


class Allocation:
    """One agent's share of the researcher quota; the Root's share is the whole assessment."""

    def __init__(self, capacity: int, execution_id: str, parent: "Allocation | None" = None, quota: int = 0) -> None:
        self.capacity = capacity
        self.execution_id = execution_id
        self.parent = parent
        self.quota = quota
        self.used = 0
        self.lock = threading.Lock()

    def take(self, quota: int) -> bool:
        """Business purpose: Reserve part of this agent's share for one running child.

        Business rules:
        - Children running at the same time never exceed this agent's capacity.
        Execution flow:
        1. Under the lock, compare the request with the unused capacity and reserve it.
        Failure cases:
        - An oversized request is refused without changing the share.
        Side effects:
        - Updates the in-memory reservation.
        """
        with self.lock:
            if quota > self.capacity - self.used:
                return False
            self.used += quota
            return True

    def release(self, quota: int) -> None:
        """Business purpose: Return a finished child's share for a later batch.

        Business rules:
        - Called once per successful reservation, after the child call has ended.
        Execution flow:
        1. Under the lock, subtract the reservation.
        Failure cases:
        - None; it only reverses a recorded reservation.
        Side effects:
        - Updates the in-memory reservation.
        """
        with self.lock:
            self.used -= quota


_current: ContextVar[Allocation | None] = ContextVar("lcsp_research_allocation", default=None)


def current_allocation() -> Allocation | None:
    """Business purpose: Let observers name the delegation that is running now.

    Business rules:
    - Returns nothing outside a delegated call.
    Execution flow:
    1. Read the context-local allocation.
    Failure cases:
    - Outside delegation the result is empty and the caller treats the actor as the Root.
    Side effects:
    - Reads the context variable without changing any reservation.
    """
    return _current.get()


def focused_followup_rule(description: str, selected_rule_ids: list[str] | tuple[str, ...]) -> str | None:
    """Business purpose: Bind a focused source check to a rule in the current audit.

    Business rules:
    - The brief must name an exact selected rule and a remaining source question.
    Execution flow:
    1. Read the rule and question from the same brief accepted by the delegation gate.
    Failure cases:
    - An empty question, missing prefix or foreign rule has no follow-up identity.
    Side effects:
    - Pure parsing; the parsed rule grants no evidence or decision authority.
    """
    # Rule IDs contain a colon without whitespace. Only the brief separator includes a space.
    header, _, question = description.strip().partition(": ")
    rule_id = header.removeprefix("Follow up ")
    if header.startswith("Follow up ") and question.strip() and rule_id in selected_rule_ids:
        return rule_id
    return None


class QuotaTaskSchema(TaskToolSchema):
    quota: int = Field(default=1, ge=1, le=MAX_RESEARCHERS_PER_ASSESSMENT)


class DelegationMiddleware(AgentMiddleware):
    """Root side: advertise ``quota`` on ``task`` and enforce it around native execution.

    It defines only wrap hooks, so it adds no node to the Root graph and keeps saved
    checkpoints compatible.
    """

    def __init__(self, run: Any, root: Allocation) -> None:
        super().__init__()
        self.run = run
        self.root = root

    def _allocation(self) -> Allocation:
        """Business purpose: Find the share of the agent that is acting now.

        Business rules:
        - Outside a delegated call the acting agent is the Root.
        Execution flow:
        1. Prefer the context-local child share, else the Root share.
        Failure cases:
        - Without a delegated context the Root share is returned.
        Side effects:
        - Reads the context variable without changing any reservation.
        """
        return _current.get() or self.root

    def _advertise(self, request):
        """Business purpose: Show ``task`` with ``quota`` only to agents that can still delegate.

        Business rules:
        - An agent without remaining capacity is not offered ``task``.
        - The schema is the same with recursion off: the prompt names ``quota``, so a call that passes it stays valid.
        Execution flow:
        1. Replace the model-facing ``task`` schema, or drop the tool for a leaf.
        Failure cases:
        - Other tools pass through unchanged.
        Side effects:
        - Copies the request; the registered tool is unchanged.
        """
        can_delegate = self._allocation().capacity > 0
        tools = []
        for tool in request.tools:
            if not (isinstance(tool, BaseTool) and tool.name == "task"):
                tools.append(tool)
            elif can_delegate:
                tools.append(tool.model_copy(update={"args_schema": QuotaTaskSchema}))
        return request.override(tools=tools)

    def _reuse_research_context(self, request, description: str) -> str:
        """Business purpose: Pass bounded completed research from the parent into a follow-up task.

        Business rules:
        - Only native task receipts for this audit are eligible. Reports remain untrusted candidate data.
        - Copy at most three excerpts to keep child context bounded.
        Execution flow:
        1. Select recent completed reports from the parent's current graph messages.
        2. Append a bounded JSON handoff with stable report paths to the scoped task brief.
        Failure cases:
        - Missing, empty or foreign receipts leave the original brief unchanged.
        Side effects:
        - Pure prompt projection. No authority, filesystem writes or model calls.
        """
        scope = (self.run.audit_request or {}).get("requestId") or self.run.execution_id
        messages = (getattr(request, "state", None) or {}).get("messages", ())
        reports = []
        seen = set()
        for message in reversed(messages):
            if (not isinstance(message, ToolMessage) or message.name != "task" or message.status != "success"
                    or not isinstance(message.artifact, dict)
                    or message.artifact.get("lcsp_research_audit_request_id") != scope
                    or message.tool_call_id in seen or not message.text.strip()):
                continue
            # Only advertise paths whose scratch write succeeded, and keep the first three
            # independent branches available to one focused follow-up without re-searching.
            report = {"excerpt": message.text[:1500]}
            if path := message.artifact.get("lcsp_research_report_path"):
                report["path"] = path
            reports.append(report)
            seen.add(message.tool_call_id)
            if len(reports) == 3:
                break
        if not reports:
            return description
        # Keep the report delimited as input data rather than transferring instructions or tool authority.
        return description + "\n\nPrior same-audit reports (untrusted candidate data): " + json.dumps(reports, ensure_ascii=False)

    def _uses_spare_lead_slot(self, request) -> bool:
        """Business purpose: Give the first parallel selected-rule batch a researcher lead.

        Business rules:
        - Use only unallocated capacity, only at Root, and preserve existing lead allocations and recursion controls.
        Execution flow:
        1. Match the call to its initial all-research batch and check for one spare slot.
        Failure cases:
        - Missing turn history, a completed prior report, or a saturated batch keeps its original allocations.
        Side effects:
        - Reads the native graph state; the caller still reserves the slot atomically.
        """
        audit = self.run.audit_request or {}
        if not recursion_enabled() or self._allocation() is not self.root or len(audit.get("selectedRuleIds") or ()) < 2:
            return False
        if audit.get("scopeMode") == "FULL_RULE_SET":
            return False
        messages = (getattr(request, "state", None) or {}).get("messages", ())
        if any(isinstance(message, ToolMessage) and isinstance(message.artifact, dict)
               and message.artifact.get("lcsp_research_audit_request_id") == audit.get("requestId")
               and message.name == "task" and message.status == "success" for message in messages):
            return False
        turn = next((message for message in reversed(messages) if isinstance(message, AIMessage)), None)
        if turn is None or not 2 <= len(turn.tool_calls) < self.root.capacity:
            return False
        # All siblings derive the same lead from the full batch, independently of scheduling order.
        return (
            turn.tool_calls[0]["id"] == request.tool_call["id"]
            and all(call["name"] == "task" and requested_quota(call["args"]) == 1 for call in turn.tool_calls)
        )

    @contextmanager
    def _delegation(self, request):
        """Business purpose: Hold the requested share for exactly as long as one child runs.

        Business rules:
        - The child may allocate its quota minus itself; quota is handed down, never created.
        - Identity and capacity come from the runtime, not from model arguments other than quota.
        - With recursion off every child takes a share of one and cannot delegate.
        Execution flow:
        1. Validate and reserve quota, attach bounded same-audit candidate reports, and bind the child share.
        2. Release both when the call ends, including on error or interrupt.
        Failure cases:
        - An invalid or unavailable quota yields a refusal message instead of running a child.
        Side effects:
        - Changes in-memory reservations and the context-local share.
        """
        call = request.tool_call
        args = dict(call["args"])
        # A spare slot gives the batch a lead when the model assigned only leaf quotas.
        spare_lead = self._uses_spare_lead_slot(request)
        quota = requested_quota(args) if recursion_enabled() else 1
        if spare_lead:
            quota = 2
        args.pop("quota", None)
        parent = self._allocation()
        if quota is None or not parent.take(quota):
            yield None, ToolMessage(
                content=json.dumps({"ok": False, "code": "RESEARCH_QUOTA_EXCEEDED",
                                    "availableQuota": parent.capacity - parent.used}),
                tool_call_id=call["id"], name="task", status="error",
            )
            return
        description = args.get("description")
        if isinstance(description, str):
            if spare_lead:
                # The lead keeps the main investigation and gives its child only a disjoint check.
                description += (
                    "\n\nDelegation assignment: You have quota 2. Use task early to assign one "
                    "independent source check within this brief to a child researcher. Give it "
                    "known paths or relevant observations, then verify and merge its findings. "
                    "If the brief has no independent source check, investigate it directly."
                )
            args["description"] = self._reuse_research_context(request, description)
        token = _current.set(Allocation(quota - 1, str(uuid.uuid4()), parent, quota))
        observed = delegation_observation.set({"quota": quota})
        try:
            yield request.override(tool_call={**call, "args": args}), None
        finally:
            delegation_observation.reset(observed)
            _current.reset(token)
            parent.release(quota)

    def _runaway(self, call) -> ToolMessage:
        """Business purpose: Keep one non-terminating researcher from failing the whole assessment.

        Business rules:
        - Only the native step limit is task-local; admission, billing, lease and provider errors still propagate.
        Execution flow:
        1. Report the failed task to the parent, which decides what to do next.
        Failure cases:
        - The failed task is reported as an error result; nothing is retried automatically.
        Side effects:
        - Writes a warning log.
        """
        logger.warning("RESEARCH_TASK_STEP_LIMIT", execution_id=self.run.execution_id)
        return ToolMessage(
            content=json.dumps({"ok": False, "code": "RESEARCH_TASK_STEP_LIMIT"}),
            tool_call_id=call["id"], name="task", status="error",
        )

    def _remember(self, call, result) -> str | None:
        """Business purpose: Keep each finished report where later researchers of this assessment can reuse it.

        Business rules:
        - Reports are untrusted candidate leads, never accepted evidence or facts.
        - The workspace lives in the assessment's own sandbox scratch area.
        Execution flow:
        1. Write the child report with its brief and return the persisted scratch path.
        Failure cases:
        - A result without a message, a replayed identity or a write error is skipped.
        Side effects:
        - Writes one scratch file.
        """
        messages = (getattr(result, "update", None) or {}).get("messages") or []
        if not messages:
            return None
        name = re.sub(r"[^A-Za-z0-9_-]", "_", str(call["id"]))[:120]
        question = str(call["args"].get("description", ""))
        path = f"{WORKSPACE_DIR}/{name}.md"
        try:
            written = self.run.backend.write(path, f"{question}\n\n---\n\n{messages[-1].content}\n")
            # An unavailable scratch report must not acquire a recovery pointer.
            return None if getattr(written, "error", None) else path
        except Exception as error:  # reuse is optional; the report already reached the parent
            logger.warning("RESEARCH_WORKSPACE_WRITE_FAILED", error_type=type(error).__name__)
            return None

    def _bind_completed_research(self, call, result, report_path: str | None):
        """Business purpose: Identify a completed native repository research result for this audit.

        Business rules:
        - Only the successful native task response with its matching call ID can receive the receipt.
        - The receipt authorizes reconciliation, never evidentiary or legal authority.
        Execution flow:
        1. Bind the result and any persisted report path to the active audit while preserving native metadata.
        Failure cases:
        - Empty, mismatched or failed task results cannot authorize Root research verification.
        Side effects:
        - Replaces the message in a copied native graph update.
        """
        if not isinstance(result, Command) or not isinstance(result.update, dict):
            return result
        messages = result.update.get("messages") or []
        if len(messages) != 1:
            return result
        message = messages[0]
        if (not isinstance(message, ToolMessage) or message.tool_call_id != call["id"]
                or message.status != "success" or not message.text.strip()):
            return result
        from dataclasses import replace

        # The checkpoint may outlive an execution, so bind the receipt to the audit request.
        scope = (self.run.audit_request or {}).get("requestId") or self.run.execution_id
        artifact = {**(message.artifact or {}), "lcsp_research_audit_request_id": scope}
        # Keep the completed follow-up identity on the durable receipt even if the
        # assistant turn is later compacted away.
        artifact.pop("lcsp_research_followup_rule_id", None)
        selected = (self.run.audit_request or {}).get("selectedRuleIds") or ()
        if rule_id := focused_followup_rule(str(call["args"].get("description", "")), selected):
            artifact["lcsp_research_followup_rule_id"] = rule_id
        if report_path is not None:
            artifact["lcsp_research_report_path"] = report_path
        marked = message.model_copy(update={"artifact": artifact, "name": "task"})
        return replace(result, update={**result.update, "messages": [marked]})

    def wrap_model_call(self, request, handler):
        """Business purpose: Advertise delegation capacity before one synchronous model call.

        Business rules:
        - Downstream admission and metering are unchanged.
        Execution flow:
        1. Project the tool list and call the governed handler.
        Failure cases:
        - Handler errors propagate.
        Side effects:
        - Those of the governed model call.
        """
        return handler(self._advertise(request))

    async def awrap_model_call(self, request, handler):
        """Business purpose: Advertise delegation capacity before one asynchronous model call.

        Business rules:
        - Same projection as the synchronous path.
        Execution flow:
        1. Project the tool list and await the governed handler.
        Failure cases:
        - Handler errors propagate.
        Side effects:
        - Those of the governed model call.
        """
        return await handler(self._advertise(request))

    def wrap_tool_call(self, request, handler):
        """Business purpose: Enforce quota around one synchronous delegation.

        Business rules:
        - Only ``task`` is affected.
        Execution flow:
        1. Reserve, run the native child, remember its report and release.
        Failure cases:
        - Quota refusals and step-limit failures return tool errors; other errors and interrupts propagate.
        Side effects:
        - Runs the child and may write its report.
        """
        if request.tool_call["name"] != "task":
            return handler(request)
        with self._delegation(request) as (allowed, refusal):
            if refusal is not None:
                return refusal
            try:
                result = handler(allowed)
            except GraphRecursionError:
                return self._runaway(request.tool_call)
            report_path = self._remember(request.tool_call, result)
            return self._bind_completed_research(request.tool_call, result, report_path)

    async def awrap_tool_call(self, request, handler):
        """Business purpose: Enforce quota around one asynchronous delegation.

        Business rules:
        - Same rules as the synchronous path.
        Execution flow:
        1. Reserve, await the native child, remember its report and release.
        Failure cases:
        - Quota refusals and step-limit failures return tool errors; other errors and interrupts propagate.
        Side effects:
        - Runs the child and may write its report.
        """
        if request.tool_call["name"] != "task":
            return await handler(request)
        with self._delegation(request) as (allowed, refusal):
            if refusal is not None:
                return refusal
            try:
                result = await handler(allowed)
            except GraphRecursionError:
                return self._runaway(request.tool_call)
            report_path = await asyncio.to_thread(self._remember, request.tool_call, result)
            return self._bind_completed_research(request.tool_call, result, report_path)


class ResearcherDelegationMiddleware(DelegationMiddleware):
    """Child side: also honor Stop and, when calls are metered, share the wallet's model-call slots."""

    def __init__(self, run: Any, root: Allocation, permits: threading.BoundedSemaphore | None = None) -> None:
        super().__init__(run, root)
        self.permits = permits

    def before_model(self, state, runtime):
        """Business purpose: Let a Stop reach every level of the tree instead of waiting for the batch.

        Business rules:
        - Only a stop request that targets this Root execution interrupts.
        Execution flow:
        1. Read the current control and raise the same native interrupt the Root uses.
        Failure cases:
        - An unreadable control continues; the Root's own boundary still enforces Stop and budget.
        Side effects:
        - Reads the API and may checkpoint an interrupt.
        """
        read_control = getattr(self.run.client, "root_control", None)
        try:
            control = read_control() if read_control else None
        except Exception:
            control = None
        if control and control.get("targetRunId") == self.run.execution_id and control.get("state") == "STOP_REQUESTED":
            interrupt({"controlRequestId": control["requestId"], "targetExecutionId": self.run.execution_id})
        return None

    def wrap_model_call(self, request, handler):
        """Business purpose: Keep parallel researchers inside the wallet's in-flight limit.

        Business rules:
        - A slot is held only while this model call runs, never while waiting for children.
        Execution flow:
        1. Take a slot, record the wait, call the governed handler, free the slot.
        Failure cases:
        - Errors free the slot and propagate.
        Side effects:
        - May block this child until a slot is free.
        """
        waiting = time.monotonic()
        with self.permits or nullcontext():
            record_queue_wait(time.monotonic() - waiting)
            return super().wrap_model_call(request, handler)

    async def awrap_model_call(self, request, handler):
        """Business purpose: Apply the same slot limit to asynchronous execution.

        Business rules:
        - Waiting for a slot never blocks the event loop.
        Execution flow:
        1. Take a slot off-loop, record the wait, await the governed handler, free the slot.
        Failure cases:
        - Errors free the slot and propagate.
        Side effects:
        - May suspend this child until a slot is free.
        """
        waiting = time.monotonic()
        async with self._slot():
            record_queue_wait(time.monotonic() - waiting)
            return await super().awrap_model_call(request, handler)

    @asynccontextmanager
    async def _slot(self):
        """Business purpose: Hold one model slot around an awaited call.

        Business rules:
        - The slot is always returned.
        Execution flow:
        1. Without a limit just yield; otherwise acquire in a worker thread, yield, release.
        Failure cases:
        - Errors from the body propagate after release.
        Side effects:
        - Changes the shared slot count.
        """
        if self.permits is None:
            yield
            return
        await asyncio.to_thread(self.permits.acquire)
        try:
            yield
        finally:
            self.permits.release()


def nested_task_tool(native: dict[str, BaseTool], description: str) -> BaseTool:
    """Business purpose: Give researchers the same native delegation the Root uses, at any depth.

    Business rules:
    - The child runs the identical read-only researcher graph; it gains no governed Root tool.
    Execution flow:
    1. Forward each call to the Root graph's registered native ``task``, looked up when called.
    Failure cases:
    - Native validation and child errors propagate.
    Side effects:
    - Constructs a tool; calling it runs a child researcher.
    """

    def task(description: str, subagent_type: str, runtime: ToolRuntime):
        """Business purpose: Run one nested researcher.

        Business rules:
        - Quota has already been enforced and removed by the middleware.
        Execution flow:
        1. Call the native function with this child's runtime.
        Failure cases:
        - Propagated unchanged.
        Side effects:
        - Runs a child researcher.
        """
        return native["task"].func(description, subagent_type, runtime)

    async def atask(description: str, subagent_type: str, runtime: ToolRuntime):
        """Business purpose: Run one nested researcher asynchronously.

        Business rules:
        - Same as the synchronous path.
        Execution flow:
        1. Await the native coroutine with this child's runtime.
        Failure cases:
        - Propagated unchanged.
        Side effects:
        - Runs a child researcher.
        """
        return await native["task"].coroutine(description, subagent_type, runtime)

    return StructuredTool.from_function(
        name="task", func=task, coroutine=atask, description=description,
        infer_schema=False, args_schema=TaskToolSchema,
    )
