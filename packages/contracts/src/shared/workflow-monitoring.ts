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
  modelStarted: "MODEL_STARTED",
  modelCompleted: "MODEL_COMPLETED",
  modelFailed: "MODEL_FAILED",
  admitted: "ADMITTED",
  resumed: "RESUMED",
  cancelled: "CANCELLED",
  timedOut: "TIMED_OUT",
  ...WORKFLOW_STATUSES,
} as const;
export const WORKFLOW_FAILURE_REASONS = {
  stepLimit: "STEP_LIMIT",
  callTimeout: "CALL_TIMEOUT",
  taskCancelled: "TASK_CANCELLED",
  unexpectedError: "UNEXPECTED_ERROR",
} as const;
// Delegation metadata is restricted to the two native researcher names.
export const WORKFLOW_DELEGATE_KINDS = {
  repository: "repository-researcher",
  tree: "tree-researcher",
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
  // Optional so a runtime that does not report them yet still renders.
  modelCalls: z.number().int().nonnegative().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  quota: z.number().int().min(1).max(20).optional(),
  queueMs: z.number().int().nonnegative().optional(),
  graphMs: z.number().int().nonnegative().optional(),
  evidenceMs: z.number().int().nonnegative().optional(),
  failureReason: z.enum(WORKFLOW_FAILURE_REASONS).optional(),
  // Older snapshots omit the native delegate identity.
  delegateKind: z.enum(WORKFLOW_DELEGATE_KINDS).optional(),
  events: z
    .array(
      z.strictObject({ kind: z.enum(WORKFLOW_EVENTS), at: z.iso.datetime() }),
    )
    .max(8),
});

// The timeline carries opaque observation identities and no customer payload.
export const WORKFLOW_CHANNELS = {
  agent: "AGENT",
  model: "MODEL",
  tool: "TOOL",
} as const;
export const WORKFLOW_PHASES = {
  request: "REQUEST",
  response: "RESPONSE",
  error: "ERROR",
  waiting: "WAITING",
  interrupted: "INTERRUPTED",
  unknown: "UNKNOWN",
  admitted: "ADMITTED",
  resumed: "RESUMED",
  cancelled: "CANCELLED",
  timedOut: "TIMED_OUT",
} as const;
const sequence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const workflowObservationSchema = z.strictObject({
  id: z.uuid(),
  sequence: sequence.min(1),
  at: z.iso.datetime(),
  channel: z.enum(WORKFLOW_CHANNELS),
  phase: z.enum(WORKFLOW_PHASES),
  nodeId: z.uuid(),
  parentId: z.uuid().nullable(),
  invocationId: z.uuid(),
});
export type WorkflowObservation = z.infer<typeof workflowObservationSchema>;

// Reject disconnected/cyclic trees rather than rendering an invented relationship.
export const workflowSnapshotSchema = z
  .strictObject({
    instanceId: z.uuid(),
    sampledAt: z.iso.datetime(),
    truncated: z.boolean(),
    // Older runtimes still render their tree; packet animation requires an explicit cursor.
    timeline: z
      .strictObject({
        sequence,
        events: z.array(workflowObservationSchema).max(512),
      })
      .refine(({ sequence: latest, events }) =>
        events.every(
          (event, index) =>
            event.sequence === latest - events.length + index + 1,
        ),
      )
      .optional(),
    nodes: z.array(workflowNodeSchema).max(512),
  })
  .refine(({ nodes }) => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    if (byId.size !== nodes.length) return false;
    return nodes.every((node) => {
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
