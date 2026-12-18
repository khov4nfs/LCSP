"""Bounded, metadata-only observation of actual native graph invocations.

This projection is not checkpoint, billing, admission or outcome authority.
It records only trusted agent roles, callback identities, timings and lifecycle.
"""
from __future__ import annotations

from asyncio import CancelledError
from collections import OrderedDict, deque
from contextvars import ContextVar
from contextlib import contextmanager
from datetime import UTC, datetime
from threading import RLock
from time import monotonic
from typing import Any
from uuid import uuid4

from langchain_core.callbacks import BaseCallbackHandler
from langgraph.errors import GraphBubbleUp, GraphRecursionError

MAX_NODES = 512
MAX_CALLBACKS = 8192
MAX_EVENTS = 8
TIMELINE_LIMIT = 512
AGENT_NAMES = {
    "lcsp-assessment-root": "ASSESSMENT_AGENT",
    "lcsp-rule-set-preparation": "RULE_PREPARATION_AGENT",
    "repository-researcher": "RESEARCH_AGENT",
    "tree-researcher": "RESEARCH_AGENT",
    "claim-author": "CLAIM_AUTHOR",
    "general-purpose": "GENERAL_PURPOSE_AGENT",
}
BOUNDARY_NAMES = {
    "assessment_root_requested": "ASSESSMENT_RUN",
}

# Latency is grouped by what the tool does; names are compared, never retained.
TIMED_TOOLS = {
    "search_code_graph": "graphMs", "search_code_text": "graphMs",
    "get_repository_architecture": "graphMs", "trace_call_path": "graphMs",
    "cite_repository_source": "evidenceMs",
}
# Set by delegation around each researcher call: its quota, then its node. Never task content.
delegation_observation: ContextVar[dict[str, Any] | None] = ContextVar("lcsp_research_observation", default=None)


def record_queue_wait(seconds: float) -> None:
    """Business purpose: Show how long a researcher waited for a model slot.

    Business rules:
    - Counts only waiting before dispatch, against the researcher that is running now.
    Execution flow:
    1. Find the current researcher observation and add the wait to its node.
    Failure cases:
    - Without an observed researcher nothing is recorded.
    Side effects:
    - Updates process-local telemetry only.
    """
    observation = delegation_observation.get()
    if observation and "node" in observation:
        observation["registry"].measure(observation["node"], "queueMs", seconds)


def _failure_reason(error: BaseException) -> str:
    """Business purpose: Name why an observed agent failed without keeping error text.

    Business rules:
    - Only a closed set of codes derived from the error type leaves the process.
    Execution flow:
    1. Match the step limit, timeout and cancellation types, otherwise report unexpected.
    Failure cases:
    - Any other error type is reported as unexpected, with no further detail retained.
    Side effects:
    - Pure classification; reads no message or arguments.
    """
    if isinstance(error, GraphRecursionError):
        return "STEP_LIMIT"
    if isinstance(error, TimeoutError):
        return "CALL_TIMEOUT"
    if isinstance(error, CancelledError):
        return "TASK_CANCELLED"
    return "UNEXPECTED_ERROR"


def _now() -> str:
    """Business purpose: Timestamp observed execution events consistently.

    Business rules:
    - Use UTC with the wire-format Z suffix.

    Execution flow:
    1. Read the current UTC clock and serialize it as ISO text.

    Failure cases:
    - Clock or serialization errors propagate to the observation caller.

    Side effects:
    - Reads the clock only.
    """
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


