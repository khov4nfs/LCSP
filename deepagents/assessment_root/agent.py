"""``create_assessment_root_agent``: the ONLY assessment reasoning entrypoint.

One Deep Agent per assessment, bound to the server-owned Root thread. It plans natively, may
delegate to the bounded read-only ``repository-researcher`` via native ``task()``, and reaches the
assessment domain only through the governed tools of :mod:`assessment_root.tools`.
"""

from __future__ import annotations

from runtime_instruction_bundle import runtime_instruction

from pathlib import Path
from asyncio import Lock
from threading import BoundedSemaphore, RLock
import json
import os
from types import SimpleNamespace
from typing import Any, Sequence

from deepagents import create_deep_agent
from deepagents.backends import CompositeBackend
from deepagents.middleware.filesystem import FilesystemPermission
from langchain.agents.middleware import AgentMiddleware, AgentState, TodoListMiddleware, TracePolicy, hook_config, omit_payload
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.tools import BaseTool
from langgraph.runtime import Runtime

from assessment_root.delegation import (
    MAX_CONCURRENT_RESEARCH_MODEL_CALLS,
    Allocation,
    DelegationMiddleware,
    ResearcherDelegationMiddleware,
    research_brief_rules,
    nested_task_tool,
)
from assessment_root.researcher import RESEARCHER_NAME, TREE_RESEARCHER_NAME, researcher_prompt_for_locale, researcher_subagent
from assessment_root.skills import ALLOWED as ASSESSMENT_SKILLS
from assessment_root.instruction_phase import select_root_instruction_phase
from evals.run_manifest import build_runtime_manifest, checked_in_skill_hashes
from assessment_root.tool_contracts import describe_tool
from assessment_root.tools import RootRun, build_root_tools
from middleware.short_ids import ShortIdMiddleware
from middleware.working_context_policy import stamp_authoritative_tool_result
from rule_set_preparation.agent import _lookup_profile_key, _without_general_purpose_subagent
from orchestration.graph_execution import agent_graph_config
from tools.common.capabilities.platform.logging import get_logger

ROOT_INSTRUCTIONS = (Path(__file__).with_name("instructions.md")).read_text(encoding="utf-8")
ROOT_INSTRUCTIONS_VI = (Path(__file__).with_name("instructions.vi.md")).read_text(encoding="utf-8")
ASSESSMENT_ROOT_ROLE = "assessment-root"
ASSESSMENT_ARTIFACT_ROOT = "/.lcsp/agent"
# Batch reads require published descriptions before being exposed on old runtime bundles.
_RESEARCH_BATCH_TOOLS = {"read_source_ranges_batch", "search_code_graph_batch", "trace_call_paths_batch"}
# Graph tools search; governed Root tools mint accepted source references.
_GRAPH_TOOL_NAMES = {
    "search_code_graph", "trace_call_path", "search_code_text", "get_repository_architecture",
} | _RESEARCH_BATCH_TOOLS
# Repository reads that touch no governed Root state.
_PARALLEL_READ_TOOLS = _GRAPH_TOOL_NAMES | {"ls", "read_file", "glob", "grep"}
# Researcher-only navigation is separate from Root's exact-source verification.
_RESEARCHER_SEARCH_TOOLS = (_GRAPH_TOOL_NAMES - {"read_source_ranges_batch"}) | {"ls", "glob", "grep"}
_ROOT_RECONCILIATION_TOOLS = {
    "read_file", "read_source_ranges_batch", "cite_repository_source", "cite_repository_document", "accept_case_fact",
    "record_search_coverage", "submit_rule_decision", "open_human_request", "open_human_requests_batch",
    "report_human_fact_unresolvable",
}
logger = get_logger(__name__)


_ROOT_PLANNING_INSTRUCTIONS = (
    "Use write_todos for complex multi-step investigations structured by legal condition, missing facts, "
    "and counter-evidence checks; skip trivial work. Revise future steps immediately when tool observations "
    "change the hypothesis or reveal gaps, blockers, zero hits, or errors, and mark each completed step "
    "immediately with verified evidence/locator IDs and a brief observable summary rationale (never private CoT). "
    "Treat todos and search hints as non-authoritative workflow state, never as accepted facts or legal judgments. "
    "Never call write_todos in parallel. After the last update, send the substantive result in a separate message; "
    "a completed list is not the answer."
)

