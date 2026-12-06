"""Bounded, metadata-only observation of actual native graph invocations.

This projection is not checkpoint, billing, admission or outcome authority.
It records only trusted agent roles, callback identities, timings and lifecycle.
"""
from __future__ import annotations

from collections import OrderedDict
from contextvars import ContextVar
from datetime import UTC, datetime
from threading import RLock
from typing import Any
from uuid import uuid4

from langchain_core.callbacks import BaseCallbackHandler

MAX_NODES = 512
MAX_CALLBACKS = 8192
MAX_EVENTS = 8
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

    def _make_room(self) -> bool:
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
        Business rules: Retain unique instances, bounded memory and valid ancestry.
        Execution flow: Lock, reserve space, append the node and start event.
        Failure cases: At capacity or missing parent, record truncation instead of inventing lineage.
        Side effects: Updates process-local telemetry only.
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
            return node_id

    def event(self, node_id: str | None, kind: str) -> None:
        with self.lock:
            node = self.nodes.get(node_id)
            if node is None or node["status"] != "RUNNING":
                return
            if kind == "TOOL_STARTED":
                node["toolCalls"] += 1
            node["events"] = [*node["events"], {"kind": kind, "at": _now()}][-MAX_EVENTS:]

    def finish(self, node_id: str | None, status: str) -> None:
        """Business purpose: Close observed work when the native callback terminates.
        Business rules: Terminal states never regress; unobserved child outcomes remain unknown.
        Execution flow: Set end time and event under lock; on root exit close unfinished descendants.
        Failure cases: Missing or repeated callbacks do not fabricate completion.
        Side effects: Updates only the bounded live view, never native execution state.
        """
        with self.lock:
            node = self.nodes.get(node_id)
            if node is None or node["status"] != "RUNNING":
                return
            now = _now()
            node["status"] = status
            node["endedAt"] = now
            node["events"] = [*node["events"], {"kind": status, "at": now}][-MAX_EVENTS:]
            if node["parentId"] is None:
                self.active_roots.discard(node_id)
                for child in self.nodes.values():
                    if child["rootId"] == node_id and child["status"] == "RUNNING":
                        child["status"] = "UNKNOWN"
                        child["endedAt"] = now
                        child["events"] = [*child["events"], {"kind": "UNKNOWN", "at": now}][-MAX_EVENTS:]

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            # Events are replaced, never mutated, so copying rows is sufficient.
            return {"instanceId": self.instance_id, "sampledAt": _now(),
                    "truncated": self.truncated,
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
        self.lock = RLock()

    def _remember(self, run_id: Any, parent_run_id: Any, role: str | None = None) -> str | None:
        with self.lock:
            key = str(run_id)
            if key in self.parents:
                return self.parents[key]
            if len(self.parents) >= MAX_CALLBACKS:
                with self.registry.lock:
                    self.registry.truncated = True
                return None
            parent = self.parents.get(str(parent_run_id), self.root)
            if role and parent is not None:
                child = self.registry.start(role, parent)
                if child:
                    self.agent_nodes[key] = child
                    parent = child
            self.parents[key] = parent
            return parent

    def on_chain_start(self, serialized, inputs, *, run_id, parent_run_id=None, **kwargs):
        # Names are supplied by compiled agent configuration; never expose arbitrary inputs or metadata.
        name = kwargs.get("name") or (serialized or {}).get("name")
        self._remember(run_id, parent_run_id, AGENT_NAMES.get(name) if isinstance(name, str) else None)

    def on_chain_end(self, outputs, *, run_id, **kwargs):
        with self.lock:
            node = self.agent_nodes.pop(str(run_id), None)
            if node:
                self.registry.finish(node, "WAITING" if isinstance(outputs, dict) and outputs.get("__interrupt__") else "COMPLETED")
            self.parents.pop(str(run_id), None)

    def on_chain_error(self, error, *, run_id, **kwargs):
        # No exception text, prompts, repository paths or tool outputs leave this monitor.
        with self.lock:
            node = self.agent_nodes.pop(str(run_id), None)
            if node:
                self.registry.finish(node, "FAILED")
            self.parents.pop(str(run_id), None)

    def on_tool_start(self, serialized, input_str, *, run_id, parent_run_id=None, **kwargs):
        self.registry.event(self._remember(run_id, parent_run_id), "TOOL_STARTED")

    def _tool_finished(self, run_id, kind):
        with self.lock:
            self.registry.event(self.parents.pop(str(run_id), None), kind)

    def on_tool_end(self, output, *, run_id, **kwargs):
        self._tool_finished(run_id, "TOOL_COMPLETED")

    def on_tool_error(self, error, *, run_id, **kwargs):
        self._tool_finished(run_id, "TOOL_FAILED")


def workflow_callbacks() -> list[BaseCallbackHandler]:
    """Return the current native run's observer, never bind it to a cached graph."""
    callback = active_workflow_callback.get()
    return [callback] if callback is not None else []
