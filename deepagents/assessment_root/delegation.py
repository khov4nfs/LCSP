"""Recursive delegation over the native blocking ``task`` tool (LCSP-442).

Native ``task`` keeps execution, context isolation, subgraph checkpoints and interrupts. This
module lets researchers reach the same native tool with no quota, pool or depth limit: the
agent that calls ``task`` decides how to split its work, as coding agents do for sub-agents.
"""

from __future__ import annotations

import asyncio
import json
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
from langchain_core.messages import ToolMessage
from langchain_core.tools import BaseTool, StructuredTool
from langgraph.errors import GraphRecursionError
from langgraph.types import Command, interrupt
from pydantic import Field

from assessment_root.researcher import RESEARCHER_NAME, TREE_RESEARCHER_NAME
from orchestration.workflow_monitor import observe_native_delegation, record_queue_wait
from tools.common.capabilities.platform.logging import get_logger

# Matches the API's per-wallet in-flight limit (PILOT_MAX_IN_FLIGHT_INVOCATIONS_PER_WALLET).
MAX_CONCURRENT_RESEARCH_MODEL_CALLS = 3
WORKSPACE_DIR = "/.lcsp/agent/research"
logger = get_logger(__name__)


class Allocation:
    """One agent's identity in the researcher tree; the Root's is the assessment run. It limits nothing."""

    def __init__(self, execution_id: str, parent: "Allocation | None" = None) -> None:
        self.execution_id = execution_id
        self.parent = parent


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


def research_brief_rules(description: str, selected_rule_ids: list[str] | tuple[str, ...], prefix: str) -> tuple[str, ...]:
    """Business purpose: Associate one source investigation with the rules that depend on it.

    Business rules:
    - Every comma-separated rule ID must be selected for this audit.
    Execution flow:
    1. Read the IDs and nonempty source question from the task header.
    Failure cases:
    - An invalid header, a foreign ID or a repeated ID returns no binding.
    Side effects:
    - Pure parsing; a binding grants no evidence or decision authority.
    """
    # Rule IDs can contain colons; only a colon followed by whitespace separates the brief.
    # Why: Normalize newlines/tabs to spaces so "Follow up <id>:\ncriterion=..." matches research_gap_digest.
    header, _, question = " ".join(description.split()).partition(": ")
    if not header.casefold().startswith(prefix.casefold()) or not question.strip():
        return ()
    rule_ids = tuple(value.strip() for value in header[len(prefix):].split(","))
    if len(set(rule_ids)) != len(rule_ids) or not set(rule_ids).issubset(selected_rule_ids):
        return ()
    return rule_ids


class ResearchTaskSchema(TaskToolSchema):
    # Expose the two read-only delegates without changing the native tool arguments.
    # Why: Root's ToolNode validates against native TaskToolSchema where subagent_type is required;
    # keeping it required here prevents parallel task batches from omitting subagent_type and failing validation.
    subagent_type: str = Field(
        description=(
            "Choose repository-researcher for one focused source question. Choose tree-researcher "
            "when independent source branches need a lead to delegate them in parallel and merge "
            "their findings, counterevidence, and coverage into one candidate report. Name the branches "
            "and the shared question the lead must reconcile before Root decides."
        ),
        json_schema_extra={"enum": [RESEARCHER_NAME, TREE_RESEARCHER_NAME]},
    )