class WorkflowMonitor:
    """Retain a small, thread-safe process-local tree and recent lifecycle events."""

    def __init__(self, limit: int = MAX_NODES) -> None:
        self.limit = limit
        self.lock = RLock()
        self.nodes: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self.active_roots: set[str] = set()
        self.truncated = False
        self.instance_id = str(uuid4())
        # The cursor survives node eviction so subscribers can detect missing events.
        self.timeline: deque[dict[str, Any]] = deque(maxlen=TIMELINE_LIMIT)
        self.sequence = 0

    def _record(self, node, kind, at, invocation_id=None):
        """Business purpose: Correlate observed boundary transitions without retaining content.
        Business rules:
        - The registry lock serializes every cursor update.
        Execution flow:
        1. Classify the event, advance the sequence and retain its metadata.
        Failure cases:
        - Retention gaps remain visible through the sequence.
        Side effects:
        - Writes only the bounded process-local timeline.
        """
        prefix = kind.partition("_")[0]
        channel = prefix if prefix in {"MODEL", "TOOL"} else "AGENT"
        phase = {"STARTED": "REQUEST", "COMPLETED": "RESPONSE", "FAILED": "ERROR"}.get(
            kind.removeprefix(channel + "_"), kind
        )
        self.sequence += 1
        self.timeline.append({
            "id": str(uuid4()), "sequence": self.sequence, "at": at,
            "channel": channel, "phase": phase, "nodeId": node["id"],
            "parentId": node["parentId"], "invocationId": invocation_id or node["id"],
        })

    def _make_room(self) -> bool:
        """Business purpose: Keep the process-local observation registry bounded.

        Business rules:
        - Evict only complete inactive trees; preserve the ancestry of live roots.

        Execution flow:
        1. Check remaining capacity and remove one inactive tree when needed.

        Failure cases:
        - When all retained trees are active, flag truncation and decline admission.

        Side effects:
        - May evict an inactive observation tree or set the truncation flag.
        """
        if len(self.nodes) < self.limit:
            return True
        # Evict a whole completed tree, never orphan children or evict live roots.
        for node in list(self.nodes.values()):
            root = node["rootId"]
            if root not in self.active_roots:
                for key in [key for key, value in self.nodes.items() if value["rootId"] == root]:
                    del self.nodes[key]
                return True
        self.truncated = True
        return False

    def start(self, role: str, parent: str | None = None, *, node_id: str | None = None) -> str | None:
        """Business purpose: Observe one actual invocation without creating work.

        Business rules:
        - Retain unique instances, bounded memory and valid active ancestry.
        - A researcher records the quota its delegation reserved; other roles record none.

        Execution flow:
        1. Lock the registry, reserve space, resolve the root and append the start event.

        Failure cases:
        - At capacity or missing ancestry, record truncation instead of inventing lineage.

        Side effects:
        - Updates process-local telemetry only.
        """
        with self.lock:
            if parent is not None and (parent not in self.nodes or self.nodes[parent]["rootId"] not in self.active_roots):
                self.truncated = True
                return None
            if not self._make_room():
                return None
            node_id = node_id or str(uuid4())
            if node_id in self.nodes:
                return node_id
            root = self.nodes[parent]["rootId"] if parent else node_id
            now = _now()
            self.nodes[node_id] = {
                "id": node_id, "rootId": root, "parentId": parent, "role": role,
                "status": "RUNNING", "startedAt": now, "endedAt": None,
                "toolCalls": 0, "modelCalls": 0, "inputTokens": 0, "outputTokens": 0,
                "queueMs": 0, "graphMs": 0, "evidenceMs": 0,
                "events": [{"kind": "STARTED", "at": now}],
            }
            observation = delegation_observation.get()
            if role == AGENT_NAMES["repository-researcher"] and observation and "quota" in observation:
                self.nodes[node_id]["quota"] = observation["quota"]
                observation.update(registry=self, node=node_id)
            if parent is None:
                self.active_roots.add(root)
            self._record(self.nodes[node_id], "STARTED", now)
            return node_id

    def event(self, node_id: str | None, kind: str, invocation_id: str | None = None) -> None:
        """Business purpose: Append a lifecycle event to an observed invocation.

        Business rules:
        - Only running retained nodes accept events; tool and model starts increment their counters.

        Execution flow:
        1. Lock the registry, locate the node and append the bounded event history.

        Failure cases:
        - Missing or already-terminal nodes are ignored.

        Side effects:
        - Updates the observed tool and model counts and recent events.
        """
        with self.lock:
            node = self.nodes.get(node_id)
            if node is None or node["status"] != "RUNNING":
                return
            if kind == "TOOL_STARTED":
                node["toolCalls"] += 1
            elif kind == "MODEL_STARTED":
                node["modelCalls"] += 1
            now = _now()
            node["events"] = [*node["events"], {"kind": kind, "at": now}][-MAX_EVENTS:]
            self._record(node, kind, now, invocation_id)

    def usage(self, node_id: str | None, input_tokens: int, output_tokens: int) -> None:
        """Business purpose: Show how many tokens each observed agent used.

        Business rules:
        - Counts are provider-reported display values, never billing authority.

        Execution flow:
        1. Under the lock, add the counts to the running node.

        Failure cases:
        - Missing or already-terminal nodes are ignored.

        Side effects:
        - Updates process-local telemetry only.
        """
        with self.lock:
            node = self.nodes.get(node_id)
            if node is not None and node["status"] == "RUNNING":
                node["inputTokens"] += input_tokens
                node["outputTokens"] += output_tokens

    def measure(self, node_id: str | None, field: str, seconds: float) -> None:
        """Business purpose: Accumulate where an observed agent spent its time.

        Business rules:
        - Only running retained nodes accept time; values are whole milliseconds.

        Execution flow:
        1. Under the lock, add the duration to the named total.

        Failure cases:
        - Missing or already-terminal nodes are ignored.

        Side effects:
        - Updates process-local telemetry only.
        """
        with self.lock:
            node = self.nodes.get(node_id)
            if node is not None and node["status"] == "RUNNING":
                node[field] += round(seconds * 1000)

    def finish(self, node_id: str | None, status: str, reason: str | None = None) -> None:
        """Business purpose: Close observed work when its native callback terminates.

        Business rules:
        - Terminal states never regress; unobserved child outcomes remain unknown.

        Execution flow:
        1. Set the end timestamp and event under lock, then close unfinished descendants when a root exits.

        Failure cases:
        - Missing or repeated callbacks do not fabricate completion.

        Side effects:
        - Updates only the bounded live view, never native execution state.
        """
        with self.lock:
            node = self.nodes.get(node_id)
            if node is None or node["status"] != "RUNNING":
                return
            now = _now()
            node["status"] = status
            node["endedAt"] = now
            if reason:
                node["failureReason"] = reason
            node["events"] = [*node["events"], {"kind": status, "at": now}][-MAX_EVENTS:]
            self._record(node, status, now)
            if node["parentId"] is None:
                self.active_roots.discard(node_id)
                for child in self.nodes.values():
                    if child["rootId"] == node_id and child["status"] == "RUNNING":
                        child["status"] = "UNKNOWN"
                        child["endedAt"] = now
                        child["events"] = [*child["events"], {"kind": "UNKNOWN", "at": now}][-MAX_EVENTS:]

    def snapshot(self) -> dict[str, Any]:
        """Business purpose: Expose a coherent metadata-only observation snapshot.

        Business rules:
        - Copy retained nodes under the registry lock without revealing inputs or outputs.

        Execution flow:
        1. Capture the instance identity, sample timestamp, truncation marker and copied node events.

        Failure cases:
        - An unavailable snapshot is handled by the monitoring transport.

        Side effects:
        - Reads process-local telemetry without modifying retained nodes.
        """
        with self.lock:
            # Events are replaced, never mutated, so copying rows is sufficient.
            return {"instanceId": self.instance_id, "sampledAt": _now(),
                    "truncated": self.truncated,
                    "timeline": {"sequence": self.sequence, "events": list(self.timeline)},
                    "nodes": [dict(node, events=list(node["events"])) for node in self.nodes.values()]}


