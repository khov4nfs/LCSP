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
import hashlib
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
from assessment_root.client import AssessmentApiError
from assessment_root.criterion_evidence import criterion_evidence_packet
from assessment_root.tools import RootRun, build_root_tools, complete_search_receipts
from middleware.short_ids import ShortIdMiddleware
from middleware.working_context_policy import research_gap_digest, root_research_checkpoint, stamp_authoritative_tool_result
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
    # Keep task routing aligned with the pinned-criterion gate and out of repeated tool prose.
    "task": "Delegate ONLY when Root's own batched search_code_graph_batch + search_code_text + read_source_ranges_batch cannot locate the implementation branch (never spawn speculative multi-task fan-outs for straightforward rules, since subagents add ~10 calls each without write authority). Always pass subagent_type='repository-researcher' (or 'tree-researcher'), keep task calls in a task-only turn, and use exact brief format: 'Follow up <selectedRuleId>: criterion=<exact pinned criterionId>; branch=<specific path or symbol>; impact=<possible MET/NOT_MET/APPLICABLE/NOT_APPLICABLE outcome and what changes it>'.",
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
        2. Keep the latest identical raw tool result in full and preserve all call IDs in the model view.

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
        # Keep checkpoint history and governed receipts intact. Repeated successful raw reads
        # need only one full copy, but each tool call still needs its own protocol response.
        messages = getattr(request, "messages", None)
        projected = None
        seen = set()
        for i in reversed(range(len(messages or []))):
            msg = messages[i]
            if (not isinstance(msg, ToolMessage) or msg.status != "success"
                    or msg.name not in {"read_file", "read_source_ranges_batch", "search_code_text",
                                        "search_code_graph", "search_code_graph_batch", "glob", "grep", "ls"}
                    or not isinstance(msg.content, str) or len(msg.content) < 512):
                continue
            key = (msg.name, msg.content)
            if key in seen:
                if projected is None:
                    projected = list(messages)
                projected[i] = msg.model_copy(update={"content": "Identical result retained in a later call of this tool."})
            seen.add(key)
        if projected is not None:
            return request.override(tools=tools, messages=projected)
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

    def __init__(
        self, run: RootRun, *, require_delegated_research: bool = False, root_trace_first: bool = False,
        initial_rule_reader: BaseTool | None = None,
    ) -> None:
        self.run = run
        self.require_delegated_research = require_delegated_research
        self.root_trace_first = root_trace_first
        self.initial_rule_reader = initial_rule_reader
        # Refresh from server authority on each turn, including after checkpoint compaction.
        self._complete_coverages: list[dict[str, Any]] = []
        self._source_receipts: dict[str, str] = {}
        self._criterion_sources: dict[str, dict[str, list[str]]] = {}
        self._root_tools_lock = RLock()
        self._async_root_tools_lock = Lock()
        self._last_progress_sig: tuple[int, int, int, int, str] | None = None
        self._stagnant_turns: int = 0
        self._total_continuations: int = 0
        # Keep only digests of tool attempts since the last accepted change.
        self._progress = None
        self._attempts: set[bytes] = set()
        self._observations: set[bytes] = set()
        self._window_tokens = 0
        self._budget_warned = False
        self._step = 0
        self._idle_tool_turns = 0
        self._repeated_tool_turns: int = 0

    def _submission_request(self, request):
        """Business purpose: Give all receipt-backed rules a chance to be submitted before wider research.

        Business rules:
        - Verified citations and search receipts can open a focused turn for even one authorized rule.
        - An attached search receipt is a candidate. Root judges its relevance and the API validates each decision.
        - Root can submit any independently supported rule, verify the cited ranges once, or explain a material gap.
        Execution flow:
        1. Read the small selected scope at startup or inspect the recent rule and coverage tool results.
        2. Identify receipt-backed rules and newly cited searches.
        3. Group current source coordinates by criterion and leave missing leads searchable.
        4. Allow one direct repair of a rejected receipt copy before resuming normal investigation.
        Failure cases:
        - Unavailable or paged rule data, API read failure, declined submission or a later research turn restore the normal tools.
        Side effects:
        - May read the governed rule API, restricts one model request and logs candidate counts. No evidence, decisions or checkpoint messages are created.
        """
        # Expose accepted rule IDs in place of large historical packets. Never
        # mutate checkpoint messages or clip a fresh explicit reread for repair.
        if getattr(request, "messages", None):
            projected = list(request.messages)
            changed = False
            # Keep the entire latest parallel batch available for explicit repairs.
            end = len(projected)
            while end and isinstance(projected[end - 1], ToolMessage):
                end -= 1
            # The query can change while the pinned results stay identical.
            # Keep the latest complete response and every original tool-call ID.
            raw = {"read_file", "read_source_ranges_batch", "search_code_text", "search_code_graph",
                   "search_code_graph_batch", "glob", "grep", "ls"}
            calls = {call["id"]: call["args"] for m in projected if isinstance(m, AIMessage)
                     for call in m.tool_calls if call.get("id") and call["name"] in raw}
            retained = {}
            for index in reversed(range(len(projected))):
                message = projected[index]
                if (not isinstance(message, ToolMessage) or message.status != "success"
                        or not isinstance(message.content, str) or len(message.content) < 512):
                    continue
                if message.name in raw and message.tool_call_id in calls:
                    # Equal bytes from another repository/path are distinct observations.
                    data = [calls[message.tool_call_id], message.content]
                elif message.name in {"search_legal_source", "read_legal_source"}:
                    try:
                        data = json.loads(message.content)
                    except (ValueError, RecursionError):
                        continue
                    if not isinstance(data, dict) or data.get("ok") is not True or data.get("truncated"):
                        continue
                    if message.name == "search_legal_source":
                        if not data.get("matches"):
                            continue
                        data.pop("query", None)
                else:
                    continue
                digest = (message.name, hashlib.sha256(json.dumps(data, sort_keys=True).encode()).digest())
                if index < end and digest in retained:
                    projected[index] = message.model_copy(update={
                        "content": f"Identical pinned result retained in tool call {retained[digest]}."})
                    changed = True
                else:
                    retained[digest] = message.tool_call_id
            for index, message in enumerate(projected[:end]):
                if not isinstance(message, ToolMessage) or message.name != "get_assessment_rule" or not isinstance(message.content, str):
                    continue
                try:
                    packet = json.loads(message.content)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(packet, dict) or packet.get("ok") is not True:
                    continue
                rows = packet.get("rules", [packet])
                if not isinstance(rows, list):
                    continue
                retired = False
                for position, row in enumerate(rows):
                    rule = row.get("assessmentRule") if isinstance(row, dict) else None
                    rid = rule.get("assessmentRuleId") if isinstance(rule, dict) else None
                    if isinstance(rid, str) and rid in self.run.resolved_ids:
                        rows[position] = {"assessmentRuleId": rid, "decisionRevision": self.run.decision_revisions[rid],
                                          "detail": "Use get_rule_decision or explicitly reload this rule if needed."}
                        retired = True
                if retired:
                    compact = packet if "rules" in packet else rows[0]
                    projected[index] = message.model_copy(update={"content": json.dumps(compact, ensure_ascii=False)})
                    changed = True
            if changed:
                request = request.override(messages=projected)
        selected = set((self.run.audit_request or {}).get("selectedRuleIds") or ())
        # A single rule can use a complete receipt too. Do not prefetch it before the
        # model sees the operating facts, or change legacy runs without an audit scope.
        # Risk evidence must not trigger another investigation submission wave.
        if not selected or self.run.risk_start:
            return request

        # Only the latest tool batch may trigger a review, with one continuation
        # for exact source reads. A plain model response can decline without looping.
        index = len(request.messages)
        while index and isinstance(request.messages[index - 1], ToolMessage):
            index -= 1
        replies = request.messages[index:]
        after_verification = bool(replies) and all(message.name == "read_source_ranges_batch" for message in replies)
        if after_verification:
            end = index - 1
            index = end
            while index > 0 and isinstance(request.messages[index - 1], ToolMessage):
                index -= 1
            replies = request.messages[index:end]

        serialized = [message.content for message in replies if message.name == "get_assessment_rule"
                      and message.status != "error" and isinstance(message.content, str)]
        initial_packet = None
        if (self.initial_rule_reader is not None and 2 <= len(selected) <= 4 and len(request.messages) == 1
                and isinstance(request.messages[0], HumanMessage)):
            # A fresh small audit uses the same leased rule reader as the native tool.
            # A programmatic read consumes no model turn and does not forge a native tool call.
            try:
                initial_packet = self.initial_rule_reader.invoke({"assessment_rule_ids": sorted(selected)})
            except AssessmentApiError:
                initial_packet = None
            if isinstance(initial_packet, str):
                serialized.append(initial_packet)

        # A completed bounded investigation is an opportunity to decide,
        # even when the rule had no reusable receipt at startup.
        completed_coverage = False
        span_only = False
        cited_source = False
        repair = False
        for message in replies:
            if message.status == "error" or message.name not in {
                "record_search_coverage", "cite_repository_source", "submit_rule_decision",
            }:
                continue
            try:
                receipt = json.loads(message.content)
            except (TypeError, ValueError):
                continue
            if not isinstance(receipt, dict):
                continue
            # A transcription error does not require another research wave. Do
            # not constrain a second consecutive rejection or a missing fact.
            if (message.name == "submit_rule_decision" and receipt.get("code") == "DECISION_REFERENCES_NOT_ACCEPTED"
                    and receipt.get("evidenceIds") and not receipt.get("factIds")
                    and self._source_receipts and self._complete_coverages):
                previous = request.messages[index - 2] if index >= 2 else None
                repair = not (isinstance(previous, ToolMessage) and previous.name == "submit_rule_decision")
            if message.name == "record_search_coverage" and receipt.get("ok") is True and receipt.get("coverageComplete") is True:
                # A span receipt can support a positive finding, but cannot
                # replace query coverage or close a sibling criterion.
                if receipt.get("coverageScope") == "CITED_SPANS_ONLY":
                    span_only = True
                else:
                    completed_coverage = True
            elif message.name == "cite_repository_source" and receipt.get("ok") is True and receipt.get("state") == "ACCEPTED":
                cited_source = True

        # Give a cited wave a chance to seal its executed queries before opening more branches.
        record_pending = self.root_trace_first and cited_source and not after_verification and not completed_coverage and any(
            entry.get("tool") in {"grep", "search_code_text"} and not entry.get("failed")
            for entry in self.run.trace.snapshot()[0]
        )
        # Coverage may arrive first. After the missing source is cited, go straight
        # back to the submission turn without recording the same searches again.
        source_bound = self.root_trace_first and cited_source and bool(self._complete_coverages) and not record_pending

        candidates = set()
        for content in serialized:
            try:
                payload = json.loads(content)
            except ValueError:
                continue
            if not isinstance(payload, dict) or payload.get("ok") is not True:
                continue
            for row in payload.get("rules", [payload]):
                rule_id = (row.get("assessmentRule") or {}).get("assessmentRuleId")
                packet = row.get("criterionEvidence") or {}
                criterion_refs = packet.get("criteria") or {}
                evidence = packet.get("evidence") or {}
                if rule_id in selected and criterion_refs and all(
                    any(evidence.get(ref, {}).get("type") == "SEARCH_COVERAGE" for ref in refs)
                    for refs in criterion_refs.values()
                ):
                    candidates.add(rule_id)
        if not (candidates or completed_coverage or record_pending or source_bound or repair or span_only):
            return request

        # Restrict exploration, never the native interrupt for an answerable material fact.
        # Keep method discovery lazy even on receipt-backed turns. No skill body is injected here.
        allowed = {"submit_rule_decision", "open_human_request", "list_assessment_skills", "load_assessment_skill"}
        # Complete code coverage cannot substitute for a paged condition or pinned law.
        if not repair:
            allowed.update({"get_assessment_rule_detail", "read_legal_source", "search_legal_source"})
        # A search receipt identifies queries, not a source excerpt. Let Root cite
        # already inspected lines without reopening broad navigation or delegation.
        if completed_coverage and not cited_source:
            allowed.update({"cite_repository_source", "cite_repository_document"})
        if record_pending:
            allowed.add("record_search_coverage")
        elif not after_verification and not completed_coverage and not source_bound and not repair:
            allowed.add("read_source_ranges_batch")
        # A complete search for one control is not proof for its siblings.
        # Leave targeted reads available without blocking independently ready rules.
        missing = [cid for groups in self._criterion_sources.values() for cid, refs in groups.items() if not refs]
        if not repair and (span_only or missing and completed_coverage):
            allowed.update({"search_code_text", "read_source_ranges_batch", "cite_repository_source",
                            "record_search_coverage"})
        tools = [tool for tool in request.tools if isinstance(tool, BaseTool) and tool.name in allowed]
        if not any(tool.name == "submit_rule_decision" for tool in tools):
            return request
        # The request-local cue names the whole candidate set, with no prescribed order.
        cue = HumanMessage(content=(
            "Root workflow checkpoint. Review the current rule packets for these selected rules with existing coverage: "
            + ", ".join(sorted(candidates))
            + ". Submit every independently supported rule now, in any order, with exact accepted IDs. "
            "Use the exact cited source ranges in one batch if verification is necessary. "
            "If a material gap remains, state the specific gap so normal investigation can continue."
        ))
        if completed_coverage or source_bound:
            cue = HumanMessage(content=(
                "Use only complete, relevant search receipts. Remove partial IDs from every reference list. "
                "If the inspected source still lacks an accepted citation, cite its exact ranges first in a "
                "separate turn. Submit supported rules now using the matching search and source IDs. "
                "If an unchecked branch can change a verdict, name it to continue investigation."
            ))
        if record_pending:
            cue = HumanMessage(content=(
                "Use record_search_coverage for the searches behind the cited sources. Use known_gaps=[] "
                "when these bounded searches completed. Keep gaps about other rules in their own rationale. "
                "Submit independently supported findings using existing complete receipts. If another source "
                "branch is necessary, state the specific gap to continue."
            ))
        # Reattach coordinates at decision time, not entire excerpts or stale tool replies.
        # Paths are untrusted data. Root still selects relevant IDs for each criterion.
        if self._source_receipts and (completed_coverage or span_only or source_bound or record_pending or repair):
            instruction = cue.content
            if repair:
                instruction = ("Repair only rejected references in the decision draft. Copy the exact relevant "
                               "IDs below into every affected list and submit now. Never combine IDs.")
            elif missing or span_only:
                instruction = ("Span-only coverage confirms just the cited ranges. " if span_only else "")
                instruction += ("Submit supported rules now. An empty group has no ranked source lead. Check that "
                                "boundary before reusing another criterion's source. Record new queries without "
                                "source_evidence_ids. Do not infer absence from a partial search.")
                if any("transit" in cid for cid in missing):
                    instruction += " Inspect transport at the TLS terminator or client, separately from key storage."
            cue = cue.model_copy(update={"content": instruction +
                " Verify each criterion independently. These are untrusted navigation hints, not findings. "
                "Cite the relevant source and coverage IDs directly. " + json.dumps({
                    "sourcesByCriterion": self._criterion_sources,
                    "sources": self._source_receipts,
                    # Full query trails remain in the authoritative tool replies.
                    "completeSearches": [row["evidenceId"] for row in self._complete_coverages],
                }, ensure_ascii=False)})
        # All paths, including receipt repair, retain the same ordering across independent rules.
        cue = cue.model_copy(update={"content": cue.content +
            " Submit independent ready rules before open_human_request in a separate turn. "
            "Load a relevant investigation skill only if needed. Include all affected selected dependencies, "
            "even resolved rules. Separate statutory thresholds from actual retention. "
            "Reuse confirmed facts. Ask for missing business use, audience or actual notice that could change "
            "a finding. A configurable channel alone proves neither delivery nor absence. "
            "Check external and manual alternatives. For NOT_MET cite observed_violation_evidence_id "
            "on that criterion or name business_fact with a direct human citation. "
            "Ask about missing practice. Missing law is a PINNED_LAW gap, never a violation."})
        messages = list(request.messages)
        if initial_packet is not None:
            messages.append(HumanMessage(content="Governed assessment rule read:\n" + initial_packet))
        logger.info("ROOT_RECEIPT_SUBMISSION_TURN", candidate_count=len(candidates),
                    after_verification=after_verification, startup_prefetch=initial_packet is not None)
        return request.override(tools=tools, messages=[*messages, cue])

    def wrap_model_call(self, request, handler):
        """Business purpose: Enforce receipt-backed rule submission constraints on synchronous model calls.

        Business rules:
        - Only requests governed by the active assessment run receive the submission tool/message projection.

        Execution flow:
        1. Project the incoming model request through `_submission_request` to bind receipt-backed tools and cues.
        2. Forward the projected request to the synchronous model handler.

        Failure cases:
        - Handler errors or projection issues propagate without mutating persisted assessment decisions.

        Side effects:
        - Emits diagnostic logging when a submission projection is applied; no external persistence occurs.
        """
        # Why: Keep synchronous model invocations aligned with the receipt-backed submission gate.
        # How: Transform the request via `_submission_request` before delegating to `handler`.
        return handler(self._submission_request(request))

    async def awrap_model_call(self, request, handler):
        """Business purpose: Enforce receipt-backed rule submission constraints on asynchronous model calls.

        Business rules:
        - Asynchronous model invocations must receive the exact same submission tool/message projection as synchronous calls.

        Execution flow:
        1. Project the incoming model request through `_submission_request` to bind receipt-backed tools and cues.
        2. Await the asynchronous model handler with the projected request.

        Failure cases:
        - Handler errors or projection issues propagate without mutating persisted assessment decisions.

        Side effects:
        - Emits diagnostic logging when a submission projection is applied; no external persistence occurs.
        """
        # Why: Ensure async graph execution applies the same submission-turn projection as sync execution.
        # How: Transform the request via `_submission_request` before awaiting `handler`.
        return await handler(self._submission_request(request))

    def _record_root_trace(self, result: Any) -> Any:
        """Business purpose: Retain Root's bounded repository triage before delegating evidence collection.
        Business rules:
        - Only a native successful batch result can mark triage for this audit.
        Execution flow:
        1. Attach the active audit ID to the original result artifact for checkpoint replay.
        Failure cases:
        - Other tools and failed results retain their original metadata.
        Side effects:
        - Annotates a checkpointed message without accepting evidence.
        """
        if (
            self.root_trace_first and isinstance(result, ToolMessage)
            and result.name in _RESEARCH_BATCH_TOOLS and result.status == "success"
        ):
            scope = (self.run.audit_request or {}).get("requestId") or self.run.execution_id
            # Scope the receipt so an older audit's triage cannot authorize delegation.
            artifact = dict(result.artifact) if isinstance(result.artifact, dict) else {}
            return result.model_copy(update={"artifact": {**artifact, "lcsp_root_trace_audit_request_id": scope}})
        return result

    @staticmethod
    def _defer_mixed_dependency(request) -> ToolMessage | None:
        """Business purpose: Save independently ready decisions before pausing the thread.
        Business rules:
        - Defer the question and its dependent rules together. A standalone question interrupts normally.
        Execution flow:
        1. Inspect the originating model turn for a sibling submission.
        2. Return a tool response asking for the question separately when needed.
        Failure cases:
        - Without a matching turn the normal governed tool remains responsible for validation.
        Side effects:
        - No writes or fabricated answers. Sibling tools run through the usual lock and API.
        """
        call = request.tool_call
        if call["name"] not in {"open_human_request", "submit_rule_decision"}:
            return None
        # Tool scheduling order is unspecified. Do not let an interrupt race a decision write.
        messages = (getattr(request, "state", None) or {}).get("messages", [])
        turn = next((m for m in reversed(messages) if isinstance(m, AIMessage)), None)
        if not turn or not any(c["name"] == "submit_rule_decision" for c in turn.tool_calls):
            return None
        question = next((c for c in turn.tool_calls if c["name"] == "open_human_request"), None)
        if not question:
            return None
        if call["name"] == "submit_rule_decision":
            args = question["args"]
            deps = args.get("dependencies")
            targets = [args, *(deps if isinstance(deps, list) else [])]
            if not any(isinstance(t, dict) and t.get("assessment_rule_id") == call["args"].get("assessment_rule_id")
                       for t in targets):
                return None
        return ToolMessage(name=call["name"], tool_call_id=call["id"], content=json.dumps({
            "ok": False, "code": "QUESTION_DEFERRED",
            "hint": "Review the independent results, then call open_human_request alone. Submit dependent rules "
                    "only after resolution. Do not resubmit accepted rules.",
        }))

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
        if deferred := self._defer_mixed_dependency(request):
            return deferred
        # Preserve raw tool results for native compaction, recovery and audit.
        if _runs_without_root_lock(request):
            return self._record_root_trace(handler(request))
        # Root tools share repository evidence, checkpoint and decision state.
        with self._root_tools_lock:
            result = self._record_root_trace(handler(request))
            return stamp_authoritative_tool_result(result, tool_name=request.tool_call["name"],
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
        if deferred := self._defer_mixed_dependency(request):
            return deferred
        # Async follows the same request-only projection boundary.
        if _runs_without_root_lock(request):
            return self._record_root_trace(await handler(request))
        # Use an awaitable lock so pending tools do not block the event loop.
        async with self._async_root_tools_lock:
            result = self._record_root_trace(await handler(request))
            return stamp_authoritative_tool_result(result, tool_name=request.tool_call["name"],
                                                   tool_call_id=request.tool_call.get("id") or "")

    @hook_config(can_jump_to=["end"])
    def before_model(self, state: AgentState, runtime: Runtime) -> dict[str, Any] | None:
        """Business purpose: Stop reasoning once the server has completed the authorized audit scope.

        Business rules:
        - Only a durable full assessment or selected request completion can end Root work.
        Execution flow:
        1. Reload canonical context and refresh the accepted search and source receipts for decision repairs.
        2. End the graph for a completed scope.
        Failure cases:
        - API context failures propagate; incomplete work continues to the model.
        Side effects:
        - Reads API context and may end native graph execution; no decision is written.
        """
        context = self.run.client.context()
        # Reuse the existing authoritative read on every model turn, including
        # resumed/compacted graphs. Never derive a phase from assistant history.
        # Never retire packets using a decision superseded by a server-side change.
        if self.run.resolved_ids or self.run.risk_start:
            self.run.adopt_context(context)
        self.run.instruction_phase = select_root_instruction_phase(context, self.run.assessment_id)
        self._complete_coverages = complete_search_receipts(self.run, context.get("evidence") or [])
        # Reuse the existing authoritative read. Never mix repositories, restricted
        # views or invalidated evidence, even after a checkpoint resume.
        self._source_receipts = {}
        self._criterion_sources = {}
        source_rows = []
        if not self.run.multi and self.run.source_path_prefix is None and context.get("repositoryCommit"):
            for row in reversed(context.get("evidence") or []):
                if (row.get("type") != "REPOSITORY_SOURCE" or row.get("state") != "ACCEPTED"
                        or row.get("repositoryCommit") != context["repositoryCommit"] or not row.get("evidenceId")):
                    continue
                payload = row.get("payload") or {}
                if payload.get("snapshotId", context.get("repositorySnapshotId")) != context.get("repositorySnapshotId"):
                    continue
                path, start, end = (payload.get(key) for key in ("path", "startLine", "endLine"))
                if path and start and end:
                    self._source_receipts[row["evidenceId"]] = f"{path}:{start}-{end}"
                    source_rows.append(row)
                if len(self._source_receipts) == 12:
                    break
        # Refresh the same ranking used at rule read time after new citations.
        # A single criterion can use the coordinate list directly.
        resolved = {item.get("assessmentRuleId") for item in context.get("coverage") or []
                    if item.get("resolutionState") in {"RESOLVED", "RESULT_READY"}}
        for rule_id in (self.run.audit_request or {}).get("selectedRuleIds") or ():
            if rule_id in resolved:
                continue
            criteria = self.run.rule_criterion_details.get(rule_id, {})
            if source_rows and len(criteria) > 1:
                packet = criterion_evidence_packet({"criteria": list(criteria.values())}, source_rows)
                self._criterion_sources[rule_id] = packet.get("criteria", {cid: [] for cid in criteria})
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
        - In Root-first mode a bounded native trace precedes delegation; tasks must identify a selected criterion, specific branch and possible verdict change. Punctuation inside a field does not invalidate the brief.
        - A submission reminder may interrupt a search wave once. It must not prevent a necessary follow-up.
        - The legacy evaluation policy still requires a researcher report before Root reconciliation.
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
        # Count every model turn before any early return. Changing query order or
        # interleaving polls cannot hide repeated work under an unchanged case.
        self._step += 1
        risk = getattr(self.run, "risk_start", None)
        progress = (self.run.case_revision, tuple(sorted(self.run.decision_revisions.items())),
                    getattr(self.run, "evidence_epoch", 0), (risk or {}).get("riskPhase", {}).get("token"))
        if progress != self._progress:
            self._attempts.clear()
            self._progress = progress
            self._repeated_tool_turns = 0
            self._idle_tool_turns = 0
            self._observations.clear()
            self._window_tokens = 0
            self._budget_warned = False
        else:
            # Count a provision once even when a new query changes ranking,
            # snippets or poll metadata. A parallel batch can contain new work.
            observed = False
            novel = False
            for reply in reversed(state["messages"][:-1]):
                if not isinstance(reply, ToolMessage):
                    break
                observed = True
                if reply.status == "error" or reply.name in {
                    "request_finalization", "get_assessment_context", "get_assessment_coverage", "write_todos"
                }:
                    continue
                try:
                    data = json.loads(reply.content)
                except (TypeError, ValueError, RecursionError):
                    data = {}
                if not isinstance(data, dict) or data.get("ok") is False:
                    continue
                if reply.name == "search_legal_source":
                    items = [(hit["documentId"], hit["locator"], hit.get("contentSha256"))
                             for hit in (data.get("matches") or []) if isinstance(hit, dict)
                             and hit.get("documentId") and hit.get("locator")]
                else:
                    items = [data or reply.content] if reply.content else []
                for item in items:
                    digest = hashlib.sha256(json.dumps([reply.name, item], sort_keys=True, default=str).encode()).digest()
                    novel |= digest not in self._observations
                    self._observations.add(digest)
            if novel:
                self._window_tokens = 0
                self._budget_warned = False
            if observed:
                self._idle_tool_turns = 0 if novel else self._idle_tool_turns + 1
        keys = {hashlib.sha256(json.dumps([c["name"], c["args"]], sort_keys=True, default=str).encode()).digest()
                for c in response.tool_calls}
        if keys:
            self._repeated_tool_turns = self._repeated_tool_turns + 1 if keys <= self._attempts else 0
            self._attempts.update(keys)
        # Usage is a per-step observation, never a second billing receipt. Omit
        # free text, file contents, prompts, and the phase token from diagnostics.
        usage = response.usage_metadata or {}
        # Bound repeated context processing between discoveries, never the
        # entire catalogue. Missing usage leaves the turn guards in force.
        self._window_tokens += usage.get("total_tokens") or (
            (usage.get("input_tokens") or 0) + (usage.get("output_tokens") or 0))
        budget = 1_000_000 if risk else 1_500_000
        rule_ids = set()
        for call in response.tool_calls:
            args = call["args"]
            batch = args.get("assessment_rule_ids")
            ids = batch if isinstance(batch, list) else [args.get("assessment_rule_id")]
            rule_ids.update(rid for rid in ids if isinstance(rid, str) and rid in self.run.decision_revisions)
        logger.info("ASSESSMENT_ROOT_STEP", assessment_id=self.run.assessment_id,
                    execution_id=self.run.execution_id, step=self._step, phase="risk" if risk else "audit",
                    rule_ids=sorted(rule_ids), tools=[c["name"] for c in response.tool_calls],
                    window_tokens=self._window_tokens, window_limit=budget,
                    repeated_turns=self._repeated_tool_turns, empty_risk_turns=self._idle_tool_turns if risk else 0,
                    idle_tool_turns=self._idle_tool_turns,
                    input_tokens=usage.get("input_tokens"),
                    cached_input=(usage.get("input_token_details") or {}).get("cache_read"),
                    output_tokens=usage.get("output_tokens"))
        # A genuine corrective submission or HITL must still reach its validator.
        correcting = any(c["name"] in {"open_human_request", "submit_rule_decision"} or
                         (c["name"] == "request_finalization" and c["args"].get("risk_assessment"))
                         for c in response.tool_calls)
        # Allow two additional turns for a corrective write, without letting
        # malformed submissions with changing prose bypass the bound forever.
        # Audit may need broader source exploration than statutory classification.
        idle_limit = 12 if risk else 20
        if (self._repeated_tool_turns >= 8 or self._idle_tool_turns >= idle_limit + (2 if correcting else 0)
                or self._window_tokens >= budget * (1.5 if correcting else 1)):
            raise RuntimeError("REPEATED_NO_PROGRESS_LOOP")
        warn_budget = self._window_tokens >= budget * 0.75 and not self._budget_warned
        if keys and not correcting and (self._repeated_tool_turns >= 6 or self._idle_tool_turns == idle_limit - 4 or warn_budget):
            self._budget_warned |= warn_budget
            hint = ("Submit risk_assessment without token for all expectedFindingRuleIds. Do not poll."
                    if risk else "Change the investigation or submit a supported rule. Ask for missing operator facts.")
            feedback = json.dumps({"ok": False, "code": "REPEATED_NO_PROGRESS_LOOP", "hint": hint})
            return {"messages": [ToolMessage(content=feedback, tool_call_id=c["id"], name=c["name"])
                                 for c in response.tool_calls], "jump_to": "model"}
        # Why: Break get_assessment_context spin loops (observed in TJvY and rUWa) even when
        # interleaved with read-only context/coverage inspection tools, without blocking
        # legitimate reloads after compaction, human messages, or intervening mutations.
        if len(response.tool_calls) == 1 and response.tool_calls[0]["name"] == "get_assessment_context":
            _READ_ONLY_CONTEXT_TOOLS = frozenset({
                "get_assessment_coverage",
                "get_assessment_context_page",
                "get_assessment_context_detail",
                "list_assessment_skills",
            })
            context_unchanged = False
            for msg in reversed(state["messages"][:-1]):
                msg_type = getattr(msg, "type", None)
                if msg_type == "ai":
                    continue
                if msg_type == "tool":
                    tname = getattr(msg, "name", None)
                    if tname == "get_assessment_context":
                        context_unchanged = True
                        break
                    if tname in _READ_ONLY_CONTEXT_TOOLS:
                        continue
                break
            if context_unchanged:
                call = response.tool_calls[0]
                selected_ids = list((self.run.audit_request or {}).get("selectedRuleIds") or ())
                revs = getattr(self.run, "decision_revisions", None) or {}
                pending_ids = [rid for rid in selected_ids if int(revs.get(rid, 0)) <= 0]
                feedback = json.dumps({
                    "ok": False,
                    "code": "CONTEXT_UNCHANGED",
                    "hint": "Context is unchanged since your recent get_assessment_context call. Proceed directly to search, cite, or submit_rule_decision for pending rules.",
                    **({"nextPendingRuleIds": pending_ids[:8]} if pending_ids else {}),
                })
                return {
                    "messages": [ToolMessage(content=feedback, tool_call_id=call["id"], name="get_assessment_context")],
                    "jump_to": "model",
                }
        # Why: Prevent preloading Wave 2/3 rules before submitting at least one verdict for the
        # 4+ Wave 1 rules already loaded (observed in rUWa and d0Dq).
        if self.root_trace_first and response.tool_calls:
            loaded_rules = list((getattr(self.run, "rule_criterion_details", None) or {}).keys())
            has_submitted_decision = any(
                int(rev) > 0 for rev in (getattr(self.run, "decision_revisions", None) or {}).values()
            )
            if len(loaded_rules) >= 4 and not has_submitted_decision:
                rule_calls = [c for c in response.tool_calls if c["name"] == "get_assessment_rule"]
                if rule_calls:
                    feedback = json.dumps({
                        "ok": False,
                        "code": "SUBMIT_LOADED_RULES_FIRST",
                        "loadedRuleIds": loaded_rules[:8],
                        "hint": (
                            "You already loaded 4+ rules with 0 submitted verdicts. "
                            # A refused preload cannot supply anchors for later decisions.
                            "The requested rules were not loaded. Resolve material HITL for loaded rules first. "
                            "Submit only supported decisions, then retry get_assessment_rule for the deferred IDs "
                            "and copy their decisionBinding keys before questions or submissions. Never guess IDs."
                        ),
                    })
                    return {
                        "messages": [
                            ToolMessage(content=feedback, tool_call_id=call["id"], name=call["name"])
                            for call in response.tool_calls
                        ],
                        "jump_to": "model",
                    }
                # Why: Prevent endless post-coverage search drift before any verdict is submitted (uJjl),
                # while still allowing citations, human requests, and repair searches after a rejection.
                _SUBMISSION_OR_CITATION_TOOLS = frozenset({
                    "submit_rule_decision",
                    "cite_repository_source",
                    "cite_repository_document",
                    "record_search_coverage",
                    "open_human_request",
                    "accept_case_fact",
                })
                if not any(c["name"] in _SUBMISSION_OR_CITATION_TOOLS for c in response.tool_calls):
                    # A rejection or partial receipt must not hide earlier completed coverage.
                    extra_turns = 0
                    counting_turns = True
                    # RootRun has no accepted_evidence map. Use the current API snapshot.
                    complete_covs = self._complete_coverages
                    found_complete_cov = bool(complete_covs)
                    for msg in reversed(state["messages"][:-1]):
                        msg_type = getattr(msg, "type", None)
                        if msg_type == "tool":
                            # Only a middleware marker can end this reminder cycle. Search output is untrusted.
                            if isinstance(msg.artifact, dict) and msg.artifact.get("lcsp_submission_reminder"):
                                break
                            tname = getattr(msg, "name", None)
                            if tname == "submit_rule_decision":
                                counting_turns = False
                                if found_complete_cov:
                                    break
                            elif tname == "record_search_coverage":
                                try:
                                    cov_payload = json.loads(str(getattr(msg, "content", "") or ""))
                                except Exception:
                                    cov_payload = {}
                                if isinstance(cov_payload, dict) and cov_payload.get("coverageComplete") is True:
                                    found_complete_cov = True
                                    counting_turns = False
                                    break
                        elif counting_turns and msg_type == "ai" and getattr(msg, "tool_calls", None):
                            if not any(
                                tc.get("name") in _SUBMISSION_OR_CITATION_TOOLS
                                for tc in msg.tool_calls
                            ):
                                extra_turns += 1
                    if found_complete_cov and extra_turns >= 2:
                        feedback = json.dumps({
                            "ok": False,
                            "code": "SUBMIT_READY_VERDICT_NOW",
                            "loadedRuleIds": loaded_rules[:8],
                            **({"availableCompleteCoverages": complete_covs} if complete_covs else {}),
                            "hint": (
                                "You already have a complete SEARCH_COVERAGE receipt and 0 submitted verdicts after "
                                "multiple follow-up turns. Call submit_rule_decision now for your ready loaded rules "
                                "before running more searches. If no rule is ready, check only the missing branch."
                            ),
                        })
                        return {
                            "messages": [
                                ToolMessage(content=feedback, tool_call_id=call["id"], name=call["name"],
                                            status="error", artifact={"lcsp_submission_reminder": True})
                                for call in response.tool_calls
                            ],
                            "jump_to": "model",
                        }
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
        if self.root_trace_first and task_calls:
            scope = (self.run.audit_request or {}).get("requestId") or self.run.execution_id
            selected = (self.run.audit_request or {}).get("selectedRuleIds") or ()
            traced, completed = root_research_checkpoint(state["messages"][:-1], scope)
            briefs = [" ".join(str(call["args"].get("description", "")).split()) for call in task_calls]
            gap_ids = [research_gap_digest(brief, pinned_criteria=self.run.rule_criterion_details) for brief in briefs]
            # Why: adopt_context pre-populates decision_revisions with 0 for every undecided rule,
            # so truthiness on the dict alone would always skip SUBMIT_FAST_VERDICT_FIRST.
            has_submitted_decision = any(
                int(rev) > 0 for rev in (getattr(self.run, "decision_revisions", None) or {}).values()
            )
            if len(selected) >= 4 and not has_submitted_decision:
                code = "SUBMIT_FAST_VERDICT_FIRST"
                hint = (
                    "Multi-rule audit: investigate and submit at least one fast rule directly "
                    "(e.g. check-biometric-access, check-no-credit-scoring-without-consent, check-ip-compliance) "
                    "using batched search_code_text + cite_repository_source + record_search_coverage(known_gaps=[]) "
                    "+ submit_rule_decision BEFORE delegating via task()."
                )
            elif not traced and not completed:
                code = "ROOT_TRACE_REQUIRED"
                hint = "Run one bounded source batch to identify the implementation shared by the selected rules."
            elif not all(gap_ids) or not all(research_brief_rules(brief, selected, "Follow up ") for brief in briefs):
                code = "MATERIAL_RESEARCH_GAP_REQUIRED"
                hint = (
                    "Use ONE <selectedRuleId> per task() call (never group multiple rules with different criterionIds): "
                    "'Follow up <selectedRuleId>: criterion=<exact pinned criterionId>; branch=<specific source location>; "
                    "impact=<possible MET/NOT_MET/APPLICABLE outcome and the observation that would change it>'."
                )
            elif len(set(gap_ids)) != len(briefs) or any(
                gap_id in completed or hashlib.sha256(brief.casefold().encode()).hexdigest() in completed
                for gap_id, brief in zip(gap_ids, briefs, strict=True)
            ):
                code = "DUPLICATE_RESEARCH_BRIEF"
                hint = "Reuse the same-audit researcher report. Delegate only a newly identified source gap."
            else:
                code = None
            if code:
                # Reject the batch atomically so a sibling cannot duplicate a completed investigation.
                feedback = json.dumps({"ok": False, "code": code, "hint": hint})
                return {
                    "messages": [ToolMessage(content=feedback, tool_call_id=call["id"], name="task", status="error")
                                 for call in task_calls],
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
            # One sibling question is deferred in both tool wrappers. Other mixed writes remain invalid.
            questions = [call for call in response.tool_calls if call["name"] == "open_human_request"]
            if (len(decisions) + len(questions) != len(response.tool_calls)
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
        # Tool turns have already passed the common progress guard above.
        if response.tool_calls:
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
        # Use the same server revisions as RootRun.adopt_context. Investigating a
        # pending rule is not a submission, and a saved decision resets stagnation.
        decided_rules = sum(
            1 for c in (context.get("coverage") or [])
            if isinstance(c, dict) and int(c.get("decisionRevision") or 0) > 0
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
        # An accepted partial search is progress but cannot support this reminder.
        if decided_rules == 0 and self._complete_coverages:
            loaded_ids = list((getattr(self.run, "rule_criterion_details", None) or {}).keys())[:6]
            base_msg += (
                "\n\nYou already have accepted evidence/coverage recorded with 0 submitted verdicts. "
                "Do NOT call get_assessment_coverage, get_assessment_context, or get_assessment_rule — "
                f"call submit_rule_decision now for your already-loaded ready rules ({loaded_ids})."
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
            "REPOSITORY_OBSERVABLE_FACT_REQUIRES_INVESTIGATION" in recent_tool_text
            or self._stagnant_turns >= 2
        ):
            # Recovery starts from the same pinned obligation as the first decision.
            base_msg += (
                "\n\n[DECISION_RECOVERY_GUIDANCE] Re-evaluate the pinned obligation and criteria: "
                "COMPLIANT (if source/facts establish every applicable criterion), "
                "NON_COMPLIANT (only if source/facts prove a violation), NOT_APPLICABLE (if applicability is refuted), or "
                "INSUFFICIENT_EVIDENCE (if bounded investigation cannot settle a criterion). "
                "If material evidence remains insufficient, recover via accepted fact reuse, bounded investigation, "
                "or open_human_request for a decisive missing business fact. Never fabricate a verdict and "
                "do not fall back to HITL for repo-observable code or for any judgment you can make yourself. "
                "When the investigation is exhausted and no plain customer fact would settle it, mark that criterion "
                "NOT_DETERMINED with its gap and cite the complete search coverage rather than looping or forcing a verdict."
            )
        # A blocked risk submission needs its exact targets, not generic advice
        # to restart verdict collection. Never echo the token into a reminder.
        if risk:
            targets = risk["riskPhase"]["expectedFindingRuleIds"]
            base_msg = runtime_instruction("assessment-tool.request_finalization.guidance") + "\n" + json.dumps(
                {"state": "STARTED", "expectedFindingRuleIds": targets})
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
    root_trace_first: bool | None = None,
    require_authoritative_context: bool = False,
):
    """Business purpose: Build the native investigator for one execution on the Assessment's server-owned thread.

    Business rules:
    - Only the Root has governed fact, decision and human-resolution tools; its researcher returns read-only candidate findings.
    - The benchmark-only opt-out removes the native delegate without adding replacement tools or changing Root authority.
    - Native planning state is checkpointed with the same graph; Root and delegated calls share governance, and each compaction call uses the registered context-extraction authority contract.
    - Metered runs require authoritative evidence and pins. Unmetered evaluations can enforce the same requirement.
    - Concise model-facing descriptions preserve native tool execution contracts and pass through the same downstream governance.
    - The backend exposes the pinned repository read-only with a separate writable scratch area; invoke using run.thread_id.
    - Isolated read-only delegates can split independent source checks; metered researcher model calls share the same concurrency limit across the tree.
    - Root can triage pinned source in batches and delegates unresolved material branches; researcher results remain candidate evidence.
    - The Root serializes its governed tools and reconciles all leads before making decisions.

    Execution flow:
    1. Resolve separate Root and researcher routes unless the caller supplies a shared model.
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
    # Explicit replay models must cover the whole graph without contacting a provider.
    researcher_model = model
    if model is None:
        from model_policy import resolve_agent_model

        model = resolve_agent_model(ASSESSMENT_ROOT_ROLE)
        researcher_model = resolve_agent_model(RESEARCHER_NAME) if delegation_enabled else model
    # Offline harnesses inject governance and retain their explicit comparison arms.
    if root_trace_first is None:
        root_trace_first = governance is None and delegation_enabled
    require_delegated_research = governance is None and delegation_enabled and not root_trace_first
    if governance is None:
        from middleware.model_governance import MODEL_GOVERNANCE_MIDDLEWARE
        from middleware.usage_metering import AgentRoleMiddleware

        governance = [AgentRoleMiddleware(ASSESSMENT_ROOT_ROLE), *MODEL_GOVERNANCE_MIDDLEWARE]
    from middleware.model_governance import governed_summarization_middleware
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
    # Validate pinned evidence at submission without an additional provider dependency.
    metered_run = any(isinstance(item, UsageMeteringMiddleware) for item in governance)
    root_tools = build_root_tools(
        run, require_authoritative_context=metered_run or require_authoritative_context,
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

    # The delegate's compaction must retain its own inference options and usage role.
    researcher_middleware = [*governance, governed_summarization_middleware(
        researcher_model, backend=agent_backend, role=RESEARCHER_NAME, governance=governance,
        system_prompt=assessment_summary_system if assessment_summary_system is not None else researcher_prompt,
        receipt_context=lambda: {"run_id": run.execution_id, "component": RESEARCHER_NAME, "locale": run.response_language, "pins": run.pins or {"assessmentId": run.assessment_id}},
        receipt_sink=lambda manifest: run.internal_model_manifests.update({manifest["manifestSha256"]: manifest}),
        required_pins_provider=_summary_required_pins,
    )]
    # The innermost model view uses the same current, pinned receipts as the submission gate.
    completion = AssessmentCompletionMiddleware(
        run, require_delegated_research=require_delegated_research,
        root_trace_first=root_trace_first and delegation_enabled,
        initial_rule_reader=next(tool for tool in root_tools if tool.name == "get_assessment_rule")
        if metered_run else None,
    )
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
            # Isolate the graph list from the manifest while preserving authorized order and scope.
            tools=[*registered_root_tools],
            # Native subagents otherwise inherit Root's effort even on a different route.
            subagents=[dict(researcher_subagent(researcher_tools, middleware=researcher_middleware,
                                                locale=runtime_locale, name=name), model=researcher_model)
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
                        completion,
                        *middleware,
                        ApprovedInstructionMiddleware(["assessment-root.system", "runtime.response-language", "runtime.context-identifiers"],
                            root_phase_provider=lambda: run.instruction_phase,
                            receipt_context=lambda: {"run_id": run.execution_id, "component": ASSESSMENT_ROOT_ROLE, "locale": run.response_language,
                                "pins": run.pins or {"assessmentId": run.assessment_id}, "skill_names": ASSESSMENT_SKILLS, "selected_skills": run.used_skill_hashes},
                            receipt_sink=lambda manifest: setattr(run, "prompt_manifest", manifest),
                            presentation_context=lambda: {"response_language": run.response_language, "assessment_id": run.assessment_id}),
                        # Innermost: only the model sees the short IDs.
                        ShortIdMiddleware(receipt_ids=lambda: [
                            *completion._source_receipts,
                            *(row["evidenceId"] for row in completion._complete_coverages),
                        ])],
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
