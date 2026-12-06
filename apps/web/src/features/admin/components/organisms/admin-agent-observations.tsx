"use client";

import {
  WORKFLOW_CHANNELS,
  WORKFLOW_PHASES,
  WORKFLOW_ROLES,
  WORKFLOW_STATUSES,
  type WorkflowSnapshot,
} from "@lcsp/contracts/shared";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { resolveAppMessage } from "@/lib/i18n";
import { useSystemMonitoringQuery } from "../../hooks/system-monitoring-queries";
import { workflowLabel } from "../../utils/workflow-label";

/**
 * Business purpose: Summarize native occupancy and retained operations without synthesizing activity.
 * Business rules:
 * - Windowed rates depend on a full retained observation minute; concurrent calls count correlated requests only.
 * Execution flow:
 * 1. Read physical Root occupancy and logical subagent observations.
 * 2. Aggregate eligible requests, outcomes and their observed durations within the retained minute.
 * Failure cases:
 * - Incomplete windows or disconnected telemetry leave derived figures unavailable.
 * Side effects:
 * - Uses a shared read-only monitoring query.
 */
export function AdminAgentObservations({
  snapshot,
  connected,
}: {
  snapshot: WorkflowSnapshot | null;
  connected: boolean;
}) {
  const { data } = useSystemMonitoringQuery();
  const end = snapshot ? Date.parse(snapshot.sampledAt) : 0;
  const events = snapshot?.timeline?.events ?? [];
  const start = end - 60000;
  const complete =
    connected && events.length > 0 && Date.parse(events[0]!.at) <= start;
  const recent = events.filter((event) => Date.parse(event.at) >= start);
  const inFlight = new Map<string, number>();
  const durations: number[] = [];
  for (const event of events) {
    if (event.channel === WORKFLOW_CHANNELS.agent) continue;
    const timestamp = Date.parse(event.at);
    if (event.phase === WORKFLOW_PHASES.request) {
      inFlight.set(event.invocationId, timestamp);
    } else {
      const openedAt = inFlight.get(event.invocationId);
      if (
        timestamp >= start &&
        openedAt !== undefined &&
        timestamp >= openedAt
      ) {
        durations.push(timestamp - openedAt);
      }
      inFlight.delete(event.invocationId);
    }
  }
  const terminal = recent.filter(
    (event) =>
      event.channel !== WORKFLOW_CHANNELS.agent &&
      (event.phase === WORKFLOW_PHASES.response ||
        event.phase === WORKFLOW_PHASES.error),
  );
  const agents = snapshot?.nodes.filter(
    (node) =>
      node.status === WORKFLOW_STATUSES.running &&
      (node.role === WORKFLOW_ROLES.researchAgent ||
        node.role === WORKFLOW_ROLES.claimAuthor ||
        node.role === WORKFLOW_ROLES.generalPurposeAgent),
  );
  const activeAgents = new Set(
    snapshot?.nodes
      .filter(
        (node) =>
          node.role === WORKFLOW_ROLES.assessmentAgent ||
          node.role === WORKFLOW_ROLES.rulePreparationAgent ||
          node.role === WORKFLOW_ROLES.researchAgent ||
          node.role === WORKFLOW_ROLES.claimAuthor ||
          node.role === WORKFLOW_ROLES.generalPurposeAgent,
      )
      .map((node) => node.id),
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>
            {resolveAppMessage("pages.admin.observability.agentActivity")}
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {!connected && <p role="status">{workflowLabel("disconnected")}</p>}
        <p className="text-sm text-muted-foreground">
          {resolveAppMessage("pages.admin.observability.observedWindow")}
        </p>
        <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
          {(
            [
              [
                "pages.admin.systemMonitoring.activeNativeRoots",
                data?.runtime?.activeNativeRoots,
              ],
              [
                "pages.admin.observability.queueDepth",
                data?.runtime?.queueDepth,
              ],
              [
                "pages.admin.observability.activeSubagents",
                connected ? agents?.length : null,
              ],
              [
                "pages.admin.observability.starts",
                complete
                  ? recent.filter(
                      (item) =>
                        activeAgents.has(item.nodeId) &&
                        item.channel === WORKFLOW_CHANNELS.agent &&
                        item.phase === WORKFLOW_PHASES.request,
                    ).length
                  : null,
              ],
              [
                "pages.admin.observability.concurrent",
                connected && snapshot?.timeline ? inFlight.size : null,
              ],
              [
                "pages.admin.observability.modelCalls",
                complete
                  ? (
                      recent.filter(
                        (item) =>
                          item.channel === WORKFLOW_CHANNELS.model &&
                          item.phase === WORKFLOW_PHASES.request,
                      ).length / 60
                    ).toFixed(2)
                  : null,
              ],
              [
                "pages.admin.observability.toolCalls",
                complete
                  ? (
                      recent.filter(
                        (item) =>
                          item.channel === WORKFLOW_CHANNELS.tool &&
                          item.phase === WORKFLOW_PHASES.request,
                      ).length / 60
                    ).toFixed(2)
                  : null,
              ],
              [
                "pages.admin.observability.latency",
                connected && durations.length
                  ? `${(durations.reduce((sum, value) => sum + value, 0) / durations.length).toFixed(0)} ms`
                  : null,
              ],
              [
                "pages.admin.observability.errorRate",
                complete && terminal.length
                  ? `${((terminal.filter((event) => event.phase === WORKFLOW_PHASES.error).length / terminal.length) * 100).toFixed(1)}%`
                  : null,
              ],
            ] as const
          ).map(([key, value]) => (
            <div key={key} className="rounded border p-2">
              <dt className="text-sm text-muted-foreground">
                {resolveAppMessage(key)}
              </dt>
              <dd className="font-semibold tabular-nums">{value ?? "—"}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

/** Show the latest safe lifecycle observations without exposing process output. */
export function AdminObservationLog({
  snapshot,
  connected,
}: {
  snapshot: WorkflowSnapshot | null;
  connected: boolean;
}) {
  const rows = snapshot?.timeline?.events.slice(-100).reverse() ?? [];
  const channels = {
    [WORKFLOW_CHANNELS.agent]: "pages.admin.observability.agent",
    [WORKFLOW_CHANNELS.model]: "pages.admin.observability.model",
    [WORKFLOW_CHANNELS.tool]: "pages.admin.observability.tool",
  } as const;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{resolveAppMessage("pages.admin.observability.liveLogs")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="mb-3 text-sm text-muted-foreground">
          {workflowLabel(connected ? "safeEvents" : "disconnected")}
        </p>
        {rows.length ? (
          <ol className="max-h-120 divide-y overflow-auto">
            {rows.map((event) => (
              <li
                key={event.id}
                className="flex flex-wrap gap-x-3 py-2 text-sm tabular-nums"
              >
                <time dateTime={event.at}>
                  {new Date(event.at).toLocaleTimeString()}
                </time>
                <span>{resolveAppMessage(channels[event.channel])}</span>
                <span>
                  {event.phase === WORKFLOW_PHASES.request
                    ? resolveAppMessage("pages.admin.observability.request")
                    : event.phase === WORKFLOW_PHASES.response
                      ? resolveAppMessage("pages.admin.observability.response")
                      : event.phase === WORKFLOW_PHASES.error
                        ? resolveAppMessage("pages.admin.observability.error")
                        : workflowLabel(event.phase)}
                </span>
                <code className="text-xs text-muted-foreground">
                  {event.invocationId.slice(0, 8)}
                </code>
              </li>
            ))}
          </ol>
        ) : (
          <p>{workflowLabel("empty")}</p>
        )}
      </CardContent>
    </Card>
  );
}