# Model-facing operational instructions; registered implementations and schemas remain native.
_ROOT_TOOL_DESCRIPTIONS = {
    "ls": "List a directory to discover paths before read_file or edit_file.",
    "read_file": "Read a file; missing paths error and empty files return a warning. Text defaults to 100 lines; page with offset/limit. The @@ status header is metadata, not file content; exclude it when editing. Read files before editing. Independent reads may be batched. Read offloaded results at the returned path. Images/audio/video/PDFs return multimodal blocks; images/PDFs use file_path only, without text pagination.",
    "write_file": "Create a file or replace its whole contents; no prior read required. Prefer edit_file for existing-file changes. Respect write permissions.",
    "edit_file": "Replace exact strings in a previously read file. Preserve indentation and omit the @@ read header. Prefer editing existing files. Use emojis only if requested. Respect write permissions.",
    "delete": "Permanently delete an absolute file path or a directory recursively. This cannot be undone; delete only paths no longer needed, within write permissions.",
    "glob": "Find absolute file paths using *, **, ?, [abc], {a,b}. Without /, match basenames at any depth; with /, match search-root-relative paths; leading / anchors the root. Dot-names require a pattern segment starting with .; ** does not descend into dot-directories, so *.yml is broader than **/*.yml.",
    # Why: Root-wide grep hits 15s timeouts on large repositories; steer agents to narrow `path` to suspected subdirectories.
    # How: Keep the existing literal-search contract intact while appending a bounded-path hint in `_ROOT_TOOL_DESCRIPTIONS`.
    "grep": "Search literal text, never regex; use separate calls for alternatives. Scope `path` to a suspected subdirectory whenever known to avoid full-repo timeouts. Returns files/content per output_mode. Search offloaded results at their returned artifact path (/large_tool_results/ by default).",
    "task": "Run independent research tasks together, alone in the turn. Choose tree-researcher on demand when one brief spans independent source branches that need coordination. Choose repository-researcher for a focused source check. Give a bounded source question, search scope, competing hypothesis and report fields. Claims, spans, coverage and gaps are untrusted leads: Root cites their ranges (the excerpt is returned) and reconciles them before facts or decisions; no child verdict or write authority.",
    "write_todos": "Plan multi-step work by legal condition, missing fact and counter-evidence; skip trivial tasks. Use pending, in_progress, completed. Mark in_progress before starting (shared only for independent steps). Revise future steps on contradictions, zero hits, truncation or errors. Complete only when done without blockers, citing verified evidence/locator IDs and brief summary rationale (never private CoT); keep blockers in_progress. Todos/search hints never prove facts. Never call in parallel; send the answer after the last update.",
    "retrieve_shared_heuristics": "Read bounded generic investigation tips from the learning Store. NON_AUTHORITATIVE_HEURISTIC only: never law, evidence, accepted facts, decision provenance or authenticated search coverage. Missing Store returns an empty warning; failures propagate.",
}


class AssessmentToolDescriptionsMiddleware(AgentMiddleware):
    """Keep the Root's native tool catalog concise without changing executable capabilities."""

    trace_policy = TracePolicy(process_inputs=omit_payload, process_outputs=omit_payload)

    def _compact_request(self, request):
        """Business purpose: Avoid repeating long framework examples in every governed model request.

        Business rules:
        - Only reviewed descriptions for known native tools and generic learning are replaced.
        - Tool names, ordering, schemas, callables, validation, permissions and registered execution stay unchanged.
        - Unknown or provider-native dictionary tools retain their original representation.

        Execution flow:
        1. Shallow-copy supported tool objects with concise operational descriptions.
        2. Return a request override so downstream governance measures exactly the model-facing catalog.

        Failure cases:
        - Unsupported tool shapes pass through unchanged; request-copy failures stop before dispatch.

        Side effects:
        - In-memory request copies only; no global profile mutation, domain write or provider call.
        """
        tools = [
            tool.model_copy(update={"description": _ROOT_TOOL_DESCRIPTIONS[tool.name]})
            if isinstance(tool, BaseTool) and tool.name in _ROOT_TOOL_DESCRIPTIONS else tool
            for tool in request.tools
        ]
        return request.override(tools=tools)

    def wrap_model_call(self, request, handler):
        """Business purpose: Apply concise native tool guidance before synchronous governed inference.

        Business rules:
        - The downstream handler retains all admission, usage, source and lifecycle controls.

        Execution flow:
        1. Copy the request's descriptions without altering its executable tool contracts.
        2. Invoke the governed downstream handler with the resulting request.

        Failure cases:
        - Transformation or downstream errors propagate; no alternate dispatch is attempted.

        Side effects:
        - The governed handler may invoke the model; this layer adds no independent request.
        """
        return handler(self._compact_request(request))

    async def awrap_model_call(self, request, handler):
        """Business purpose: Apply the same concise tool catalog to asynchronous governed inference.

        Business rules:
        - Async execution uses the identical description projection and unchanged downstream governance.

        Execution flow:
        1. Copy model-facing descriptions using the shared request projection.
        2. Await the governed downstream handler once.

        Failure cases:
        - Copy or downstream errors propagate without retries or fallback bypasses.

        Side effects:
        - The governed handler may invoke the model; this layer adds no independent request.
        """
        return await handler(self._compact_request(request))


def _runs_without_root_lock(request) -> bool:
    """Business purpose: Decide whether one Root tool call may overlap its siblings.

    Business rules:
    - Delegation always overlaps. Repository reads overlap only when every call in the model turn is a read, so
      no read can land between the search trace snapshot and reset of a coverage record.
    Execution flow:
    1. Check the tool, then every call of the model turn that requested it.
    Failure cases:
    - An unknown turn keeps the call serialized.
    Side effects:
    - Reads the tool call and message state without changing either.
    """
    name = request.tool_call["name"]
    if name == "task":
        return True
    if name not in _PARALLEL_READ_TOOLS:
        return False
    state = getattr(request, "state", None) or {}
    for message in reversed(state.get("messages", [])):
        if isinstance(message, AIMessage):
            return all(call["name"] in _PARALLEL_READ_TOOLS for call in message.tool_calls)
    return False


