import { z } from "zod";

// Why: Worker and NestJS must agree on a small, closed set of recovery operations.
// How: Derive types from canonical values and validate each internal request strictly.
// Invariant: Recovery payloads carry ciphertext only; plaintext output and capability remain worker-side.
export const WORKER_RECOVERY_KINDS = {
  capability: "CAPABILITY",
  usage: "USAGE",
  modelResponse: "MODEL_RESPONSE",
  toolCausation: "TOOL_CAUSATION",
} as const;

export const WORKER_RECOVERY_OPERATIONS = {
  put: "PUT",
  replacePending: "REPLACE_PENDING",
  get: "GET",
  list: "LIST",
  delete: "DELETE",
  markTerminal: "MARK_TERMINAL",
  purgeExpired: "PURGE_EXPIRED",
  putCausation: "PUT_CAUSATION",
  findCausation: "FIND_CAUSATION",
} as const;

export const workerRecoveryOperationSchema = z.strictObject({
  operation: z.enum(Object.values(WORKER_RECOVERY_OPERATIONS)),
  kind: z.enum(Object.values(WORKER_RECOVERY_KINDS)),
  admissionId: z.string().min(1).max(200).optional(),
  invocationId: z.string().min(1).max(200).optional(),
  runId: z.string().min(1).max(200).optional(),
  stepId: z.string().min(1).max(300).optional(),
  ciphertext: z.string().min(1).max(1_048_576).optional(),
  expiresAt: z.string().datetime().optional(),
  terminalAck: z.boolean().optional(),
  afterId: z.string().min(1).max(200).optional(),
  toolCallIds: z.array(z.string().min(1).max(200)).max(64).optional(),
  toolCallId: z.string().min(1).max(200).optional(),
  expectedVersion: z.number().int().positive().optional(),
}).superRefine((value, context) => {
  if (value.kind === WORKER_RECOVERY_KINDS.toolCausation &&
      ![WORKER_RECOVERY_OPERATIONS.putCausation, WORKER_RECOVERY_OPERATIONS.findCausation].includes(value.operation as never)) {
    context.addIssue({ code: "custom", message: "Tool causation requires a causation operation" });
  }
  if (value.kind !== WORKER_RECOVERY_KINDS.toolCausation &&
      [WORKER_RECOVERY_OPERATIONS.putCausation, WORKER_RECOVERY_OPERATIONS.findCausation].includes(value.operation as never)) {
    context.addIssue({ code: "custom", message: "Causation operations require tool causation kind" });
  }
  if (value.operation === WORKER_RECOVERY_OPERATIONS.putCausation &&
      (!value.admissionId || !value.invocationId || !value.runId || !value.toolCallIds ||
       value.toolCallIds.length !== new Set(value.toolCallIds).size)) {
    context.addIssue({ code: "custom", message: "Causation write requires unique tool IDs and physical admission binding" });
  }
  if (value.operation === WORKER_RECOVERY_OPERATIONS.findCausation && (!value.runId || !value.toolCallId)) {
    context.addIssue({ code: "custom", message: "Causation lookup requires run and tool ID" });
  }
  if (value.operation === WORKER_RECOVERY_OPERATIONS.replacePending &&
      (value.kind !== WORKER_RECOVERY_KINDS.modelResponse || !value.admissionId ||
       !value.invocationId || !value.runId || !value.stepId || !value.ciphertext || !value.expectedVersion)) {
    context.addIssue({ code: "custom", message: "Pending response replacement requires exact identity, ciphertext and version" });
  }
  if (value.operation === WORKER_RECOVERY_OPERATIONS.put &&
      (!value.admissionId || !value.invocationId || !value.runId || !value.ciphertext || !value.expiresAt ||
        (value.kind === WORKER_RECOVERY_KINDS.modelResponse && !value.stepId))) {
    context.addIssue({ code: "custom", message: "PUT requires admission, invocation, run, ciphertext, expiry and model step when applicable" });
  }
  if (value.operation === WORKER_RECOVERY_OPERATIONS.markTerminal &&
      (value.kind !== WORKER_RECOVERY_KINDS.modelResponse || !value.admissionId)) {
    context.addIssue({ code: "custom", message: "Only an identified model response can become terminal" });
  }
});

export type WorkerRecoveryOperation = z.infer<typeof workerRecoveryOperationSchema>;
