"use client";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { agentStreamEventSchema, REPOSITORY_DISCOVERY_SSE_EVENT } from "@lcsp/contracts/evidence";
import {
  parseRuntimeEvent,
  runtimeFingerprint,
  affectedAssessmentIds,
} from "../../utils/workspace-runtime-parser";
import {
  WORKSPACE_RUNTIME_CONNECTION_STATES,
  type WorkspaceRuntimeContextValue,
} from "../../types/workspace-runtime.types";
import { useHumanInputNotifications } from "../../hooks/use-human-input-notifications";
export { WORKSPACE_RUNTIME_CONNECTION_STATES };
const initialRuntime: WorkspaceRuntimeContextValue = {
  connectionState: WORKSPACE_RUNTIME_CONNECTION_STATES.connecting,
  emittedAt: null,
  canonicalAssessments: [],
  canonicalEvents: [],
  // The transcript is populated from the first authenticated SSE snapshot.
  discoveryStreamEvents: [],
  canonicalAssessmentByAssessmentId: {},
  canonicalEventsByAssessmentId: {},
  getAssessmentRuntime: () => ({
    canonicalAssessment: null,
    canonicalEvents: [],
    connectionState: WORKSPACE_RUNTIME_CONNECTION_STATES.connecting,
    lastEmittedAt: null,
  }),
};
const WorkspaceRuntimeContext =
  createContext<WorkspaceRuntimeContextValue>(initialRuntime);
export function WorkspaceRuntimeProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [runtime, setRuntime] = useState(initialRuntime);
  const client = useQueryClient();
  const fingerprint = useRef<string | null>(null);
  useHumanInputNotifications({
    emittedAt: runtime.emittedAt,
    canonicalAssessments: runtime.canonicalAssessments,
    canonicalEvents: runtime.canonicalEvents,
  });
  useEffect(() => {
    const source = new EventSource("/api/workspace/runtime-events");
    source.addEventListener(
      "workspace.runtime",
      (event: MessageEvent<string>) => {
        const parsed = parseRuntimeEvent(event.data);
        if (!parsed) {
          setRuntime((value) => ({
            ...value,
            connectionState: WORKSPACE_RUNTIME_CONNECTION_STATES.disconnected,
          }));
          return;
        }
        // Canonical snapshots must not erase messages received on the live channel.
        setRuntime((value) => ({ ...parsed, discoveryStreamEvents: value.discoveryStreamEvents }));
        const next = runtimeFingerprint(parsed);
        if (next !== fingerprint.current) {
          fingerprint.current = next;
          void client.invalidateQueries({ queryKey: ["assessments"] });
          for (const id of affectedAssessmentIds(parsed)) {
            void client.invalidateQueries({ queryKey: ["assessment", id] });
            void client.invalidateQueries({
              queryKey: ["assessment-runtime-control", id],
            });
          }
        }
      },
    );
    source.addEventListener(REPOSITORY_DISCOVERY_SSE_EVENT, (event: MessageEvent<string>) => {
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      const message = agentStreamEventSchema.safeParse(payload);
      if (!message.success) return;
      // Reconnect replays journal entries. Deduplicate and bound the browser's retained window.
      setRuntime((value) => value.discoveryStreamEvents.some((item) => item.eventId === message.data.eventId)
        ? value
        : { ...value, discoveryStreamEvents: [...value.discoveryStreamEvents, message.data].slice(-500) });
    });
    source.onerror = () =>
      setRuntime((value) => ({
        ...value,
        connectionState: WORKSPACE_RUNTIME_CONNECTION_STATES.disconnected,
      }));
    return () => source.close();
  }, [client]);
  return (
    <WorkspaceRuntimeContext.Provider value={runtime}>
      {children}
    </WorkspaceRuntimeContext.Provider>
  );
}
export function useWorkspaceRuntime() {
  return useContext(WorkspaceRuntimeContext);
}