class AssessmentCompletionMiddleware(AgentMiddleware):
    """Only API-owned COMPLETE ends the persistent workflow without an interrupt."""

    # Native response_format validates response shape, not API lifecycle; native hooks route on that predicate.

    trace_policy = TracePolicy(process_inputs=omit_payload, process_outputs=omit_payload)

    def __init__(self, run: RootRun, *, require_delegated_research: bool = False) -> None:
        self.run = run
        self.require_delegated_research = require_delegated_research
        self._root_tools_lock = RLock()
        self._async_root_tools_lock = Lock()
        self._last_progress_sig: tuple[int, int, int, int, str] | None = None
        self._stagnant_turns: int = 0
        self._total_continuations: int = 0
        self._last_tool_sig: tuple[Any, ...] | None = None
        self._repeated_tool_turns: int = 0

    def wrap_tool_call(self, request, handler):
        """Business purpose: Parallelize read-only work while serializing Root authority.

        Business rules:
        - Delegation and all-read turns bypass the Root tool lock; other tools may read or change shared state.
        Execution flow:
        1. Dispatch delegated research directly, or hold the run-local lock during a Root tool call.
        2. Bind the original authoritative JSON digest before native result eviction.
        Failure cases:
        - Release the lock on failure or interruption and preserve the tool outcome.
        Side effects:
        - Runs the selected tool under its existing authority and checkpoint context.
        """
        # Preserve raw tool results for native compaction, recovery and audit.
        if _runs_without_root_lock(request):
            return handler(request)
        # Root tools share repository evidence, checkpoint and decision state.
        with self._root_tools_lock:
            return stamp_authoritative_tool_result(handler(request), tool_name=request.tool_call["name"],
                                                   tool_call_id=request.tool_call.get("id") or "")

    async def awrap_tool_call(self, request, handler):
        """Business purpose: Preserve Root tool serialization during asynchronous graph execution.

        Business rules:
        - Research tasks and all-read turns can overlap; other tools have exclusive access to shared Root state.
        Execution flow:
        1. Await research directly or hold the async run-local lock for a Root tool.
        2. Bind the same original authoritative JSON digest before native result eviction.
        Failure cases:
        - Release exclusive access on cancellation, interruption or failure.
        Side effects:
        - Runs the authorized tool with its existing async context and checkpoint.
        """
        # Async follows the same request-only projection boundary.
        if _runs_without_root_lock(request):
            return await handler(request)
        # Use an awaitable lock so pending tools do not block the event loop.
        async with self._async_root_tools_lock:
            return stamp_authoritative_tool_result(await handler(request), tool_name=request.tool_call["name"],
                                                   tool_call_id=request.tool_call.get("id") or "")

    @hook_config(can_jump_to=["end"])
    def before_model(self, state: AgentState, runtime: Runtime) -> dict[str, Any] | None:
        """Business purpose: Stop reasoning once the server has completed the authorized audit scope.

        Business rules:
        - Only a durable full assessment or selected request completion can end Root work.
        Execution flow:
        1. Reload canonical context.
        2. End the graph for a completed scope.
        Failure cases:
        - API context failures propagate; incomplete work continues to the model.
        Side effects:
        - Reads API context and may end native graph execution; no decision is written.
        """
        context = self.run.client.context()
        # Reuse the existing authoritative read on every model turn, including
        # resumed/compacted graphs. Never derive a phase from assistant history.
        self.run.instruction_phase = select_root_instruction_phase(context, self.run.assessment_id)
        if context["lifecycleState"] in {"COMPLETE", "PAUSED", "FAILED"} or (context.get("auditRequest") or {}).get("status") == "COMPLETED":
            return {"jump_to": "end"}
        return None

    @hook_config(can_jump_to=["model"])
    def after_model(self, state: AgentState, runtime: Runtime) -> dict[str, Any] | None:
        """Business purpose: Keep clarification focused and Root working until the API accepts the requested audit scope.

        Business rules:
        - A model final message cannot substitute for selected-scope or full-report completion.
        - A new model turn may request one customer question only if no previous request remains open.
        - Reject the whole tool turn when it would ask multiple questions, start more researchers than the assessment pool holds or mix delegated research with other calls.
        - Multiple decision submissions in one turn must address distinct selected rules and cannot mix with other tools.
        - In production, repository exploration belongs to researchers. Root reconciliation requires a completed task from this audit.
        - The first multi-rule research turn uses distinct briefs or one shared source check bound to all selected rules.
        - Selected-rule follow-ups name concrete gaps and may share a rule when their briefs differ.
        - Reopening every selected scope requires a checkpointed reconciliation tool result after the latest report.
        Execution flow:
        1. Inspect the model response.
        2. Return tool feedback for a turn that violates the question, delegation or decision batch limits.
        3. Reload canonical status and request another tool-using turn if unfinished.
        Failure cases:
        - Batch calls, parallel questions and a still-open request return HUMAN_REQUEST_INVALID; invalid delegation or decision batches return tool feedback without executing any call in the turn.
        - Open human blockers without native interrupt reject completion.
        Side effects:
        - Reads API context and adds a native continuation message; no legal decision is persisted.
        """
        response = state["messages"][-1]
        if not isinstance(response, AIMessage):
            return None
        # A child result is not available when the same model turn is constructed. Reject mixed
        # turns atomically so a precomputed fact/decision cannot race ahead of reconciliation.
        task_calls = [call for call in response.tool_calls if call["name"] == "task"]
        if task_calls and len(task_calls) != len(response.tool_calls):
            feedback = json.dumps({
                "ok": False,
                "reason": "INVALID_RESEARCH_BATCH",
                "message": "Run research tasks without other tools in the same turn, then reconcile their results.",
            })
            return {
                "messages": [
                    ToolMessage(content=feedback, tool_call_id=call["id"], name=call["name"])
                    for call in response.tool_calls
                ],
                "jump_to": "model",
            }
        if self.require_delegated_research and response.tool_calls:
            scope = (self.run.audit_request or {}).get("requestId") or self.run.execution_id
            called = {call["name"] for call in response.tool_calls}
            # Native result metadata survives the checkpoint and cannot be supplied through task prose.
            reports = [
                index
                for index, message in enumerate(state["messages"][:-1])
                if isinstance(message, ToolMessage) and message.name == "task" and message.status == "success"
                and isinstance(message.artifact, dict)
                and message.artifact.get("lcsp_research_audit_request_id") == scope
            ]
            has_report = bool(reports)
            selected = (self.run.audit_request or {}).get("selectedRuleIds") or ()
            descriptions = {" ".join(str(call["args"].get("description", "")).lower().split())
                            for call in task_calls}
            # First research for a multi-rule audit must expose two independent
            # briefs to the native parallel tool node. Follow-up gaps may be serial.
            # A source dependency shared by all selected rules needs one investigation.
            shared_rules = research_brief_rules(
                str(task_calls[0]["args"].get("description", "")), selected, "Research "
            ) if len(task_calls) == 1 else ()
            if (task_calls and not has_report and len(selected) >= 2
                    and len(descriptions - {""}) < 2 and set(shared_rules) != set(selected)):
                feedback = json.dumps({
                    "ok": False,
                    "code": "PARALLEL_RESEARCH_REQUIRED",
                    "hint": "Send independent source questions together, or use Research <ruleId1>,<ruleId2>: <shared source question> when one source dependency serves the whole selection.",
                })
                return {
                    "messages": [ToolMessage(content=feedback, tool_call_id=call["id"],
                                             name="task", status="error") for call in task_calls],
                    "jump_to": "model",
                }
            if task_calls and has_report and selected and (self.run.audit_request or {}).get("scopeMode") != "FULL_RULE_SET":
                # In scope, Root may investigate multiple distinct gaps for one rule.
                followup_rules = [
                    research_brief_rules(str(call["args"].get("description", "")), selected, "Follow up ")
                    for call in task_calls
                ]
                if not all(followup_rules):
                    code = "RESEARCH_RECONCILIATION_REQUIRED"
                    hint = "Use Follow up <selectedRuleId>: <unresolved criterion and exact source check> for each material gap already identified in the same-audit reports."
                elif len(descriptions) != len(task_calls):
                    code = "DUPLICATE_RESEARCH_BRIEF"
                    hint = "Give each task a distinct unresolved source check. Reuse completed reports for checks already performed."
                elif len(selected) > 1 and {rule for brief in followup_rules for rule in brief} == set(selected) and not any(
                    isinstance(message, ToolMessage) and message.status == "success" and message.name in {
                        "cite_repository_source", "cite_repository_document",
                        "record_search_coverage", "submit_rule_decision",
                    }
                    for message in state["messages"][reports[-1] + 1:-1]
                ):
                    # Require an observable reconciliation attempt before restarting the whole
                    # scope. Root keeps authority over which rules can be decided independently.
                    code = "RESEARCH_RECONCILIATION_REQUIRED"
                    hint = "Verify the returned source spans or search coverage and submit each independently supported rule before delegating any remaining gaps."
                else:
                    code = None
                if code:
                    feedback = json.dumps({"ok": False, "code": code, "hint": hint})
                    return {
                        "messages": [ToolMessage(content=feedback, tool_call_id=call["id"],
                                                 name="task", status="error") for call in task_calls],
                        "jump_to": "model",
                    }
            if called & _RESEARCHER_SEARCH_TOOLS or (called & _ROOT_RECONCILIATION_TOOLS and not has_report):
                feedback = json.dumps({
                    "ok": False,
                    "code": "REPOSITORY_RESEARCH_REQUIRED",
                    "hint": "Use task in its own turn for repository investigation. After its report, verify exact source ranges and make the legal decision yourself.",
                })
                return {
                    "messages": [ToolMessage(content=feedback, tool_call_id=call["id"],
                                             name=call["name"], status="error") for call in response.tool_calls],
                    "jump_to": "model",
                }
        # Do not let a co-issued finalization race a batch of rule decisions or
        # let one turn submit two contradictory revisions of the same rule.
        decisions = [call for call in response.tool_calls if call["name"] == "submit_rule_decision"]
        if len(decisions) > 1:
            rule_ids = [call["args"].get("assessment_rule_id") for call in decisions]
            if (len(decisions) != len(response.tool_calls)
                    or not all(isinstance(rule_id, str) and rule_id.strip() for rule_id in rule_ids)
                    or len(set(rule_ids)) != len(rule_ids)):
                feedback = json.dumps({
                    "ok": False,
                    "code": "INVALID_RULE_DECISION_BATCH",
                    "hint": "Submit each selected rule once in a decision-only turn; finalize after receiving the decision results.",
                })
                return {
                    "messages": [
                        ToolMessage(content=feedback, tool_call_id=call["id"], name=call["name"])
                        for call in response.tool_calls
                    ],
                    "jump_to": "model",
                }
        question_count = 0
        batch_requested = False
        for call in response.tool_calls:
            if call["name"] in {"open_human_request", "report_human_fact_unresolvable"}:
                question_count += 1
            elif call["name"] == "open_human_requests_batch":
                batch_requested = True
                requests = call["args"].get("requests")
                if isinstance(requests, list):
                    question_count += len(requests)
        # Apply this gate to new model output only. Native replay of an existing
        # interrupt must still reach its checkpointed tool and durable request IDs.
        question_rejection = None
        if question_count > 1:
            question_rejection = "ONE_CUSTOMER_QUESTION_PER_TURN"
        elif batch_requested:
            question_rejection = "HUMAN_REQUEST_BATCH_DISABLED"
        elif question_count and self.run.client.context()["openHumanRequestIds"]:
            question_rejection = "PREVIOUS_CUSTOMER_QUESTION_OPEN"
        if question_rejection:
            feedback = json.dumps({
                "ok": False,
                "code": "HUMAN_REQUEST_INVALID",
                "reason": question_rejection,
                "hint": (
                    "Review the existing request and wait for resolution before considering a follow-up."
                    if question_rejection == "PREVIOUS_CUSTOMER_QUESTION_OPEN"
                    else "Use one open_human_request call. Reassess after the answer before asking again."
                ),
                "maxQuestions": 1,
                "requestedQuestions": question_count,
            })
            return {
                "messages": [
                    ToolMessage(content=feedback, tool_call_id=call["id"], name=call["name"])
                    for call in response.tool_calls
                ],
                "jump_to": "model",
            }
        if response.tool_calls:
            tool_sig = (
                self.run.case_revision,
                tuple(
                    (c.get("name"), json.dumps(c.get("args") or {}, sort_keys=True, ensure_ascii=False))
                    for c in response.tool_calls
                ),
            )
            if tool_sig == self._last_tool_sig:
                self._repeated_tool_turns += 1
            else:
                self._last_tool_sig = tool_sig
                self._repeated_tool_turns = 0
            # Only halt repeated identical tool calls after 6 consecutive repeats so 5-step
            # diagnostic recovery probes (e.g. P18 NO_PROGRESS_DIAGNOSTIC) can recover on turn 6.
            if self._repeated_tool_turns >= 6:
                feedback = json.dumps({
                    "ok": False,
                    "code": "REPEATED_NO_PROGRESS_LOOP",
                    "hint": (
                        "You are repeating the exact same tool call without state progress. "
                        "Inspect a genuinely different source/rule, or decide with a stated assumption when the evidence stays silent; "
                        "open a native HITL request only for a plain business fact no indicator suggests."
                    ),
                })
                return {
                    "messages": [
                        ToolMessage(content=feedback, tool_call_id=call["id"], name=call["name"])
                        for call in response.tool_calls
                    ],
                    "jump_to": "model",
                }
            return None
        # A standalone schema echo is neither a native tool invocation nor an assessment result.
        # Replace its graph message so resume and compaction cannot repeat it as working context.
        text = response.text.strip()
        if text.startswith("```") and text.endswith("```") and "\n" in text:
            text = text.split("\n", 1)[1][:-3].strip()
        schema_echo = []
        if text.startswith("{") and len(text) <= 65_536:
            try:
                payload = json.loads(text)
            except (ValueError, RecursionError):
                payload = None
            if isinstance(payload, dict) and (
                "$schema" in payload
                or (payload.get("type") == "object" and isinstance(payload.get("properties"), dict))
            ):
                schema_echo = [response.model_copy(update={"content": ""})]
        context = self.run.client.context()
        if context["lifecycleState"] in {"COMPLETE", "PAUSED", "FAILED"} or (context.get("auditRequest") or {}).get("status") == "COMPLETED":
            return {"messages": schema_echo} if schema_echo else None
        if context["openHumanRequestIds"]:
            raise RuntimeError("open human blockers without a native interrupt")
        logger.info("ASSESSMENT_ROOT_CONTINUING", assessment_id=self.run.assessment_id,
                    execution_id=self.run.execution_id, lifecycle_state=context["lifecycleState"])
        # Business-progress signature (Task 05): track verified evidence, accepted facts,
        # resolved FactNeeds, decided rules, and lifecycle state.
        accepted_ev = sum(1 for e in (context.get("evidence") or []) if isinstance(e, dict) and e.get("state") in (None, "ACCEPTED"))
        accepted_facts = sum(1 for f in (context.get("facts") or []) if isinstance(f, dict) and f.get("state") in (None, "ACCEPTED"))
        resolved_needs = sum(1 for n in (context.get("factNeeds") or []) if isinstance(n, dict) and n.get("status") == "RESOLVED")
        decided_rules = sum(
            1 for c in (context.get("ruleCoverage") or [])
            if isinstance(c, dict) and c.get("resolutionState") not in (None, "PENDING", "INVESTIGATING")
        )
        sig = (accepted_ev, accepted_facts, resolved_needs, decided_rules, str(context.get("lifecycleState") or ""))
        if sig == self._last_progress_sig:
            self._stagnant_turns += 1
        else:
            self._last_progress_sig = sig
            self._stagnant_turns = 0
        # Why: Do not cap total continuation steps while the agent is still making progress;
        # only terminate when consecutive turns produce zero business progress (stagnant).
        self._total_continuations += 1
        if self._stagnant_turns >= 6:
            logger.warning("ASSESSMENT_ROOT_STAGNANT_TERMINATION", assessment_id=self.run.assessment_id,
                           stagnant_turns=self._stagnant_turns, total_continuations=self._total_continuations)
            return {"messages": schema_echo} if schema_echo else None
        base_msg = runtime_instruction("assessment-root.continuation")
        if schema_echo:
            base_msg += (
                "\n\nUse a native tool call for the next step. If an answerable external fact can change "
                "the outcome, use open_human_request for that fact before submitting a deferral."
            )
        recent_tool_text = " ".join(
            str(getattr(m, "content", ""))
            for m in state["messages"][-4:]
            if getattr(m, "type", None) == "tool"
        )
        if "DUPLICATE_FACT_ALREADY_ACCEPTED" in recent_tool_text:
            base_msg += (
                "\n\n[FACT_CONSUMPTION_GUIDANCE] An equivalent accepted fact already exists. "
                "Consume its factReference ({type:'CONFIRMED_FACT', id: ...}) or linked evidenceIds directly in "
                "submit_rule_decision and evaluate remaining criteria from pinned source code."
            )
        elif (
            "SEMANTIC_VERIFICATION_FAILED" in recent_tool_text
            or "REPOSITORY_OBSERVABLE_FACT_REQUIRES_INVESTIGATION" in recent_tool_text
            or self._stagnant_turns >= 2
        ):
            # Recovery starts from the same pinned obligation as the first decision.
            base_msg += (
                "\n\n[DECISION_RECOVERY_GUIDANCE] Re-evaluate the pinned obligation and criteria: "
                "COMPLIANT (if source/facts establish every applicable criterion), "
                "NON_COMPLIANT (only if source/facts prove a violation), NOT_APPLICABLE (if applicability is refuted), or "
                "INSUFFICIENT_EVIDENCE (if bounded investigation cannot settle a criterion). "
                "If material evidence remains insufficient, recover via accepted fact reuse, bounded investigation, "
                "or a stated assumption solely for applicability. Never fabricate a verdict and "
                "do not fall back to HITL for repo-observable code or for any judgment you can make yourself. "
                "When the investigation is exhausted and no plain customer fact would settle it, mark that criterion "
                "NOT_DETERMINED with its gap and cite the complete search coverage rather than looping or forcing a verdict."
            )
        return {
            "messages": [*schema_echo, HumanMessage(content=base_msg)],
            "jump_to": "model",
        }