class DelegationMiddleware(AgentMiddleware):
    """Root side: advertise ``task`` and bind each child's lineage around native execution.

    It defines only wrap hooks, so it adds no node to the Root graph and keeps saved
    checkpoints compatible.
    """

    def __init__(self, run: Any, root: Allocation) -> None:
        super().__init__()
        self.run = run
        self.root = root

    def _advertise(self, request):
        """Business purpose: Show every agent the same ``task`` schema so it decides for itself when to split work.

        Business rules:
        - No count, depth or per-task quota is imposed; the model-facing schema has no ``quota``.
        Execution flow:
        1. Replace the model-facing ``task`` schema.
        Failure cases:
        - Other tools pass through unchanged.
        Side effects:
        - Copies the request; the registered tool is unchanged.
        """
        tools = [
            tool.model_copy(update={"args_schema": ResearchTaskSchema})
            if isinstance(tool, BaseTool) and tool.name == "task" else tool
            for tool in request.tools
        ]
        return request.override(tools=tools)

    def _reuse_research_context(self, request, description: str) -> str:
        """Business purpose: Pass bounded completed research from the parent into a follow-up task.

        Business rules:
        - Only native task receipts for this audit are eligible. Reports remain untrusted candidate data.
        - Prefer reports for the named selected rule, then fill from recent same-audit reports within the existing excerpt bound.
        Execution flow:
        1. Select relevant and recent completed reports from the parent's current graph messages.
        2. Append a bounded JSON handoff with stable report paths to the scoped task brief.
        Failure cases:
        - Missing, empty or foreign receipts leave the original brief unchanged.
        Side effects:
        - Pure prompt projection. No authority, filesystem writes or model calls.
        """
        scope = (self.run.audit_request or {}).get("requestId") or self.run.execution_id
        messages = (getattr(request, "state", None) or {}).get("messages", ())
        selected = (self.run.audit_request or {}).get("selectedRuleIds") or ()
        rule_ids = research_brief_rules(description, selected, "Follow up ") or research_brief_rules(description, selected, "Research ")
        matching_reports = []
        recent_reports = []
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
            # A recent sibling report must not displace this rule's completed
            # source work. The stable native metadata is used only for ranking.
            related = bool(set(rule_ids).intersection(message.artifact.get("lcsp_research_rule_ids", ())))
            bucket = matching_reports if related else recent_reports
            if len(bucket) < 3:
                bucket.append(report)
            seen.add(message.tool_call_id)
            if len(matching_reports) == 3 or (not rule_ids and len(recent_reports) == 3):
                break
        reports = (matching_reports + recent_reports)[:3]
        if not reports:
            return description
        # Keep the report delimited as input data rather than transferring instructions or tool authority.
        return description + "\n\nPrior same-audit reports (untrusted candidate data): " + json.dumps(reports, ensure_ascii=False)

    @contextmanager
    def _delegation(self, request):
        """Business purpose: Bind one child's lineage for exactly as long as it runs.

        Business rules:
        - Nothing caps how many researchers run or how deep they nest; the agent calling ``task`` decides.
        - Identity comes from the runtime, never from model arguments; a stale ``quota`` is dropped.
        - Explicit tree delegation selects the coordinator; unsupported names fall back to the repository researcher.
        Execution flow:
        1. Attach bounded same-audit candidate reports and bind the child's lineage under the caller.
        2. Restore the caller's lineage when the call ends, including on error or interrupt.
        Failure cases:
        - None of its own; a runaway child is stopped by the native step limit.
        Side effects:
        - Changes the context-local lineage.
        """
        call = request.tool_call
        args = dict(call["args"])
        args.pop("quota", None)
        description = args.get("description")
        if isinstance(description, str):
            args["description"] = self._reuse_research_context(request, description)
        # Preserve explicit coordination and normalize unsupported names for old checkpoints.
        if args.get("subagent_type") == TREE_RESEARCHER_NAME:
            if isinstance(description, str):
                args["description"] += (
                    "\n\nFor independent source questions, delegate distinct bounded checks "
                    "to repository-researcher in one parallel task turn, then verify and merge "
                    "the reports. Investigate a single source surface directly."
                )
        else:
            args["subagent_type"] = RESEARCHER_NAME
        token = _current.set(Allocation(str(uuid.uuid4()), _current.get() or self.root))
        try:
            yield request.override(tool_call={**call, "args": args}), None
        finally:
            _current.reset(token)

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
        2. Associate an exact selected-rule header from the native task brief for later retrieval ranking.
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
        # Match the executed task header against selected IDs. Researchers cannot
        # assign their own report to a rule by returning a claim in the body.
        selected = (self.run.audit_request or {}).get("selectedRuleIds") or ()
        brief = str(call["args"].get("description", ""))
        # Preserve the dispatched question beside its report for same-audit checkpoint replay.
        artifact["lcsp_research_brief"] = brief
        artifact["lcsp_research_rule_ids"] = list(
            research_brief_rules(brief, selected, "Research ")
            or research_brief_rules(brief, selected, "Follow up ")
        )
        if report_path is not None:
            artifact["lcsp_research_report_path"] = report_path
        marked = message.model_copy(update={"artifact": artifact, "name": "task"})
        return replace(result, update={**result.update, "messages": [marked]})

    def wrap_model_call(self, request, handler):
        """Business purpose: Advertise the delegation tool before one synchronous model call.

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
        """Business purpose: Advertise the delegation tool before one asynchronous model call.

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
        """Business purpose: Bind lineage and contain a runaway child around one synchronous delegation.

        Business rules:
        - Only ``task`` is affected.
        Execution flow:
        1. Run the native child, remember its report and release.
        Failure cases:
        - Step-limit failures return tool errors; other errors and interrupts propagate.
        Side effects:
        - Runs the child and may write its report.
        """
        if request.tool_call["name"] != "task":
            return handler(request)
        with self._delegation(request) as (allowed, _):
            try:
                # Observe the native task before a step-limit error becomes a tool message.
                with observe_native_delegation(allowed.tool_call["args"].get("subagent_type", RESEARCHER_NAME)):
                    result = handler(allowed)
            except GraphRecursionError:
                return self._runaway(request.tool_call)
            report_path = self._remember(request.tool_call, result)
            return self._bind_completed_research(request.tool_call, result, report_path)

    async def awrap_tool_call(self, request, handler):
        """Business purpose: Bind lineage and contain a runaway child around one asynchronous delegation.

        Business rules:
        - Same rules as the synchronous path.
        Execution flow:
        1. Await the native child, remember its report and release.
        Failure cases:
        - Step-limit failures return tool errors; other errors and interrupts propagate.
        Side effects:
        - Runs the child and may write its report.
        """
        if request.tool_call["name"] != "task":
            return await handler(request)
        with self._delegation(request) as (allowed, _):
            try:
                # Match synchronous monitoring and preserve native error and interrupt handling.
                with observe_native_delegation(allowed.tool_call["args"].get("subagent_type", RESEARCHER_NAME)):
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

    def _stop_if_requested(self) -> None:
        """Business purpose: Let a cooperative Stop interrupt a researcher at model, slot, and tool boundaries.

        Business rules:
        - Only a STOP_REQUESTED control targeting this Root execution_id interrupts.
        - Transient control-read failures log a warning rather than swallowing diagnostics silently.

        Execution flow:
        1. Read the current control via self.run.client.root_control when available.
        2. Log a warning if the read fails.
        3. Raise the canonical controlRequestId interrupt when STOP_REQUESTED targets this run.

        Failure cases:
        - An unreadable control continues; the Root's own boundary still enforces Stop and budget.

        Side effects:
        - Reads the API and may checkpoint an interrupt.
        """
        # Why: Checking STOP_REQUESTED only in before_model lets researchers run full tool batches or wait on
        # permits and still dispatch new LLM calls after Pause was clicked.
        # How: Centralize the control check and invoke it in before_model, after_model, wrap_tool_call, and post-slot wrap_model_call.
        # Invariant: Foreign controls never interrupt this execution, and any acquired permit exits cleanly on GraphInterrupt.
        client = getattr(self.run, "client", None)
        read_control = getattr(client, "root_control", None)
        try:
            control = read_control() if read_control else None
        except Exception as exc:
            logger.warning(
                "RESEARCHER_CONTROL_READ_FAILED",
                execution_id=self.run.execution_id,
                error_type=type(exc).__name__,
            )
            control = None
        if control and control.get("targetRunId") == self.run.execution_id and control.get("state") == "STOP_REQUESTED":
            interrupt({"controlRequestId": control["requestId"], "targetExecutionId": self.run.execution_id})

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
        self._stop_if_requested()
        return None

    def after_model(self, state, runtime):
        """Business purpose: Interrupt a researcher immediately after a model turn if Stop was requested while the LLM call was in flight.

        Business rules:
        - Prevents a researcher from starting tool calls after STOP_REQUESTED arrives during an in-flight model response.

        Execution flow:
        1. Check server control via _stop_if_requested().

        Failure cases:
        - An unreadable control continues to the tool/next-model boundary.

        Side effects:
        - Reads the API and may checkpoint an interrupt.
        """
        self._stop_if_requested()
        return None

    def wrap_tool_call(self, request, handler):
        """Business purpose: Enforce cooperative Stop before each researcher tool call.

        Business rules:
        - Interrupts before starting the next tool in a multi-tool researcher turn when STOP_REQUESTED is active.

        Execution flow:
        1. Check server control via _stop_if_requested().
        2. Delegate to super().wrap_tool_call(request, handler).

        Failure cases:
        - GraphInterrupt propagates to checkpoint the pending tool call.

        Side effects:
        - Reads the API and delegates tool execution.
        """
        self._stop_if_requested()
        return super().wrap_tool_call(request, handler)

    async def awrap_tool_call(self, request, handler):
        """Business purpose: Enforce cooperative Stop before each asynchronous researcher tool call.

        Business rules:
        - Matches synchronous wrap_tool_call without blocking the event loop.

        Execution flow:
        1. Check server control off-loop via asyncio.to_thread(self._stop_if_requested).
        2. Await super().awrap_tool_call(request, handler).

        Failure cases:
        - GraphInterrupt propagates to checkpoint the pending tool call.

        Side effects:
        - Reads the API and awaits tool execution.
        """
        await asyncio.to_thread(self._stop_if_requested)
        return await super().awrap_tool_call(request, handler)

    def wrap_model_call(self, request, handler):
        """Business purpose: Keep parallel researchers inside the wallet's in-flight limit.

        Business rules:
        - A slot is held only while this model call runs, never while waiting for children.
        - Re-check STOP_REQUESTED after acquiring the slot so queued researchers do not dispatch new LLM calls after Pause.
        Execution flow:
        1. Take a slot, record the wait, re-check STOP_REQUESTED, call the governed handler, free the slot.
        Failure cases:
        - Errors and interrupts free the slot and propagate.
        Side effects:
        - May block this child until a slot is free.
        """
        waiting = time.monotonic()
        with self.permits or nullcontext():
            record_queue_wait(time.monotonic() - waiting)
            self._stop_if_requested()
            return super().wrap_model_call(request, handler)

    async def awrap_model_call(self, request, handler):
        """Business purpose: Apply the same slot limit to asynchronous execution.

        Business rules:
        - Waiting for a slot never blocks the event loop.
        - Re-check STOP_REQUESTED after acquiring the slot before dispatching the model call.
        Execution flow:
        1. Take a slot off-loop, record the wait, re-check STOP_REQUESTED, await the governed handler, free the slot.
        Failure cases:
        - Errors and interrupts free the slot and propagate.
        Side effects:
        - May suspend this child until a slot is free.
        """
        waiting = time.monotonic()
        async with self._slot():
            record_queue_wait(time.monotonic() - waiting)
            await asyncio.to_thread(self._stop_if_requested)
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

    def task(description: str, runtime: ToolRuntime, subagent_type: str = RESEARCHER_NAME):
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

    async def atask(description: str, runtime: ToolRuntime, subagent_type: str = RESEARCHER_NAME):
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

    # Why: _advertise exposes ResearchTaskSchema (where subagent_type defaults to
    # repository-researcher), so ToolNode validation must use the same schema instead
    # of TaskToolSchema (where subagent_type is required) to avoid rejecting parallel task batches.
    return StructuredTool.from_function(
        name="task", func=task, coroutine=atask, description=description,
        infer_schema=False, args_schema=ResearchTaskSchema,
    )
