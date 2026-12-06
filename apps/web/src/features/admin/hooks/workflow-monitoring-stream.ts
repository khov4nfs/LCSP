"use client";

import { useEffect, useState } from "react";
import { workflowStreamSchema, type WorkflowSnapshot } from "@lcsp/contracts/shared";

// Full bounded snapshots make reconnects independent of lost events.
export function useWorkflowMonitoringStream() {
  const [snapshot, setSnapshot] = useState<WorkflowSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [received, setReceived] = useState(false);
  useEffect(() => {
    let lastMessage = 0;
    const source = new EventSource("/api/admin/workflow-monitoring/stream");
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
