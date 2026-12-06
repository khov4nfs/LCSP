"use client";

import { useMemo, useState } from "react";
import { LCSPLogo } from "@/components/atoms/lcsp-logo";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { WORKFLOW_ROLES, WORKFLOW_STATUSES, type WorkflowNode } from "@lcsp/contracts/shared";
import { useWorkflowMonitoringStream } from "../../hooks/workflow-monitoring-stream";
import { WorkflowExecutionNode, workflowLabel as label } from "../molecules/workflow-execution-node";

const transportRoles = new Set<string>([WORKFLOW_ROLES.nativeRun, WORKFLOW_ROLES.assessmentRun, WORKFLOW_ROLES.discoveryRun]);

// The graph is scoped to one runtime incarnation and shows actual children, never templates.
export function AdminWorkflowMonitoring() {
  const { snapshot, connected, received } = useWorkflowMonitoringStream();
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
  const activeRootIds = new Set((nodes ?? []).filter(node => node.status === WORKFLOW_STATUSES.running || node.status === WORKFLOW_STATUSES.waiting).map(node => node.rootId));
  const roots = (nodes ?? []).filter(node => node.parentId === null && (showRecent || activeRootIds.has(node.id)));
  const agents = (nodes ?? []).filter(node => !transportRoles.has(node.role));
  const running = agents.filter(node => node.status === WORKFLOW_STATUSES.running).length;
  const selected = nodes?.find(node => node.id === selectedId);
  return (
    <section aria-labelledby="workflow-monitoring-title" className="min-w-0">
      {/* Keep status and content in the same card slots as other admin panels. */}
      <Card>
        <CardHeader className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle><h2 id="workflow-monitoring-title">{label("title")}</h2></CardTitle>
            <p className="text-sm text-muted-foreground">{label("description")}</p>
          </div>
          <Badge role="status" variant={connected ? "secondary" : "outline"}>
            {connected ? label("live") : received ? label("disconnected") : label("connecting")}
            {snapshot ? " · " + new Date(snapshot.sampledAt).toLocaleTimeString() : ""}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          {snapshot ? <>
            {snapshot.truncated && <p role="status" className="rounded border border-amber-500/50 p-2 text-sm">{label("truncated")}</p>}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[
                ["activeRuns", (nodes ?? []).filter(node => !node.parentId && node.status === WORKFLOW_STATUSES.running).length],
                ["activeAgents", running],
                ["observedAgents", agents.length],
                ["failedAgents", agents.filter(node => node.status === WORKFLOW_STATUSES.failed).length],
              ].map(([key, value]) => (
                <div className="rounded-lg border bg-muted/30 p-3" key={key}>
                  <div className="text-xs font-medium text-muted-foreground">{label(String(key))}</div>
                  <div className="text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
                </div>
              ))}
            </div>
            <label className="flex w-fit items-center gap-2 text-sm">
              <Checkbox aria-labelledby="workflow-show-recent" checked={showRecent} onCheckedChange={setShowRecent} />
              <span id="workflow-show-recent">{label("showRecent")}</span>
            </label>
            <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
              <div className="max-h-[65vh] min-h-64 overflow-auto rounded-md border bg-muted/20 p-5">
                <div className="mx-auto flex w-max min-w-full flex-col items-center">
                  <div className="rounded-lg border bg-background px-12 py-3 font-semibold shadow-sm"><LCSPLogo variant="lockup" size="sm" decorative={false} /></div>
                  {roots.length ? <>
                    <div className="h-4 w-px bg-border" aria-hidden="true" />
                    <div className="flex items-start justify-center gap-6">
                      {roots.map((node, index) => (
                        <div key={node.id} className="relative flex flex-col items-center">
                          {roots.length > 1 && <>
                            {index > 0 && <div className="absolute -left-3 right-1/2 top-0 h-px bg-border" aria-hidden="true" />}
                            {index < roots.length - 1 && <div className="absolute left-1/2 -right-3 top-0 h-px bg-border" aria-hidden="true" />}
                          </>}
                          <WorkflowExecutionNode node={node} ordinal={index + 1} sampledAt={snapshot.sampledAt} selectedId={selectedId} childrenByParent={childrenByParent} onSelect={setSelectedId} />
                        </div>
                      ))}
                    </div>
                  </> : <p className="mt-5 text-sm text-muted-foreground">{label("empty")}</p>}
                </div>
              </div>
              <aside className="min-w-0 space-y-3 rounded-md border p-3">
                <h3 className="font-semibold">{label("details")}</h3>
                {selected ? <>
                  <p className="text-sm font-medium">{label(selected.role)} · {label(selected.status)}</p>
                  <dl className="grid grid-cols-2 gap-2 text-xs">
                    <dt className="text-muted-foreground">{label("startedAt")}</dt><dd>{new Date(selected.startedAt).toLocaleTimeString()}</dd>
                    <dt className="text-muted-foreground">{label("endedAt")}</dt><dd>{selected.endedAt ? new Date(selected.endedAt).toLocaleTimeString() : "—"}</dd>
                    <dt className="text-muted-foreground">{label("toolCalls")}</dt><dd>{selected.toolCalls}</dd>
                    <dt className="text-muted-foreground">{label("children")}</dt><dd>{childrenByParent.get(selected.id)?.length ?? 0}</dd>
                  </dl>
                  <h4 className="text-sm font-medium">{label("events")}</h4>
                  <ol className="space-y-2 border-l pl-3 text-xs">
                    {selected.events.map((event, index) => (
                      <li key={event.at + index} className="flex flex-wrap items-center justify-between gap-1">
                        <span>{label(event.kind)}</span><time className="text-muted-foreground">{new Date(event.at).toLocaleTimeString()}</time>
                      </li>
                    ))}
                  </ol>
                  <p className="text-xs text-muted-foreground">{label("safeEvents")}</p>
                </> : <p className="text-sm text-muted-foreground">{label("selectNode")}</p>}
              </aside>
            </div>
          </> : <p className="text-sm text-muted-foreground">{label("unavailable")}</p>}
        </CardContent>
      </Card>
    </section>
  );
}
