"use client";

import { Fragment, useMemo, useState } from "react";
import { resolveAppMessage } from "@/lib/i18n";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  WORKFLOW_DELEGATE_KINDS,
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

// Display running and retained counts for every non-generic agent and discovery worker type on /monitoring.
const MONITORED_ROLE_SUMMARY_ORDER = [
  WORKFLOW_ROLES.assessmentAgent,
  WORKFLOW_ROLES.researchAgent,
  WORKFLOW_ROLES.rulePreparationAgent,
  WORKFLOW_ROLES.claimAuthor,
  WORKFLOW_ROLES.generalPurposeAgent,
  WORKFLOW_ROLES.discoveryRun,
] as const;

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
  // Resolve relationships from the observed IDs and allow inspection without panning the canvas.
  const selectedParent = nodes?.find((node) => node.id === selected?.parentId);
  const selectedChildren = selected
    ? (childrenByParent.get(selected.id) ?? [])
    : [];
  const nodeLabel = (node: WorkflowNode) =>
    label(
      node.delegateKind === WORKFLOW_DELEGATE_KINDS.tree
        ? "treeResearcher"
        : node.role === WORKFLOW_ROLES.assessmentAgent
          ? "rootAgent"
          : node.role,
    );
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
              <div className="space-y-2">
                <div className="text-xs font-medium text-muted-foreground">
                  {label("agentsByRole")}
                </div>
                {/* Show active and retained counts for every agent role so non-assessment workers remain visible even when Assessment agents dominate the graph viewport. */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  {MONITORED_ROLE_SUMMARY_ORDER.map((role) => {
                    const roleNodes = (nodes ?? []).filter(
                      (node) => node.role === role,
                    );
                    const roleRunning = roleNodes.filter(
                      (node) => node.status === WORKFLOW_STATUSES.running,
                    ).length;
                    const roleWaiting = roleNodes.filter(
                      (node) =>
                        node.status === WORKFLOW_STATUSES.waiting ||
                        node.status === WORKFLOW_STATUSES.interrupted,
                    ).length;
                    const roleFailed = roleNodes.filter(
                      (node) => node.status === WORKFLOW_STATUSES.failed,
                    ).length;
                    return (
                      <div
                        key={role}
                        data-workflow-role-summary={role}
                        className="rounded-lg border bg-card p-2.5"
                      >
                        <div className="truncate text-xs font-medium text-muted-foreground">
                          {label(role)}
                        </div>
                        <div className="mt-1 flex items-baseline gap-1.5">
                          <span
                            className={`text-xl font-semibold tracking-tight tabular-nums ${roleRunning > 0 ? "text-primary" : "text-foreground"}`}
                          >
                            {roleRunning}
                          </span>
                          {/* Use canonical WORKFLOW_STATUSES constant so contract-literal audit enforces single source of truth. */}
                          <span className="text-xs text-muted-foreground">
                            {label(WORKFLOW_STATUSES.running)}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground tabular-nums">
                          <span>
                            {roleNodes.length} {label("retained")}
                          </span>
                          {roleWaiting > 0 ? (
                            <span>
                              · {roleWaiting} {label("waitingShort")}
                            </span>
                          ) : null}
                          {roleFailed > 0 ? (
                            <span className="text-destructive">
                              · {roleFailed} {label(WORKFLOW_STATUSES.failed)}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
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
                        {nodeLabel(selected)} · {label(selected.status)}
                      </p>
                      {selectedParent && (
                        <div className="space-y-1 text-sm">
                          <p className="text-muted-foreground">
                            {label("parentAgent")}
                          </p>
                          <button
                            type="button"
                            className="text-left text-primary underline"
                            onClick={() => setSelectedId(selectedParent.id)}
                          >
                            {nodeLabel(selectedParent)}
                          </button>
                        </div>
                      )}
                      {selectedChildren.length > 0 && (
                        <div className="space-y-1 text-sm">
                          <p className="text-muted-foreground">
                            {label("directDelegates")} (
                            {selectedChildren.length})
                          </p>
                          <ul className="max-h-48 space-y-1 overflow-y-auto">
                            {selectedChildren.map((child, index) => (
                              <li key={child.id}>
                                <button
                                  type="button"
                                  className="text-left text-primary underline"
                                  onClick={() => setSelectedId(child.id)}
                                >
                                  {nodeLabel(child)} #{index + 1} ·{" "}
                                  {label(child.status)}
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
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
