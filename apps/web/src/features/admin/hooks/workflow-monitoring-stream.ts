"use client";

import { useEffect, useState } from "react";
import {
  workflowStreamSchema,
  type WorkflowObservation,
  type WorkflowSnapshot,
} from "@lcsp/contracts/shared";
import { readWorkflowDelta } from "../utils/workflow-timeline";

/**
 * Business purpose: Subscribe to the Admin execution workflow without creating runtime work.
 *
 * Business rules:
 * - Only validated snapshots are displayed; a missing browser SSE implementation leaves telemetry unavailable.
 *
 * Execution flow:
 * 1. Check EventSource support, connect, validate snapshots, and track freshness until unmount.
 *
 * Failure cases:
 * - Malformed data, connection errors and silence are shown as disconnected rather than live.
 *
 * Side effects:
 * - Opens one browser stream and watchdog; cleanup closes both.
 */
export function useWorkflowMonitoringStream() {
  const [snapshot, setSnapshot] = useState<WorkflowSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [received, setReceived] = useState(false);
  const [packets, setPackets] = useState<WorkflowObservation[]>([]);
  const [gap, setGap] = useState(false);
  useEffect(() => {
    if (typeof window.EventSource !== "function") return;
    let lastMessage = 0;
    let cursor: ReturnType<typeof readWorkflowDelta>["cursor"] = null;
    let resumed = false;
    let expiry: number | undefined;
    const source = new window.EventSource(
      "/api/admin/workflow-monitoring/stream",
    );
    /**
     * Business purpose: Mark a live stream as disconnected before accepting a new baseline.
     * Business rules:
     * - Retained events after reconnect cannot replay as an animated burst.
     * Execution flow:
     * 1. Require a fresh baseline and clear visible packets.
     * Failure cases:
     * - Repeated errors still leave one disconnected state.
     * Side effects:
     * - Changes local connectivity and visual state only.
     */
    const disconnect = () => {
      resumed = true;
      setConnected(false);
      setPackets([]);
    };
    source.onmessage = (event) => {
      try {
        const result = workflowStreamSchema.safeParse(JSON.parse(event.data));
        if (!result.success) {
          disconnect();
          return;
        }
        lastMessage = Date.now();
        setReceived(true);
        setConnected(result.data.snapshot !== null);
        if (!result.data.snapshot) {
          disconnect();
          return;
        }
        // Keep the last validated node positions visible during transient read failures.
        setSnapshot(result.data.snapshot);
        const delta = readWorkflowDelta(result.data.snapshot, cursor, resumed);
        cursor = delta.cursor;
        resumed = false;
        if (delta.gap) setGap(true);
        if (delta.events.length) {
          setPackets(delta.events);
          window.clearTimeout(expiry);
          expiry = window.setTimeout(() => setPackets([]), 950);
        }
      } catch {
        disconnect();
      }
    };
    source.onerror = disconnect;
    // Do not paint a silent/stalled connection as live indefinitely.
    const watchdog = window.setInterval(() => {
      if (lastMessage && Date.now() - lastMessage > 5000) disconnect();
    }, 1000);
    return () => {
      window.clearInterval(watchdog);
      window.clearTimeout(expiry);
      source.close();
    };
  }, []);
  return { snapshot, connected, received, packets, gap };
}
