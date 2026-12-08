"use client";

import { Fragment, useMemo, useState } from "react";
import { resolveAppMessage } from "@/lib/i18n";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  WORKFLOW_ROLES,
  WORKFLOW_STATUSES,
  type WorkflowNode,
} from "@lcsp/contracts/shared";
import { useWorkflowMonitoringStream } from "../../hooks/workflow-monitoring-stream";
import { workflowLabel as label } from "../../utils/workflow-label";
import { unusedQuota } from "../../utils/workflow-quota";
import { WorkflowGraphCanvas } from "../molecules/workflow-graph-canvas";

const transportRoles = new Set<string>([
  WORKFLOW_ROLES.nativeRun,
  WORKFLOW_ROLES.assessmentRun,
  WORKFLOW_ROLES.discoveryRun,
]);

// The graph is scoped to one runtime incarnation and shows actual children, never templates.
export function AdminWorkflowMonitoring({
  stream,
}: {
  stream: ReturnType<typeof useWorkflowMonitoringStream>;
}) {
  const { snapshot, connected, received, packets, gap } = stream;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showRecent, setShowRecent] = useState(true);
  const nodes = snapshot?.nodes;
  const childrenByParent = useMemo(() => {
    const result = new Map<string, WorkflowNode[]>();
    for (const node of nodes ?? []) {
      if (!node.parentId) continue;
      const children = result.get(node.parentId) ?? [];
      children.push(node);
      result.set(node.parentId, children);
    }
    return result;
  }, [nodes]);
  const activeRootIds = new Set(
    (nodes ?? [])
      .filter(
        (node) =>
          node.status === WORKFLOW_STATUSES.running ||
          node.status === WORKFLOW_STATUSES.waiting,
      )
      .map((node) => node.rootId),
  );
  const displayed = (nodes ?? []).filter(
    (node) => showRecent || activeRootIds.has(node.rootId),
  );
  const agents = (nodes ?? []).filter((node) => !transportRoles.has(node.role));
  const running = agents.filter(
    (node) => node.status === WORKFLOW_STATUSES.running,
  ).length;
  const researchers = agents.filter(
    (node) => node.role === WORKFLOW_ROLES.researchAgent,
  );
  const selected = nodes?.find((node) => node.id === selectedId);
  return (
    <section aria-labelledby="workflow-monitoring-title" className="min-w-0">
      {/* Keep status and content in the same card slots as other admin panels. */}
      <Card>
        <CardHeader className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>
              <h2 id="workflow-monitoring-title">{label("title")}</h2>
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {label("description")}
            </p>
          </div>
          <Badge role="status" variant={connected ? "secondary" : "outline"}>
            {connected
              ? label("live")
              : received
                ? label("disconnected")
                : label("connecting")}
            {snapshot
              ? " · " + new Date(snapshot.sampledAt).toLocaleTimeString()
              : ""}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          {snapshot ? (
            <>
              {gap && (
                <p role="status" className="rounded border p-2 text-sm">
                  {resolveAppMessage("pages.admin.observability.eventGap")}
                </p>
              )}
              {snapshot.truncated && (
                <p
                  role="status"
                  className="rounded border border-amber-500/50 p-2 text-sm"
                >
                  {label("truncated")}
                </p>
              )}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                {[
                  [
                    "activeRuns",
                    (nodes ?? []).filter(
                      (node) =>
                        !node.parentId &&
                        node.status === WORKFLOW_STATUSES.running,
                    ).length,
                  ],
                  ["activeAgents", running],
                  ["observedAgents", agents.length],
                  [
                    "failedAgents",
                    agents.filter(
                      (node) => node.status === WORKFLOW_STATUSES.failed,
                    ).length,
                  ],
                  [
                    "activeResearchers",
                    researchers.filter(
                      (node) => node.status === WORKFLOW_STATUSES.running,
                    ).length,
                  ],
                  [
                    "waitingResearchers",
                    researchers.filter(
                      (node) => node.status === WORKFLOW_STATUSES.waiting,
                    ).length,
                  ],
                ].map(([key, value]) => (
                  <div className="rounded-lg border bg-muted/30 p-3" key={key}>
                    <div className="text-xs font-medium text-muted-foreground">
                      {label(String(key))}
                    </div>
                    <div className="text-2xl font-semibold tracking-tight tabular-nums">
                      {value}
                    </div>
                  </div>
                ))}
              </div>
              <label className="flex w-fit items-center gap-2 text-sm">
                <Checkbox
                  aria-labelledby="workflow-show-recent"
                  checked={showRecent}
                  onCheckedChange={setShowRecent}
                />
                <span id="workflow-show-recent">{label("showRecent")}</span>
              </label>
              <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
                {displayed.length > 0 ? (
                  <WorkflowGraphCanvas
                    key={snapshot.instanceId}
                    nodes={displayed}
                    packets={connected ? packets : []}
                    selectedId={selectedId}
                    onSelect={setSelectedId}
                  />
                ) : (
                  <p className="mt-5 text-sm text-muted-foreground">
                    {label("empty")}
                  </p>
                )}
                <aside className="min-w-0 space-y-3 rounded-md border p-3">
                  <h3 className="font-semibold">{label("details")}</h3>
                  {selected ? (
                    <>
                      <p className="text-sm font-medium">
                        {label(selected.role)} · {label(selected.status)}
                      </p>
                      <dl className="grid grid-cols-2 gap-2 text-xs">
                        <dt className="text-muted-foreground">
                          {label("startedAt")}
                        </dt>
                        <dd>
                          {new Date(selected.startedAt).toLocaleTimeString()}
                        </dd>
                        <dt className="text-muted-foreground">
                          {label("endedAt")}
                        </dt>
                        <dd>
                          {selected.endedAt
                            ? new Date(selected.endedAt).toLocaleTimeString()
                            : "—"}
                        </dd>
                        <dt className="text-muted-foreground">
                          {label("toolCalls")}
                        </dt>
                        <dd>{selected.toolCalls}</dd>
                        <dt className="text-muted-foreground">
                          {label("modelCalls")}
                        </dt>
                        <dd>{selected.modelCalls ?? "—"}</dd>
                        <dt className="text-muted-foreground">
                          {label("tokens")}
                        </dt>
                        <dd>
                          {selected.inputTokens ?? "—"} /{" "}
                          {selected.outputTokens ?? "—"}
                        </dd>
                        <dt className="text-muted-foreground">
                          {label("allocatedQuota")}
                        </dt>
                        <dd>{selected.quota ?? "—"}</dd>
                        <dt className="text-muted-foreground">
                          {label("remainingQuota")}
                        </dt>
                        <dd>
                          {unusedQuota(
                            selected,
                            childrenByParent.get(selected.id) ?? [],
                          ) ?? "—"}
                        </dd>
                        {(["queueMs", "graphMs", "evidenceMs"] as const).map(
                          (key) => (
                            <Fragment key={key}>
                              <dt className="text-muted-foreground">
                                {label(key)}
                              </dt>
                              <dd>{selected[key] ?? "—"}</dd>
                            </Fragment>
                          ),
                        )}
                        <dt className="text-muted-foreground">
                          {label("failureReason")}
                        </dt>
                        <dd>
                          {selected.failureReason
                            ? label(selected.failureReason)
                            : "—"}
                        </dd>
                        <dt className="text-muted-foreground">
                          {label("children")}
                        </dt>
                        <dd>
                          {childrenByParent.get(selected.id)?.length ?? 0}
                        </dd>
                      </dl>
                      <h4 className="text-sm font-medium">{label("events")}</h4>
                      <ol className="space-y-2 border-l pl-3 text-xs">
                        {selected.events.map((event, index) => (
                          <li
                            key={event.at + index}
                            className="flex flex-wrap items-center justify-between gap-1"
                          >
                            <span>{label(event.kind)}</span>
                            <time className="text-muted-foreground">
                              {new Date(event.at).toLocaleTimeString()}
                            </time>
                          </li>
                        ))}
                      </ol>
                      <p className="text-xs text-muted-foreground">
                        {label("safeEvents")}
                      </p>
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {label("selectNode")}
                    </p>
                  )}
                </aside>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {label("unavailable")}
            </p>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
