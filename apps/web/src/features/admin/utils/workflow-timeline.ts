import type { WorkflowSnapshot } from "@lcsp/contracts/shared";

/**
 * Business purpose: Animate only newly observed operations within the current live session.
 * Business rules:
 * - A new stream seeds a cursor, while retained event IDs remain unique per runtime.
 * Execution flow:
 * 1. Compare runtime identity and sequence, then return only events beyond the live cursor.
 * Failure cases:
 * - A retention gap, restart or backwards cursor is visible and never replayed as traffic.
 * Side effects:
 * - Pure cursor projection.
 */
export function readWorkflowDelta(
  snapshot: WorkflowSnapshot,
  previous: { instanceId: string; sequence: number } | null,
  resumed: boolean,
) {
  const timeline = snapshot.timeline;
  if (!timeline) return { cursor: previous, events: [], gap: false };
  const cursor = {
    instanceId: snapshot.instanceId,
    sequence: timeline.sequence,
  };
  if (!previous) return { cursor, events: [], gap: false };
  const changed =
    previous.instanceId !== cursor.instanceId ||
    previous.sequence > cursor.sequence;
  const first = timeline.events[0]?.sequence ?? cursor.sequence + 1;
  const gap =
    changed ||
    (cursor.sequence > previous.sequence && previous.sequence + 1 < first);
  return {
    cursor,
    events:
      resumed || changed
        ? []
        : timeline.events.filter((event) => event.sequence > previous.sequence),
    gap,
  };
}
