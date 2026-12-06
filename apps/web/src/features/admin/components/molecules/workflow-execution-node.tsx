"use client";

import type { WorkflowNode } from "@lcsp/contracts/shared";
import { WORKFLOW_STATUSES } from "@lcsp/contracts/shared";
import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";

export const workflowLabel = (key: string) => resolveAppMessage(("pages.admin.workflowMonitoring." + key) as MessageKey);

const statusStyles = {
  [WORKFLOW_STATUSES.running]: "border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-300",
  [WORKFLOW_STATUSES.completed]: "border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  [WORKFLOW_STATUSES.failed]: "border-red-500 bg-red-500/10 text-red-700 dark:text-red-300",
  [WORKFLOW_STATUSES.waiting]: "border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  [WORKFLOW_STATUSES.interrupted]: "border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  [WORKFLOW_STATUSES.unknown]: "border-muted-foreground/50 bg-muted text-muted-foreground",
};

type NodeProps = {
  node: WorkflowNode;
  ordinal: number;
  sampledAt: string;
  selectedId: string | null;
  childrenByParent: ReadonlyMap<string, WorkflowNode[]>;
  onSelect: (id: string) => void;
};

// Only actual observed invocations become cards. CSS connectors express parent-child
// lineage, not an assumed sequential workflow or a configured but unexecuted phase.
export function WorkflowExecutionNode({ node, ordinal, sampledAt, selectedId, childrenByParent, onSelect }: NodeProps) {
  const children = childrenByParent.get(node.id) ?? [];
  const duration = Math.max(0, Math.floor((Date.parse(node.endedAt ?? sampledAt) - Date.parse(node.startedAt)) / 1000));
  const running = node.status === WORKFLOW_STATUSES.running;
  return (
    <div className="relative flex shrink-0 flex-col items-center pt-4 before:absolute before:top-0 before:h-4 before:w-px before:bg-border">
      <button
        type="button"
        aria-pressed={selectedId === node.id}
        onClick={() => onSelect(node.id)}
        className={`relative w-48 rounded-lg border p-3 text-left shadow-sm transition-colors ${statusStyles[node.status]} ${selectedId === node.id ? "ring-2 ring-ring ring-offset-2" : ""}`}
      >
        <div className="flex items-start justify-between gap-2">
          <span className="text-sm font-semibold">{workflowLabel(node.role)} #{ordinal}</span>
          {running && <span className="mt-1 size-2 shrink-0 animate-pulse rounded-full bg-blue-500" aria-hidden="true" />}
        </div>
        <div className="mt-2 text-xs font-medium">{workflowLabel(node.status)}</div>
        <div className="mt-1 flex justify-between gap-1 text-xs tabular-nums">
          <span>{duration}s</span><span>{children.length} {workflowLabel("children")}</span>
        </div>
      </button>
      {children.length > 0 && (
        <>
          <div className="h-4 w-px bg-border" aria-hidden="true" />
          <div className="relative flex items-start justify-center gap-4">
            {children.map((child, index) => (
              <div key={child.id} className="relative flex flex-col items-center">
                {children.length > 1 && <>
                  {index > 0 && <div className="absolute left-[-8px] right-1/2 top-0 h-px bg-border" aria-hidden="true" />}
                  {index < children.length - 1 && <div className="absolute left-1/2 right-[-8px] top-0 h-px bg-border" aria-hidden="true" />}
                </>}
                <WorkflowExecutionNode node={child} ordinal={index + 1} sampledAt={sampledAt} selectedId={selectedId} childrenByParent={childrenByParent} onSelect={onSelect} />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
