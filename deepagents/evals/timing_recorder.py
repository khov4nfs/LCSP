"""Content-free model and tool timing for assessment latency baselines (LCSP-442)."""

from __future__ import annotations

import threading
import time
from typing import Any

from langchain_core.callbacks import BaseCallbackHandler


class TimingRecorder(BaseCallbackHandler):
    """Record one span per model or tool call, linked to its enclosing span."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._origin = time.monotonic()
        self._parents: dict[str, str | None] = {}
        self._spans: dict[str, dict[str, Any]] = {}

    def _link(self, run_id: Any, parent_run_id: Any) -> None:
        """Business purpose: Preserve ancestry through graph nodes that are not themselves measured.

        Business rules:
        - Store identifiers only; inputs and outputs are never retained.
        Execution flow:
        1. Map the callback run to its parent run under the recorder lock.
        Failure cases:
        - A missing parent leaves the run at the top level.
        Side effects:
        - Mutates in-memory ancestry only.
        """
        with self._lock:
            self._parents[str(run_id)] = None if parent_run_id is None else str(parent_run_id)

    def _start(self, kind: str, name: str, run_id: Any, parent_run_id: Any, metadata: Any) -> None:
        """Business purpose: Open a latency span attributed to its agent and enclosing call.

        Business rules:
        - The parent is the nearest measured ancestor, so delegated calls sit under their task call.
        - Only the call kind, declared name, agent name and timestamps are kept.
        Execution flow:
        1. Walk the ancestry to the nearest measured span.
        2. Store the start offset from recorder creation.
        Failure cases:
        - A call with no measured ancestor is recorded at the top level; no parent is invented.
        Side effects:
        - Mutates in-memory spans only.
        """
        self._link(run_id, parent_run_id)
        with self._lock:
            parent = self._parents[str(run_id)]
            while parent is not None and parent not in self._spans:
                parent = self._parents.get(parent)
            self._spans[str(run_id)] = {
                "id": str(run_id), "parentId": parent, "kind": kind, "name": name,
                "agent": (metadata or {}).get("lc_agent_name"),
                "startMs": self._now(), "endMs": None, "status": "OPEN",
            }

    def _end(self, run_id: Any, status: str) -> None:
        """Business purpose: Close a latency span with its observed outcome.

        Business rules:
        - A span without a matching end stays OPEN; completion is never inferred.
        Execution flow:
        1. Stamp the end offset and status on the known span.
        Failure cases:
        - Ends for unmeasured runs are ignored.
        Side effects:
        - Mutates in-memory spans only.
        """
        with self._lock:
            span = self._spans.get(str(run_id))
            if span is not None:
                span["endMs"], span["status"] = self._now(), status

    def _now(self) -> float:
        """Business purpose: Give every span a comparable position within one run.

        Business rules:
        - Offsets use a monotonic clock, so wall-clock changes cannot distort durations.
        Execution flow:
        1. Return milliseconds elapsed since the recorder was created.
        Failure cases:
        - No expected failure; the value is only meaningful within this process.
        Side effects:
        - None: reads the monotonic clock.
        """
        return round((time.monotonic() - self._origin) * 1000, 3)

    def on_chain_start(self, serialized, inputs, *, run_id, parent_run_id=None, **kwargs):
        """Business purpose: Keep delegated work connected across unmeasured graph steps.

        Business rules:
        - Graph inputs are ignored.
        Execution flow:
        1. Record the run's parent link.
        Failure cases:
        - A missing parent leaves the run at the top level.
        Side effects:
        - Mutates in-memory ancestry only.
        """
        self._link(run_id, parent_run_id)

    def on_chat_model_start(self, serialized, messages, *, run_id, parent_run_id=None, metadata=None, **kwargs):
        """Business purpose: Measure model time separately from tool time.

        Business rules:
        - Messages are never retained; only the declared model name is read.
        Execution flow:
        1. Open a MODEL span.
        Failure cases:
        - An unnamed model is reported as 'model'.
        Side effects:
        - Mutates in-memory spans only.
        """
        self._start("MODEL", (metadata or {}).get("ls_model_name") or "model", run_id, parent_run_id, metadata)

    def on_llm_end(self, response, *, run_id, **kwargs):
        """Business purpose: Complete a successful model measurement.

        Business rules:
        - The response content is never retained.
        Execution flow:
        1. Close the span as OK.
        Failure cases:
        - An unknown run is ignored.
        Side effects:
        - Mutates in-memory spans only.
        """
        self._end(run_id, "OK")

    def on_llm_error(self, error, *, run_id, **kwargs):
        """Business purpose: Keep the cost of failed model attempts visible.

        Business rules:
        - The error text is never retained.
        Execution flow:
        1. Close the span as ERROR.
        Failure cases:
        - An unknown run is ignored.
        Side effects:
        - Mutates in-memory spans only.
        """
        self._end(run_id, "ERROR")

    def on_tool_start(self, serialized, input_str, *, run_id, parent_run_id=None, metadata=None, **kwargs):
        """Business purpose: Measure tool and delegation time by tool name.

        Business rules:
        - Tool arguments are never retained.
        Execution flow:
        1. Resolve the declared tool name and open a TOOL span.
        Failure cases:
        - An unnamed tool is reported as 'tool'.
        Side effects:
        - Mutates in-memory spans only.
        """
        name = (serialized or {}).get("name") or kwargs.get("name") or "tool"
        self._start("TOOL", name, run_id, parent_run_id, metadata)

    def on_tool_end(self, output, *, run_id, **kwargs):
        """Business purpose: Complete a successful tool measurement.

        Business rules:
        - The tool output is never retained.
        Execution flow:
        1. Close the span as OK.
        Failure cases:
        - An unknown run is ignored.
        Side effects:
        - Mutates in-memory spans only.
        """
        self._end(run_id, "OK")

    def on_tool_error(self, error, *, run_id, **kwargs):
        """Business purpose: Keep failed or paused tool calls from counting as successful ones.

        Business rules:
        - A native interrupt also surfaces here; the error text is never retained.
        Execution flow:
        1. Close the span as ERROR.
        Failure cases:
        - An unknown run is ignored.
        Side effects:
        - Mutates in-memory spans only.
        """
        self._end(run_id, "ERROR")

    def report(self) -> dict[str, Any]:
        """Business purpose: Show where an assessment run spent its time before changing orchestration.

        Business rules:
        - Totals add overlapping parallel calls, so they can exceed wall time.
        - Open spans are listed but excluded from totals and concurrency.
        - Tool time does not include waiting on the Root tool lock; that wait appears as a gap.
        Execution flow:
        1. Copy spans in start order.
        2. Sum closed durations by kind and name and sweep model intervals for peak overlap.
        Failure cases:
        - A run with no callbacks reports zero wall time and no totals.
        Side effects:
        - None: reads in-memory spans and returns a copy.
        """
        with self._lock:
            spans = sorted((dict(span) for span in self._spans.values()), key=lambda s: s["startMs"])
        closed = [s for s in spans if s["endMs"] is not None]
        totals: dict[str, dict[str, float]] = {}
        for span in closed:
            row = totals.setdefault(f"{span['kind']}:{span['name']}", {"count": 0, "totalMs": 0.0})
            row["count"] += 1
            row["totalMs"] = round(row["totalMs"] + span["endMs"] - span["startMs"], 3)
        edges = sorted(
            edge for s in closed if s["kind"] == "MODEL"
            for edge in ((s["startMs"], 1), (s["endMs"], -1))
        )
        running = peak = 0
        for _, step in edges:
            running += step
            peak = max(peak, running)
        wall = max((s["endMs"] for s in closed), default=0.0) - min((s["startMs"] for s in closed), default=0.0)
        return {"wallMs": round(wall, 3), "peakConcurrentModelCalls": peak, "totals": totals, "spans": spans}
