"use client";

import { useEffect, useState } from "react";
import { workflowStreamSchema, type WorkflowSnapshot } from "@lcsp/contracts/shared";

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
  useEffect(() => {
    if (typeof window.EventSource !== "function") return;
    let lastMessage = 0;
    const source = new window.EventSource("/api/admin/workflow-monitoring/stream");
    source.onmessage = (event) => {
      try {
        const result = workflowStreamSchema.safeParse(JSON.parse(event.data));
        if (!result.success) {
          setConnected(false);
          return;
        }
        lastMessage = Date.now();
        setReceived(true);
        setSnapshot(result.data.snapshot);
        setConnected(result.data.snapshot !== null);
      } catch {
        setConnected(false);
      }
    };
    source.onerror = () => setConnected(false);
    // Do not paint a silent/stalled connection as live indefinitely.
    const watchdog = window.setInterval(() => {
      if (Date.now() - lastMessage > 5000) setConnected(false);
    }, 1000);
    return () => {
      window.clearInterval(watchdog);
      source.close();
    };
  }, []);
  return { snapshot, connected, received };
}