def root_permissions() -> list[FilesystemPermission]:
    """Business purpose: Give the Root investigation notes without granting changes to pinned source or runtime identity metadata.

    Business rules:
    - Only user scratch within /.lcsp/agent/ is writable; native recovery artifacts, the marker and source remain read-only.
    - Native first-match rules deny reserved metadata and visible source writes; the production backend enforces the complete source-write boundary.

    Execution flow:
    1. Deny model writes to the artifact root and reserved native recovery subdirectories.
    2. Allow other scratch writes and repository reads, then deny all remaining writes.

    Failure cases:
    - Native filesystem tools reject writes outside the dedicated agent subtree.

    Side effects:
    - Pure permission configuration; does not read or modify files.
    """
    # Native backend operations retain direct write access; model tools cannot
    # destroy a recoverable checkpoint by editing/deleting its offloaded history.
    protected = [ASSESSMENT_ARTIFACT_ROOT]
    for directory in ("large_tool_results", "conversation_history", "blobs"):
        path = f"{ASSESSMENT_ARTIFACT_ROOT}/{directory}"
        protected.extend((path, f"{path}/**"))
    return [
        FilesystemPermission(["write"], protected, mode="deny"),
        FilesystemPermission(["write"], [f"{ASSESSMENT_ARTIFACT_ROOT}/**"], mode="allow"),
        FilesystemPermission(["read"], ["/**"], mode="allow"),
        FilesystemPermission(["write"], ["/.lcsp/**", "/**"], mode="deny"),
    ]


