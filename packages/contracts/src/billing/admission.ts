import { z } from "zod";
import {
  ADMISSION_FUNDING_PRINCIPALS,
  ADMISSION_STATES,
  BILLING_ROLLOUT_MODES,
  MODEL_USAGE_DEBIT_MODES,
  type AdmissionFundingPrincipal,
  type AdmissionState,
  type BillingRolloutMode,
  type ModelUsageDebitMode,
} from "./usage-settlement.ts";

/**
 * Concurrency guard: each wallet allows up to 3 in-flight billable model calls (AD-07, ADR-028).
 * This limits concurrent model invocations in flight, NOT the number of open assessments.
 */
export const PILOT_MAX_IN_FLIGHT_INVOCATIONS_PER_WALLET = 3;

/**
 * Default admission capability time-to-live before transitioning to EXPIRED if not consumed.
 */
export const DEFAULT_ADMISSION_TTL_SECONDS = 300;

/**
 * Canonical Zod schema for worker admission requests.
 */
export const billableInvocationAdmissionRequestSchema = z.object({
  admissionRequestId: z.string().trim().min(1).max(200),
  logicalOperationId: z.string().trim().min(1).max(200),
  attemptOrdinal: z.number().int().min(1),
  runId: z.string().trim().min(1).max(200),
  assessmentId: z.string().trim().min(1).max(200).optional(),
  preparationRunId: z.string().trim().min(1).max(200).optional(),
  executionLeaseToken: z.string().trim().min(1).max(500).optional(),
  agentRole: z.string().trim().min(1).max(100),
  operationType: z.string().trim().min(1).max(100),
  requestedProvider: z.string().trim().min(1).max(100),
  requestedModel: z.string().trim().min(1).max(200),
  inputTokensUpperBound: z.number().int().nonnegative().optional(),
  outputTokensUpperBound: z.number().int().positive().optional(),
});

export type BillableInvocationAdmissionRequest = z.infer<
  typeof billableInvocationAdmissionRequestSchema
>;

/**
 * Canonical Zod schema for server admission responses.
 */
export const billableInvocationAdmissionResponseSchema = z.object({
  // The server allocates a monotonic ordinal when a replacement execution resumes uncertain work.
  attemptOrdinal: z.number().int().positive().optional(),
  admissionId: z.string().trim().min(1).max(200),
  invocationId: z.string().trim().min(1).max(200),
  admissionRequestId: z.string().trim().min(1).max(200),
  fundingPrincipal: z.nativeEnum(ADMISSION_FUNDING_PRINCIPALS),
  state: z.nativeEnum(ADMISSION_STATES),
  rolloutMode: z.nativeEnum(BILLING_ROLLOUT_MODES),
  debitMode: z.nativeEnum(MODEL_USAGE_DEBIT_MODES),
  resolvedProvider: z.string().trim().min(1).max(100),
  resolvedModel: z.string().trim().min(1).max(200),
  tariffSnapshotId: z.string().trim().min(1).max(200).nullable(),
  tariffAssignmentId: z.string().trim().min(1).max(200).nullable(),
  sponsorshipPolicySnapshotId: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .nullable()
    .optional(),
  appliedMaxOutputTokens: z.number().int().positive(),
  maximumExposureMicrocredits: z.string().regex(/^\d+$/),
  // Invariant (WP8-G04): Initial snapshot is immutable from creation.
  // Legacy historical admissions closed prior to migration return null ("không có snapshot lịch sử"), never fabricated 0.
  initialExposureMicrocredits: z.string().regex(/^\d+$/).nullable().optional(),
  capabilityToken: z.string().trim().min(32).max(128),
  admittedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});

export type BillableInvocationAdmissionResponse = z.infer<
  typeof billableInvocationAdmissionResponseSchema
>;

/**
 * Canonical Zod schema for CAS consumption before worker physical provider dispatch.
 */
export const billableInvocationAdmissionConsumeSchema = z.object({
  admissionId: z.string().trim().min(1).max(200),
  invocationId: z.string().trim().min(1).max(200),
  capabilityToken: z.string().trim().min(32).max(128),
});

export type BillableInvocationAdmissionConsume = z.infer<
  typeof billableInvocationAdmissionConsumeSchema
>;

/**
 * Canonical Zod schema for worker-issued in-flight lease heartbeat / extension requests.
 */
export const billableInvocationHeartbeatRequestSchema = z.object({
  admissionId: z.string().trim().min(1).max(200),
  invocationId: z.string().trim().min(1).max(200),
  capabilityToken: z.string().trim().min(32).max(128),
  extensionSeconds: z.number().int().positive().max(3600).optional(),
});

export type BillableInvocationHeartbeatRequest = z.infer<
  typeof billableInvocationHeartbeatRequestSchema
>;