monitor = WorkflowMonitor()
active_workflow_callback: ContextVar[WorkflowCallbacks | None] = ContextVar("lcsp_workflow_callback", default=None)


class WorkflowCallbacks(BaseCallbackHandler):
    """Project the actual chain callback tree, not configured agents or proposed task calls.

    Intermediate framework chain and tool callback IDs carry ancestry but never
    become fake agent nodes. An explicit graph role must be allowlisted.
    """
    run_inline = True

    def __init__(self, registry: WorkflowMonitor, root: str | None) -> None:
        self.registry = registry
        self.root = root
        self.parents: dict[str, str | None] = {}
        self.agent_nodes: dict[str, str] = {}
        self.operations: dict[str, str] = {}
        self.timers: dict[str, tuple[str, float]] = {}
        self.finished_operations: OrderedDict[str, None] = OrderedDict()
        self.lock = RLock()

    def _remember(self, run_id: Any, parent_run_id: Any, role: str | None = None) -> str | None:
        """Business purpose: Associate a native callback with its observed agent ancestry.

        Business rules:
        - Only allowlisted agent roles create nodes; intermediate callback IDs carry ancestry only.

        Execution flow:
        1. Resolve the parent, enforce the callback limit and register the invocation if eligible.

        Failure cases:
        - At capacity or missing ancestry, retain no fabricated agent identity.

        Side effects:
        - Updates callback lineage and may append an agent observation.
        """
        with self.lock:
            key = str(run_id)
            if key in self.parents:
                return self.parents[key]
            if len(self.parents) >= MAX_CALLBACKS:
                with self.registry.lock:
                    self.registry.truncated = True
                return None
            # A native delegation owns researcher identity even when callback
            # ancestry is detached by framework streaming or a thread handoff.
            observation = delegation_observation.get() or {}
            observed_node = observation.get("node")
            if observed_node and observation.get("registry") is self.registry:
                self.parents[key] = observed_node
                return observed_node
            if parent_run_id is not None and str(parent_run_id) not in self.parents:
                return None
            parent = self.root if parent_run_id is None else self.parents[str(parent_run_id)]
            if role and parent is not None:
                child = self.registry.start(role, parent)
                if child:
                    self.agent_nodes[key] = child
                    parent = child
            self.parents[key] = parent
            return parent

    def on_chain_start(self, serialized, inputs, *, run_id, parent_run_id=None, **kwargs):
        """Business purpose: Observe the start of a native graph callback.

        Business rules:
        - Recognize only trusted compiled agent names; never record chain inputs.

        Execution flow:
        1. Resolve the graph name and associate its callback with the parent observation.

        Failure cases:
        - Unrecognized callback names are ignored as agent identities; retain only intermediate ancestry without reporting a fabricated agent.

        Side effects:
        - Updates process-local callback lineage.
        """
        # Names are supplied by compiled agent configuration; never expose arbitrary inputs or metadata.
        name = kwargs.get("name") or (serialized or {}).get("name")
        self._remember(run_id, parent_run_id, AGENT_NAMES.get(name) if isinstance(name, str) else None)

    def on_chain_end(self, outputs, *, run_id, **kwargs):
        """Business purpose: Record the terminal outcome of an observed graph callback.

        Business rules:
        - Native interrupt output marks waiting; other successful returns mark completion.

        Execution flow:
        1. Remove the callback mapping and finish its observed agent node if present.

        Failure cases:
        - Unobserved callbacks create no synthetic completion.

        Side effects:
        - Updates the observed status and removes callback lineage.
        """
        with self.lock:
            node = self.agent_nodes.pop(str(run_id), None)
            if node:
                self.registry.finish(node, "WAITING" if isinstance(outputs, dict) and outputs.get("__interrupt__") else "COMPLETED")
            self.parents.pop(str(run_id), None)

    def on_chain_error(self, error, *, run_id, **kwargs):
        """Business purpose: Record a native graph callback failure without exposing error contents.

        Business rules:
        - Only previously observed agent invocations can be marked failed.
        - A native interrupt is a pause, not a failure; a failure keeps only a closed reason code.

        Execution flow:
        1. Remove the callback mapping and finish its associated node as failed.

        Failure cases:
        - Missing observations are ignored and exception contents are not retained.

        Side effects:
        - Updates failure telemetry and removes callback lineage.
        """
        # No exception text, prompts, repository paths or tool outputs leave this monitor.
        with self.lock:
            node = self.agent_nodes.pop(str(run_id), None)
            if node:
                if isinstance(error, GraphBubbleUp):
                    self.registry.finish(node, "WAITING")
                else:
                    self.registry.finish(node, "FAILED", _failure_reason(error))
            self.parents.pop(str(run_id), None)

    def on_tool_start(self, serialized, input_str, *, run_id, parent_run_id=None, **kwargs):
        """Business purpose: Count a real native tool invocation for its observed agent.

        Business rules:
        - Retain the lifecycle marker only, never tool inputs or serialized payloads.

        Execution flow:
        1. Associate the tool callback with its parent and record its start event.

        Failure cases:
        - Missing or terminal observations receive no event.

        Side effects:
        - Updates callback lineage and increments the observed tool count.
        """
        self._operation_started(run_id, parent_run_id, "TOOL")
        field = TIMED_TOOLS.get((serialized or {}).get("name") or kwargs.get("name"))
        with self.lock:
            if field and str(run_id) in self.operations:
                self.timers[str(run_id)] = (field, monotonic())

    def _operation_started(self, run_id, parent_run_id, channel):
        """Business purpose: Correlate model and tool traffic independently of agent nodes.
        Business rules:
        - One active callback ID can own only one request marker.
        Execution flow:
        1. Resolve ancestry and retain the operation metadata.
        Failure cases:
        - Missing observations or duplicate requests generate no packet.
        Side effects:
        - Updates bounded callback and timeline metadata.
        """
        with self.lock:
            key = str(run_id)
            if key in self.operations or key in self.finished_operations:
                return
            parent = self._remember(run_id, parent_run_id)
            if parent is not None:
                self.operations[key] = channel
                self.registry.event(parent, channel + "_STARTED", key)

    def on_chat_model_start(self, serialized, messages, *, run_id, parent_run_id=None, **kwargs):
        """Business purpose: Observe a provider model request.
        Business rules:
        - Callback correlation may be retained; prompts and messages never are.
        Execution flow:
        1. Associate the provider callback with its observed caller.
        Failure cases:
        - Unobserved callers leave no invented model invocation.
        Side effects:
        - Emits metadata only, without starting model work.
        """
        self._operation_started(run_id, parent_run_id, "MODEL")

    # LangChain supplies serialized data and prompt/messages positionally in both hooks.
    on_llm_start = on_chat_model_start

    def on_llm_end(self, response, *, run_id, **kwargs):
        """Business purpose: Observe a provider response without retaining its content.
        Business rules:
        - Only an observed model request can be closed; only its token counts are read.
        Execution flow:
        1. Add reported token counts to the caller, then match the callback ID and emit completion.
        Failure cases:
        - A repeated or missing response is ignored; a response without usage adds nothing.
        Side effects:
        - Closes the observation, with no model or billing mutation.
        """
        with self.lock:
            if self.operations.get(str(run_id)) == "MODEL":
                message = next((getattr(item, "message", None) for batch in getattr(response, "generations", [])
                                for item in batch), None)
                counts = getattr(message, "usage_metadata", None) or {}
                self.registry.usage(self.parents.get(str(run_id)),
                                    counts.get("input_tokens", 0), counts.get("output_tokens", 0))
        self._operation_finished(run_id, "MODEL", "COMPLETED")

    def on_llm_error(self, error, *, run_id, **kwargs):
        """Business purpose: Observe a provider failure without retaining error details.
        Business rules:
        - Only an observed model request can be closed.
        Execution flow:
        1. Match the callback ID and emit failure.
        Failure cases:
        - A repeated or missing failure is ignored.
        Side effects:
        - Closes only the observation.
        """
        self._operation_finished(run_id, "MODEL", "FAILED")

    def _operation_finished(self, run_id, channel, result):
        """Business purpose: Match the terminal marker to the original invocation.
        Business rules:
        - Consuming a correlation prevents duplicate responses.
        Execution flow:
        1. Check channel, remove the active correlation and append its terminal marker.
        Failure cases:
        - An unknown callback or a channel mismatch leaves all active observations unchanged.
        Side effects:
        - Releases callback metadata and writes the observation.
        """
        with self.lock:
            key = str(run_id)
            if self.operations.get(key) == channel:
                self.operations.pop(key)
                self.finished_operations[key] = None
                if len(self.finished_operations) > MAX_CALLBACKS:
                    self.finished_operations.popitem(last=False)
                node = self.parents.pop(key, None)
                timer = self.timers.pop(key, None)
                if timer:
                    self.registry.measure(node, timer[0], monotonic() - timer[1])
                self.registry.event(node, channel + "_" + result, key)

    def _tool_finished(self, run_id, kind):
        """Business purpose: Close the lineage of a completed native tool callback.

        Business rules:
        - Only retained running observations can receive tool lifecycle markers.

        Execution flow:
        1. Remove the callback mapping and append the supplied terminal tool event.

        Failure cases:
        - Unrecognized or already-released callback identifiers produce no tool event; the registry does not synthesize missing activity.

        Side effects:
        - Removes callback lineage and may append a bounded event.
        """
        self._operation_finished(run_id, "TOOL", kind.removeprefix("TOOL_"))

    def on_tool_end(self, output, *, run_id, **kwargs):
        """Business purpose: Observe a successful native tool return.

        Business rules:
        - Never retain the tool output itself.

        Execution flow:
        1. Delegate the callback ID and completion marker to the tool finalizer.

        Failure cases:
        - An unobserved tool callback is ignored.

        Side effects:
        - Closes the tool callback and records its completion marker.
        """
        self._tool_finished(run_id, "TOOL_COMPLETED")

    def on_tool_error(self, error, *, run_id, **kwargs):
        """Business purpose: Observe a failed native tool invocation.

        Business rules:
        - Never retain exception details or tool inputs.

        Execution flow:
        1. Delegate the callback ID and failure marker to the tool finalizer.

        Failure cases:
        - An unobserved tool callback is ignored.

        Side effects:
        - Closes the tool callback and records its failure marker.
        """
        self._tool_finished(run_id, "TOOL_FAILED")