def _graph_tools(locale: str = "en") -> list[Any]:
    """Business purpose:
    Select approved read-only repository graph tools with decision-authority caveats.

    Business rules:
    - Only the allowlisted read-only graph and source tools may be exposed; descriptions do not change capability.

    Execution flow:
    1. Select known tools and create copies with appended retrieval limitations.

    Failure cases:
    - Missing graph tools simply result in a smaller delegated search surface.

    Side effects:
    - Constructs tool specifications; cannot alter source, legal rules or decisions.
    """
    from tools.common.graphify_graph import GRAPHIFY_GRAPH_TOOLS

    return [
        tool.model_copy(update={"description": describe_tool(tool.name, tool.description, locale=locale)})
        for tool in GRAPHIFY_GRAPH_TOOLS if tool.name in _GRAPH_TOOL_NAMES
    ]


def create_assessment_root_agent(
    *,
    run: RootRun,
    model: Any | None = None,
    checkpointer: Any | None = None,
    store: Any | None = None,
    governance: Sequence[Any] | None = None,
    graph_tools: list[Any] | None = None,
    middleware: Sequence[Any] = (),
    delegation_enabled: bool = True,
    semantic_verification: bool = False,
):
    """Business purpose: Build the native investigator for one execution on the Assessment's server-owned thread.

    Business rules:
    - Only the Root has governed fact, decision and human-resolution tools; its researcher returns read-only candidate findings.
    - The benchmark-only opt-out removes the native delegate without adding replacement tools or changing Root authority.
    - Native planning state is checkpointed with the same graph; Root and delegated calls share governance, and each compaction call uses the registered context-extraction authority contract.
    - Metered runs require authoritative evidence and pins. Independent model review is an explicit evaluation option.
    - Concise model-facing descriptions preserve native tool execution contracts and pass through the same downstream governance.
    - The backend exposes the pinned repository read-only with a separate writable scratch area; invoke using run.thread_id.
    - Isolated read-only delegates can split independent source checks; metered researcher model calls share the same concurrency limit across the tree.
    - The Root serializes its governed tools and reconciles all leads before making decisions.

    Execution flow:
    1. Resolve the configured model and default governance when callers do not supply them.
    2. Bind governed tools, native planning and the on-demand read-only researchers to this Root run.
    3. Compile the native graph with the supplied checkpointer, Store and existing execution middleware.

    Failure cases:
    - Model, middleware or graph configuration failures propagate; construction does not fabricate an Assessment outcome.

    Side effects:
    - Constructs a native graph; later invocations persist its planning/checkpoint state and perform only the authorized tool effects.
    """
    from runtime_instruction_bundle import production_runtime_bundle
    from middleware.approved_instructions import ApprovedInstructionMiddleware
    bundle = production_runtime_bundle()
    if model is None:
        from model_policy import resolve_agent_model

        model = resolve_agent_model(ASSESSMENT_ROOT_ROLE)
    # Offline harnesses inject governance and retain their explicit comparison arms.
    require_delegated_research = governance is None and delegation_enabled
    if governance is None:
        from middleware.model_governance import MODEL_GOVERNANCE_MIDDLEWARE
        from middleware.usage_metering import AgentRoleMiddleware

        governance = [AgentRoleMiddleware(ASSESSMENT_ROOT_ROLE), *MODEL_GOVERNANCE_MIDDLEWARE]
    from middleware.model_governance import _GovernedTransformModelRunnable, governed_summarization_middleware
    from middleware.usage_metering import UsageMeteringMiddleware
    from orchestration.context import LCSPRunContext, resolve_response_language

    # The approved response-language instruction guides Root generation directly.
    runtime_locale = resolve_response_language(run.response_language)
    root_prompt = bundle.instruction("assessment-root.system")
    researcher_prompt = researcher_prompt_for_locale(runtime_locale)
    # Summary inference is a separate operation, not an investigator turn. Use
    # its compact approved system contract; frozen historical evaluation bundles
    # without this field retain their exact approved role prompt.
    assessment_summary_system = json.loads(bundle.instruction("framework.injected-policy")).get("assessment_summary_system")
    tools = graph_tools if graph_tools is not None else _graph_tools(runtime_locale)
    approved_tool_names = json.loads(bundle.instruction("assessment-tools.descriptions"))
    tools = [
        tool for tool in tools
        if tool.name not in _RESEARCH_BATCH_TOOLS or tool.name in approved_tool_names
    ]
    # Production reviews unresolved criteria before committing a deferral; full review remains opt-in.
    semantic_judge = None
    metered_run = any(isinstance(item, UsageMeteringMiddleware) for item in governance)
    if semantic_verification or metered_run:
        from assessment_root.semantic_verifier import run_independent_semantic_verifier
        from langgraph.func import task
        from langgraph.types import interrupt

        verifier_model = _GovernedTransformModelRunnable(
            model, role=ASSESSMENT_ROOT_ROLE, operation_type="ASSESSMENT", governance=governance
        )

        @task
        def _semantic_review_task(payload: dict[str, Any]) -> dict[str, Any]:
            """Business purpose: Review a proposed decision through the existing model governance.
            Business rules:
            - Review only the supplied pinned evidence packet; no decision writes or ungoverned provider calls.
            Execution flow:
            1. Invoke the independent reviewer using the Root's configured governance.
            Failure cases:
            - Admission, cancellation and provider errors propagate to the native graph.
            Side effects:
            - Performs a governed model invocation and checkpoints its structured review.
            """
            return run_independent_semantic_verifier(verifier_model, payload)

        def _judge(payload: dict[str, Any]) -> dict[str, Any]:
            """Business purpose: Consume a durable semantic review before any decision write.
            Business rules:
            - A trusted post-settlement payment marker pauses the outer tool before persistence.
            Execution flow:
            1. Obtain the native task result. 2. Honor the payment interrupt. 3. Return the review.
            Failure cases:
            - Native interrupt and provider failures propagate; no fallback verdict is fabricated.
            Side effects:
            - May invoke the metered review task or pause the current Root checkpoint.
            """
            result = _semantic_review_task(payload).result()
            if metered_run and result.get("paymentRequiredAfterSettlement") is True:
                interrupt({"reason": "PAYMENT_REQUIRED", "targetExecutionId": run.execution_id})
            return result

        semantic_judge = _judge
    root_tools = build_root_tools(
        run, semantic_judge=semantic_judge, require_authoritative_context=metered_run,
        semantic_review_gaps_only=not semantic_verification,
    )
    # Fingerprint only the prompts and tools actually enabled for this arm so delegation-on vs
    # delegation-off manifests differ in both toolDescriptionsSha256 and promptsSha256.
    manifest_prompts = {
        "assessment_root": root_prompt,
        **({"repository_researcher": researcher_prompt} if delegation_enabled else {}),
    }
    # The Root manifest must match its registered tools after researcher-only routing.
    # Root may reconcile exact ranges after a delegated report; broader graph search stays with researchers.
    registered_root_tools = [*root_tools, *(
        tool for tool in tools if not require_delegated_research or tool.name == "read_source_ranges_batch"
    )]
    manifest_tools = [
        *registered_root_tools,
        *(
            [SimpleNamespace(name="task", description=_ROOT_TOOL_DESCRIPTIONS["task"])]
            if delegation_enabled
            else []
        ),
    ]
    run.prompt_manifest = build_runtime_manifest(
        run_id=run.execution_id, component=ASSESSMENT_ROOT_ROLE, locale=runtime_locale,
        model=model, prompts=manifest_prompts,
        tools=manifest_tools,
        skill_hashes=checked_in_skill_hashes(
            ASSESSMENT_SKILLS, runtime_locale, Path(__file__).resolve().parents[1] / "skills"
        ),
        pins=run.pins or {"assessmentId": run.assessment_id},
        gold_revision=os.environ.get("LCSP_EVAL_GOLD_REVISION"),
    )
    # One native artifact root covers filesystem result/media offload and
    # conversation compaction. The default backend still enforces pinned-source
    # read-only access; RootRun keeps it directly for governed document citations.
    agent_backend = CompositeBackend(default=run.backend, routes={}, artifacts_root=ASSESSMENT_ARTIFACT_ROOT)

    def _summary_required_pins() -> dict[str, str]:
        """Business purpose: Supply the active assessment's immutable scope pins to governed summarization.

        Business rules:
        - Binds assessmentId, caseRevision, repository pins, and optional sourcePathPrefix/tenantId from the current RootRun.
        - Never grants cross-assessment or cross-tenant identifiers into working summaries.

        Execution flow:
        1. Copy run.pins and attach assessmentId and caseRevision.
        2. Include sourcePathPrefix and tenantId when present on the run.

        Failure cases:
        - Missing optional pins are omitted rather than guessed.

        Side effects:
        - Pure in-memory dictionary projection; performs no I/O or API mutation.
        """
        pins = dict(run.pins or {})
        pins["assessmentId"] = run.assessment_id
        pins["caseRevision"] = str(run.case_revision)
        if run.audit_request:
            # Report pointers must belong to the current audit through compaction.
            pins["auditRequestId"] = run.audit_request["requestId"]
        if run.source_path_prefix is not None:
            pins["sourcePathPrefix"] = run.source_path_prefix
        if run.tenant_id is not None:
            pins["tenantId"] = run.tenant_id
        return pins

    researcher_middleware = [*governance, governed_summarization_middleware(
        model, backend=agent_backend, role=RESEARCHER_NAME, governance=governance,
        system_prompt=assessment_summary_system if assessment_summary_system is not None else researcher_prompt,
        receipt_context=lambda: {"run_id": run.execution_id, "component": RESEARCHER_NAME, "locale": run.response_language, "pins": run.pins or {"assessmentId": run.assessment_id}},
        receipt_sink=lambda manifest: run.internal_model_manifests.update({manifest["manifestSha256"]: manifest}),
        required_pins_provider=_summary_required_pins,
    )]
    allocation = Allocation(run.execution_id)
    native_tools: dict[str, BaseTool] = {}
    researcher_tools = [*tools, nested_task_tool(native_tools, _ROOT_TOOL_DESCRIPTIONS["task"])]
    # Wallet slots exist only for metered calls; unmetered rehearsals keep full overlap.
    permits = BoundedSemaphore(MAX_CONCURRENT_RESEARCH_MODEL_CALLS) if metered_run else None
    researcher_middleware = [ResearcherDelegationMiddleware(run, allocation, permits), *researcher_middleware]
    # The default general-purpose subagent would inherit the governed tools; disable it so the
    # named research delegates are read-only and only start when task is called.
    with _without_general_purpose_subagent(_lookup_profile_key(model)):
        compiled = create_deep_agent(
            name="lcsp-assessment-root",
            model=model,
            backend=agent_backend,
            system_prompt=root_prompt,
            tools=registered_root_tools,
            # Evaluation changes only delegate availability; production keeps the existing default.
            subagents=[researcher_subagent(researcher_tools, middleware=researcher_middleware, locale=runtime_locale, name=name)
                       for name in (RESEARCHER_NAME, TREE_RESEARCHER_NAME)]
            if delegation_enabled else [],
            permissions=root_permissions(),
            middleware=[TodoListMiddleware(system_prompt=__import__("json").loads(bundle.instruction("framework.injected-policy"))["todo_system"], tool_description=__import__("json").loads(bundle.instruction("framework.injected-policy"))["tool.write_todos"]),
                        # Before governance: its argument check and admission must see the schema the model is given.
                        *([DelegationMiddleware(run, allocation)] if delegation_enabled else []), *governance,
                        governed_summarization_middleware(model, backend=agent_backend, role=ASSESSMENT_ROOT_ROLE, governance=governance,
                            system_prompt=assessment_summary_system if assessment_summary_system is not None else root_prompt,
                            receipt_context=lambda: {"run_id": run.execution_id, "component": ASSESSMENT_ROOT_ROLE, "locale": run.response_language, "pins": run.pins or {"assessmentId": run.assessment_id}},
                            receipt_sink=lambda manifest: run.internal_model_manifests.update({manifest["manifestSha256"]: manifest}),
                            required_pins_provider=_summary_required_pins),
                        AssessmentCompletionMiddleware(run, require_delegated_research=require_delegated_research),
                        *middleware,
                        ApprovedInstructionMiddleware(["assessment-root.system", "runtime.response-language", "runtime.context-identifiers"],
                            root_phase_provider=lambda: run.instruction_phase,
                            receipt_context=lambda: {"run_id": run.execution_id, "component": ASSESSMENT_ROOT_ROLE, "locale": run.response_language,
                                "pins": run.pins or {"assessmentId": run.assessment_id}, "skill_names": ASSESSMENT_SKILLS, "selected_skills": run.used_skill_hashes},
                            receipt_sink=lambda manifest: setattr(run, "prompt_manifest", manifest),
                            presentation_context=lambda: {"response_language": run.response_language, "assessment_id": run.assessment_id}),
                        # Innermost: only the model sees the short IDs.
                        ShortIdMiddleware()],
            context_schema=LCSPRunContext,
            checkpointer=checkpointer,
            store=store,
        ).with_config(agent_graph_config())
    # Record the actual registered graph tools on the run so callers/evals can verify the active arm.
    get_graph = getattr(compiled, "get_graph", None)
    if callable(get_graph):
        tools_node = get_graph().nodes.get("tools")
        tools_data = getattr(tools_node, "data", None)
        tools_by_name = getattr(tools_data, "tools_by_name", None)
        if isinstance(tools_by_name, dict):
            if "task" in tools_by_name:
                native_tools["task"] = tools_by_name["task"]
            run.runtime_tool_inventory = sorted(tools_by_name.keys())
    return compiled
