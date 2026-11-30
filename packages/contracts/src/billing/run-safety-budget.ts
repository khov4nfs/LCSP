import { z } from "zod";

// Why: Run safety ceilings and financial admission have different authorities.
// How: Keep one closed internal operation contract for the server-owned run journal.
// Invariant: No operation may silently create an unbounded budget or alter a pinned fingerprint.
export const RUN_SAFETY_OPERATIONS = {
  init: "INIT",
  admit: "ADMIT",
  transition: "TRANSITION",
  settle: "SETTLE",
  cancel: "CANCEL",
  snapshot: "SNAPSHOT",
} as const;

export const RUN_SAFETY_ATTEMPT_STATES = {
  admitted: "ADMITTED",
  inFlight: "IN_FLIGHT",
  settled: "SETTLED",
  outcomeUnknown: "OUTCOME_UNKNOWN",
  denied: "DENIED",
} as const;

export const RUN_SAFETY_RUN_STATES = {
  bounded: "BOUNDED",
  stopped: "STOPPED",
} as const;

export const RUN_SAFETY_FINANCIAL_ENFORCEMENT = {
  disabled: "DISABLED",
} as const;

export const RUN_SAFETY_ERROR_CODES = {
  budgetChanged: "RUN_SAFETY_BUDGET_CHANGED",
  attemptIdentity: "RUN_SAFETY_ATTEMPT_IDENTITY",
  policyUnverified: "RUN_SAFETY_POLICY_UNVERIFIED",
  budgetExpired: "RUN_SAFETY_BUDGET_EXPIRED",
  callLimit: "RUN_SAFETY_CALL_LIMIT",
  inputLimit: "RUN_SAFETY_INPUT_LIMIT",
  outputLimit: "RUN_SAFETY_OUTPUT_LIMIT",
  tokenLimit: "RUN_SAFETY_TOKEN_LIMIT",
  providerBoundBreach: "RUN_SAFETY_PROVIDER_BOUND_BREACH",
  conflictingSettlement: "RUN_SAFETY_CONFLICTING_SETTLEMENT",
  legacyStateRequiresReconciliation: "RUN_SAFETY_LEGACY_STATE_REQUIRES_RECONCILIATION",
} as const;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const boundedNumber = z.number().int().nonnegative().max(1_000_000_000_000);
const positiveNumber = boundedNumber.positive();

export const runSafetyPolicySchema = z.strictObject({
  route_id: z.string().min(1).max(100),
  route_fingerprint: digest,
  credential_fingerprint: digest,
  endpoint_fingerprint: digest,
  sdk_fingerprint: digest,
  provider: z.string().min(1).max(40),
  protocol: z.enum(["anthropic", "openai", "google_genai"]),
  model: z.string().min(1).max(200),
  valid_from: positiveNumber,
  expires_at: positiveNumber,
  input_upper_bound: positiveNumber,
  output_upper_bound: positiveNumber,
});

export const runSafetyBudgetSchema = z.strictObject({
  schema_version: z.literal(3),
  run_id: z.string().min(1).max(200),
  candidate_sha: z.string().regex(/^[a-f0-9]{40}$/),
  model_routes_sha256: digest,
  credential_salt: digest,
  valid_from: positiveNumber,
  expires_at: positiveNumber.nullable(),
  maximum_calls: boundedNumber.nullable(),
  maximum_input_tokens: boundedNumber.nullable(),
  maximum_output_tokens: boundedNumber.nullable(),
  maximum_total_tokens: boundedNumber.nullable(),
  policies: z.array(runSafetyPolicySchema).min(1).max(100),
});

export const runSafetyOperationSchema = z.strictObject({
  operation: z.enum(Object.values(RUN_SAFETY_OPERATIONS)),
  runId: z.string().min(1).max(200),
  budgetFingerprint: digest.optional(),
  budget: runSafetyBudgetSchema.optional(),
  attemptId: z.string().min(1).max(200).optional(),
  identity: z.record(z.string(), z.string()).optional(),
  reason: z.string().min(1).max(100).nullable().optional(),
  state: z.enum([RUN_SAFETY_ATTEMPT_STATES.inFlight, RUN_SAFETY_ATTEMPT_STATES.outcomeUnknown]).optional(),
  usage: z.record(z.string(), z.union([boundedNumber, z.string().max(20).regex(/^\d+$/)])).nullable().optional(),
}).superRefine((value, context) => {
  if (value.operation === RUN_SAFETY_OPERATIONS.init &&
      (!value.budget || !value.budgetFingerprint || value.budget.run_id !== value.runId)) {
    context.addIssue({ code: "custom", message: "INIT requires a matching budget" });
  }
  if ([RUN_SAFETY_OPERATIONS.admit, RUN_SAFETY_OPERATIONS.transition,
       RUN_SAFETY_OPERATIONS.settle, RUN_SAFETY_OPERATIONS.cancel].includes(value.operation as never) && (!value.attemptId || !value.budgetFingerprint)) {
    context.addIssue({ code: "custom", message: "Attempt operation requires attemptId" });
  }
  if (value.operation === RUN_SAFETY_OPERATIONS.admit && !value.identity) {
    context.addIssue({ code: "custom", message: "ADMIT requires route identity" });
  }
  if (value.operation === RUN_SAFETY_OPERATIONS.transition && !value.state) {
    context.addIssue({ code: "custom", message: "TRANSITION requires state" });
  }
});

export type RunSafetyOperation = z.infer<typeof runSafetyOperationSchema>;
