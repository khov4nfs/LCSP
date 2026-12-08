"""Bounded, metadata-only observation of actual native graph invocations.

This projection is not checkpoint, billing, admission or outcome authority.
It records only trusted agent roles, callback identities, timings and lifecycle.
"""
from __future__ import annotations

from collections import OrderedDict, deque
from contextvars import ContextVar
from datetime import UTC, datetime
from threading import RLock
from typing import Any
from uuid import uuid4

from langchain_core.callbacks import BaseCallbackHandler

MAX_NODES = 512
MAX_CALLBACKS = 8192
MAX_EVENTS = 8
TIMELINE_LIMIT = 512
AGENT_NAMES = {
    "lcsp-assessment-root": "ASSESSMENT_AGENT",
    "lcsp-rule-set-preparation": "RULE_PREPARATION_AGENT",
    "repository-researcher": "RESEARCH_AGENT",
    "claim-author": "CLAIM_AUTHOR",
    "general-purpose": "GENERAL_PURPOSE_AGENT",
}
BOUNDARY_NAMES = {
    "assessment_root_requested": "ASSESSMENT_RUN",
    "assessment_discovery_requested": "DISCOVERY_RUN",
}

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
                "toolCalls": 0, "events": [{"kind": "STARTED", "at": now}],
            }
            if parent is None:
                self.active_roots.add(root)
            self._record(self.nodes[node_id], "STARTED", now)
            return node_id

    def event(self, node_id: str | None, kind: str, invocation_id: str | None = None) -> None:
        """Business purpose: Append a lifecycle event to an observed invocation.

        Business rules:
        - Only running retained nodes accept events; tool starts increment the counter.

        Execution flow:
        1. Lock the registry, locate the node and append the bounded event history.

        Failure cases:
        - Missing or already-terminal nodes are ignored.

        Side effects:
        - Updates the observed tool count and recent events.
        """
        with self.lock:
            node = self.nodes.get(node_id)
            if node is None or node["status"] != "RUNNING":
                return
            if kind == "TOOL_STARTED":
                node["toolCalls"] += 1
            now = _now()
            node["events"] = [*node["events"], {"kind": kind, "at": now}][-MAX_EVENTS:]
            self._record(node, kind, now, invocation_id)

    def finish(self, node_id: str | None, status: str) -> None:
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
            if parent_run_id is not None and str(parent_run_id) not in self.parents:
                # A missing callback parent is a telemetry limit; never invent a direct edge.
                with self.registry.lock:
                    self.registry.truncated = True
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
                self.registry.finish(node, "FAILED")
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
        - Only an observed model request can be closed.
        Execution flow:
        1. Match the callback ID and emit completion.
        Failure cases:
        - A repeated or missing response is ignored.
        Side effects:
        - Closes the observation, with no model or billing mutation.
        """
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
                self.registry.event(self.parents.pop(key, None), channel + "_" + result, key)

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