@contextmanager
def observe_native_delegation(kind: str):
    """Business purpose: Observe the real delegation tree independently of intermediate framework callbacks.

    Business rules:
    - Only the current dispatch observer and an existing parent can create a child.
    - Save only the trusted delegate kind and lifecycle, never the task description.
    Execution flow:
    1. Attach the child under the current delegate or the observed Assessment Agent.
    2. Record its terminal state and restore the parent observation.
    Failure cases:
    - Missing monitoring context leaves execution alone; native errors propagate unchanged.
    Side effects:
    - Updates only process-local monitoring data.
    """
    callback = active_workflow_callback.get()
    if callback is None or kind not in {"repository-researcher", "tree-researcher"}:
        yield
        return
    registry = callback.registry
    previous = delegation_observation.get()
    with registry.lock:
        # A dropped coordinator leaves its subtree unobserved, never reparented to Root.
        parent = previous.get("node") if previous is not None else next(
            (node["id"] for node in registry.nodes.values()
             if node["rootId"] == callback.root and node["role"] == "ASSESSMENT_AGENT"),
            callback.root,
        )
        node = registry.start("RESEARCH_AGENT", parent) if parent else None
        if node:
            registry.nodes[node]["delegateKind"] = kind
    observation = {"registry": registry, "node": node} if node else {}
    token = delegation_observation.set(observation)
    try:
        yield
    except (GraphBubbleUp, CancelledError):
        if node:
            registry.finish(node, "WAITING")
        raise
    except Exception as error:
        if node:
            registry.finish(node, "FAILED", _failure_reason(error))
        raise
    else:
        if node:
            registry.finish(node, "COMPLETED")
    finally:
        delegation_observation.reset(token)


def workflow_callbacks() -> list[BaseCallbackHandler]:
    """Business purpose: Supply the current native run's observer to invocation configuration.

    Business rules:
    - Do not attach a run-specific observer permanently to a cached graph.

    Execution flow:
    1. Read the context-local callback and return it as a list when present.

    Failure cases:
    - Outside an observed run, return an empty list.

    Side effects:
    - Reads the invocation context without changing execution state.
    """
    callback = active_workflow_callback.get()
    return [callback] if callback is not None else []
