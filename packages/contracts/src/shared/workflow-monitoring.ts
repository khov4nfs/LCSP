import { z } from "zod";

// UI and API share only canonical, content-free execution role/status codes.
export const WORKFLOW_ROLES = {
  nativeRun: "NATIVE_RUN",
  assessmentRun: "ASSESSMENT_RUN",
  discoveryRun: "DISCOVERY_RUN",
  assessmentAgent: "ASSESSMENT_AGENT",
  rulePreparationAgent: "RULE_PREPARATION_AGENT",
  researchAgent: "RESEARCH_AGENT",
  claimAuthor: "CLAIM_AUTHOR",
  generalPurposeAgent: "GENERAL_PURPOSE_AGENT",
} as const;
export const WORKFLOW_STATUSES = {
  running: "RUNNING",
  completed: "COMPLETED",
  failed: "FAILED",
  waiting: "WAITING",
  interrupted: "INTERRUPTED",
  unknown: "UNKNOWN",
} as const;
export const WORKFLOW_EVENTS = {
  started: "STARTED",
  toolStarted: "TOOL_STARTED",
  toolCompleted: "TOOL_COMPLETED",
  toolFailed: "TOOL_FAILED",
  ...WORKFLOW_STATUSES,
} as const;
export const workflowNodeSchema = z.strictObject({
  id: z.uuid(),
  rootId: z.uuid(),
  parentId: z.uuid().nullable(),
  role: z.enum(WORKFLOW_ROLES),
  status: z.enum(WORKFLOW_STATUSES),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  toolCalls: z.number().int().nonnegative(),
  events: z.array(z.strictObject({ kind: z.enum(WORKFLOW_EVENTS), at: z.iso.datetime() })).max(8),
});

// Reject disconnected/cyclic trees rather than rendering an invented relationship.
export const workflowSnapshotSchema = z.strictObject({
  instanceId: z.uuid(),
  sampledAt: z.iso.datetime(),
  truncated: z.boolean(),
  nodes: z.array(workflowNodeSchema).max(512),
}).refine(({ nodes }) => {
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (byId.size !== nodes.length) return false;
  return nodes.every(node => {
    let current = node;
    const seen = new Set<string>();
    while (current.parentId !== null) {
      if (seen.has(current.id)) return false;
      seen.add(current.id);
      const parent = byId.get(current.parentId);
      if (!parent || parent.rootId !== node.rootId) return false;
      current = parent;
    }
    return current.id === node.rootId && current.rootId === current.id;
  });
}, "Invalid execution ancestry");
export const workflowStreamSchema = z.strictObject({
  snapshot: workflowSnapshotSchema.nullable(),
});
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;
export type WorkflowSnapshot = z.infer<typeof workflowSnapshotSchema>;
export type WorkflowStream = z.infer<typeof workflowStreamSchema>;
