import assert from "node:assert/strict";
import test from "node:test";
import {
  WORKFLOW_CHANNELS,
  WORKFLOW_PHASES,
  type WorkflowSnapshot,
} from "@lcsp/contracts/shared";
import { readWorkflowDelta } from "../src/features/admin/utils/workflow-timeline";

test("observed packets never replay snapshots or reconnect history", () => {
  // Sequences model successive authenticated frames from the same runtime process.
  const frame = (
    first: number,
    sequence: number,
    instanceId = "first",
  ): WorkflowSnapshot => ({
    instanceId,
    sampledAt: "2026-12-06T21:30:00Z",
    truncated: false,
    nodes: [],
    timeline: {
      sequence,
      events: Array.from({ length: sequence - first + 1 }, (_, index) => ({
        id: String(first + index),
        sequence: first + index,
        at: "2026-12-06T21:30:00Z",
        channel: WORKFLOW_CHANNELS.model,
        phase: WORKFLOW_PHASES.request,
        nodeId: "node",
        parentId: null,
        invocationId: "invocation",
      })),
    },
  });
  const initial = readWorkflowDelta(frame(1, 2), null, false);
  assert.deepEqual(initial.events, []);
  const live = readWorkflowDelta(frame(1, 3), initial.cursor, false);
  assert.deepEqual(
    live.events.map((event) => event.sequence),
    [3],
  );
  assert.equal(
    readWorkflowDelta(frame(1, 3), live.cursor, false).events.length,
    0,
  );
  const retained = readWorkflowDelta(frame(8, 10), live.cursor, true);
  assert.equal(retained.gap, true);
  assert.equal(retained.events.length, 0);
  const restart = readWorkflowDelta(
    frame(1, 1, "second"),
    retained.cursor,
    false,
  );
  assert.equal(restart.gap, true);
  assert.equal(restart.events.length, 0);
});
