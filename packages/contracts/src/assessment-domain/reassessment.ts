import { z } from "zod";
import { codeImpactSchema } from "./code-impact.ts";
import { ASSESSMENT_FACT_KINDS } from "./constants.ts";
import { legalImpactSchema } from "./reassessment-legal-impact.ts";
import { RULE_AUDIT_SCOPE_MODES, ruleIdentitySchema } from "./rule-audits.ts";
import {
  ASSESSMENT_REPOSITORY_LIMITS,
  repositorySetDigestSchema,
} from "./repository-set.ts";

/** How the customer picks the repository revision of a reassessment. */
export const REASSESSMENT_SELECTOR_TYPES = {
  SAME_COMMIT: "SAME_COMMIT",
  BRANCH: "BRANCH",
  COMMIT: "COMMIT",
  REF: "REF",
} as const;
export type ReassessmentSelectorType =
  (typeof REASSESSMENT_SELECTOR_TYPES)[keyof typeof REASSESSMENT_SELECTOR_TYPES];

/** How the customer picks the legal basis (Rule Set version) of a reassessment. */
export const REASSESSMENT_LEGAL_VERSION_TYPES = {
  SAME_RULE_SET: "SAME_RULE_SET",
  LATEST_APPROVED: "LATEST_APPROVED",
  SPECIFIC_RULE_SET: "SPECIFIC_RULE_SET",
} as const;
export type ReassessmentLegalVersionType =
  (typeof REASSESSMENT_LEGAL_VERSION_TYPES)[keyof typeof REASSESSMENT_LEGAL_VERSION_TYPES];

export const REASSESSMENT_SCOPE_TYPES = {
  PREVIOUS_SELECTED_RULES: "PREVIOUS_SELECTED_RULES",
  FULL_CATALOG: "FULL_CATALOG",
  CUSTOM: "CUSTOM",
} as const;
export type ReassessmentScopeType =
  (typeof REASSESSMENT_SCOPE_TYPES)[keyof typeof REASSESSMENT_SCOPE_TYPES];

export const REASSESSMENT_BUSINESS_CONTEXT_MODES = {
  COLLECT_AGAIN: "COLLECT_AGAIN",
  CONFIRM_PREVIOUS: "CONFIRM_PREVIOUS",
} as const;
export type ReassessmentBusinessContextMode =
  (typeof REASSESSMENT_BUSINESS_CONTEXT_MODES)[keyof typeof REASSESSMENT_BUSINESS_CONTEXT_MODES];

// FULL remains valid for historical plans. INCREMENTAL permits reuse only with a frozen legal impact.
export const REASSESSMENT_EXECUTION_MODES = {
  FULL: "FULL",
  INCREMENTAL: "INCREMENTAL",
} as const;
export type ReassessmentExecutionMode =
  (typeof REASSESSMENT_EXECUTION_MODES)[keyof typeof REASSESSMENT_EXECUTION_MODES];

// A newly published rule is visible by default and needs explicit scope to execute.
export const REASSESSMENT_NEW_RULE_SCOPES = {
  NOTIFY_ONLY: "NOTIFY_ONLY",
  INCLUDE: "INCLUDE",
} as const;
export type ReassessmentNewRuleScope =
  (typeof REASSESSMENT_NEW_RULE_SCOPES)[keyof typeof REASSESSMENT_NEW_RULE_SCOPES];

export const REASSESSMENT_TRIGGER_TYPES = {
  MANUAL_RERUN: "MANUAL_RERUN",
  MANUAL_CODE_REASSESSMENT: "MANUAL_CODE_REASSESSMENT",
  MANUAL_LEGAL_REASSESSMENT: "MANUAL_LEGAL_REASSESSMENT",
  MANUAL_CODE_AND_LEGAL_REASSESSMENT: "MANUAL_CODE_AND_LEGAL_REASSESSMENT",
  /** Started by continuous monitoring (proposed by the system, approved by policy or by the customer). */
  MONITORED_CODE_REASSESSMENT: "MONITORED_CODE_REASSESSMENT",
  MONITORED_LEGAL_REASSESSMENT: "MONITORED_LEGAL_REASSESSMENT",
  MONITORED_CODE_AND_LEGAL_REASSESSMENT:
    "MONITORED_CODE_AND_LEGAL_REASSESSMENT",
} as const;
export type ReassessmentTriggerType =
  (typeof REASSESSMENT_TRIGGER_TYPES)[keyof typeof REASSESSMENT_TRIGGER_TYPES];

export const REASSESSMENT_STATUSES = {
  PREPARING: "PREPARING",
  READY_FOR_AUDIT: "READY_FOR_AUDIT",
  AUDIT_SUBMITTED: "AUDIT_SUBMITTED",
  FAILED: "FAILED",
} as const;
export type ReassessmentStatus =
  (typeof REASSESSMENT_STATUSES)[keyof typeof REASSESSMENT_STATUSES];

export const REASSESSMENT_PLAN_STATUSES = {
  OPEN: "OPEN",
  CONSUMED: "CONSUMED",
  EXPIRED: "EXPIRED",
} as const;
export type ReassessmentPlanStatus =
  (typeof REASSESSMENT_PLAN_STATUSES)[keyof typeof REASSESSMENT_PLAN_STATUSES];

/** Why a Rule Set is being admitted; historical states are only admissible for the non-CURRENT purposes. */
export const RULE_SET_ADMISSION_PURPOSES = {
  CURRENT_ASSESSMENT: "CURRENT_ASSESSMENT",
  HISTORICAL_REPLAY: "HISTORICAL_REPLAY",
  CODE_REASSESSMENT: "CODE_REASSESSMENT",
  LEGAL_REASSESSMENT: "LEGAL_REASSESSMENT",
} as const;
export type RuleSetAdmissionPurpose =
  (typeof RULE_SET_ADMISSION_PURPOSES)[keyof typeof RULE_SET_ADMISSION_PURPOSES];

export const RULE_SET_REJECTION_REASONS = {
  NOT_FOUND: "NOT_FOUND",
  NOT_PASSED: "NOT_PASSED",
  NOT_ACTIVATED: "NOT_ACTIVATED",
  EMPTY_CATALOG: "EMPTY_CATALOG",
  STATE_NOT_ALLOWED_FOR_PURPOSE: "STATE_NOT_ALLOWED_FOR_PURPOSE",
  ORIGINAL_SOURCE_MISSING: "ORIGINAL_SOURCE_MISSING",
  SELECTED_MANIFEST_INVALID: "SELECTED_MANIFEST_INVALID",
} as const;
export type RuleSetRejectionReason =
  (typeof RULE_SET_REJECTION_REASONS)[keyof typeof RULE_SET_REJECTION_REASONS];

export const REASSESSMENT_RULE_MAPPING_STATES = {
  MAPPED_SAME_VERSION: "MAPPED_SAME_VERSION",
  MAPPED_VERSION_CHANGED: "MAPPED_VERSION_CHANGED",
  UNMAPPED: "UNMAPPED",
} as const;
export type ReassessmentRuleMappingState =
  (typeof REASSESSMENT_RULE_MAPPING_STATES)[keyof typeof REASSESSMENT_RULE_MAPPING_STATES];

/** Problem-envelope codes of the reassessment API. */
export const REASSESSMENT_ERROR_CODES = {
  BASE_NOT_ELIGIBLE: "REASSESSMENT_BASE_NOT_ELIGIBLE",
  REPOSITORY_ACCESS_LOST: "REASSESSMENT_REPOSITORY_ACCESS_LOST",
  REVISION_NOT_RESOLVABLE: "REASSESSMENT_REVISION_NOT_RESOLVABLE",
  RULE_SET_NOT_ADMITTED: "REASSESSMENT_RULE_SET_NOT_ADMITTED",
  PLAN_NOT_FOUND: "REASSESSMENT_PLAN_NOT_FOUND",
  PLAN_DIGEST_MISMATCH: "REASSESSMENT_PLAN_DIGEST_MISMATCH",
  PLAN_EXPIRED: "REASSESSMENT_PLAN_EXPIRED",
  UNMAPPED_RULES_NOT_ACKNOWLEDGED:
    "REASSESSMENT_UNMAPPED_RULES_NOT_ACKNOWLEDGED",
  // Review exclusions require acknowledgement, and changed legal projections require a fresh preview.
  REVIEW_RULES_NOT_ACKNOWLEDGED: "REASSESSMENT_REVIEW_RULES_NOT_ACKNOWLEDGED",
  LEGAL_PROJECTION_CHANGED: "REASSESSMENT_LEGAL_PROJECTION_CHANGED",
  CODE_PROJECTION_CHANGED: "REASSESSMENT_CODE_PROJECTION_CHANGED",
  IDEMPOTENCY_CONFLICT: "REASSESSMENT_IDEMPOTENCY_CONFLICT",
} as const;
export type ReassessmentErrorCode =
  (typeof REASSESSMENT_ERROR_CODES)[keyof typeof REASSESSMENT_ERROR_CODES];

/** A short sha or a symbolic name is never an executable commit. */
const FULL_COMMIT_SHA = /^[0-9a-f]{40,64}$/iu;
const commitShaSchema = z.string().regex(FULL_COMMIT_SHA);

export const reassessmentSelectorSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal(REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT) }),
  z.strictObject({
    type: z.literal(REASSESSMENT_SELECTOR_TYPES.BRANCH),
    branch: z.string().trim().min(1).max(255),
  }),
  z.strictObject({
    type: z.literal(REASSESSMENT_SELECTOR_TYPES.COMMIT),
    commitSha: commitShaSchema,
  }),
  z.strictObject({
    type: z.literal(REASSESSMENT_SELECTOR_TYPES.REF),
    ref: z.string().trim().min(1).max(255),
  }),
]);
export type ReassessmentSelector = z.infer<typeof reassessmentSelectorSchema>;

/** `latest` is only a request intent; the backend resolves it to a concrete id before the customer confirms. */
export const reassessmentLegalVersionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal(REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET),
  }),
  z.strictObject({
    type: z.literal(REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED),
  }),
  z.strictObject({
    type: z.literal(REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET),
    ruleSetVersionId: z.uuid(),
  }),
]);
export type ReassessmentLegalVersion = z.infer<
  typeof reassessmentLegalVersionSchema
>;

/** Rules are exact identities (id + version): the audit-submit contract has no id-only form. */
export const reassessmentScopeSchema = z
  .strictObject({
    type: z.enum(REASSESSMENT_SCOPE_TYPES),
    rules: z.array(ruleIdentitySchema).max(10000).default([]),
  })
  .superRefine((scope, context) => {
    const custom = scope.type === REASSESSMENT_SCOPE_TYPES.CUSTOM;
    if (custom && scope.rules.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["rules"],
        message: "CUSTOM_SCOPE_REQUIRES_RULES",
      });
    }
    if (!custom && scope.rules.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["rules"],
        message: "RULES_ONLY_FOR_CUSTOM_SCOPE",
      });
    }
  });
export type ReassessmentScope = z.infer<typeof reassessmentScopeSchema>;

export const reassessmentPreviewRequestSchema = z
  .strictObject({
    repositories: z
      .array(
        z.strictObject({
          baseRepositorySnapshotId: z.string().min(1),
          selector: reassessmentSelectorSchema,
        }),
      )
      .min(1)
      .max(ASSESSMENT_REPOSITORY_LIMITS.maxRepositories),
    legalVersion: reassessmentLegalVersionSchema,
    scope: reassessmentScopeSchema,
    businessContextMode: z.enum(REASSESSMENT_BUSINESS_CONTEXT_MODES),
    executionMode: z.enum(REASSESSMENT_EXECUTION_MODES),
    newRuleScope: z
      .enum(REASSESSMENT_NEW_RULE_SCOPES)
      .default(REASSESSMENT_NEW_RULE_SCOPES.NOTIFY_ONLY)
      .optional(),
  })
  .superRefine((request, context) => {
    const ids = request.repositories.map(
      (entry) => entry.baseRepositorySnapshotId,
    );
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        path: ["repositories"],
        message: "DUPLICATE_BASE_SNAPSHOT",
      });
    }
  });
export type ReassessmentPreviewRequest = z.infer<
  typeof reassessmentPreviewRequestSchema
>;

/**
 * When the audit of a new reassessment starts. IMMEDIATE keeps the original behavior (confirm
 * submits the audit at once). DEFERRED carries over every still-valid result and leaves the
 * affected rules to be run when the customer chooses; credits are checked at that moment.
 */
export const REASSESSMENT_RUN_TIMINGS = {
  IMMEDIATE: "IMMEDIATE",
  DEFERRED: "DEFERRED",
} as const;
export type ReassessmentRunTiming =
  (typeof REASSESSMENT_RUN_TIMINGS)[keyof typeof REASSESSMENT_RUN_TIMINGS];

export const reassessmentConfirmRequestSchema = z.strictObject({
  planId: z.uuid(),
  planDigest: repositorySetDigestSchema,
  idempotencyKey: z.uuid(),
  // Omitted by older clients or internal callers, which keep the immediate-run behavior.
  runTiming: z
    .enum(REASSESSMENT_RUN_TIMINGS)
    .default(REASSESSMENT_RUN_TIMINGS.IMMEDIATE)
    .optional(),
  /** Unmapped rules must be named here before the customer can start; they are never dropped silently. */
  acknowledgedUnmappedRuleIds: z
    .array(z.string().min(1))
    .max(10000)
    .default([]),
  // Older clients can omit this field when the plan does not exclude any review rules.
  acknowledgedReviewRuleIds: z
    .array(z.string().min(1))
    .max(10000)
    .default([])
    .optional(),
});
export type ReassessmentConfirmRequest = z.infer<
  typeof reassessmentConfirmRequestSchema
>;

/** Upper bound of earlier business answers offered for re-confirmation, so a plan stays reviewable. */
export const MAX_REASSESSMENT_CONTEXT_CANDIDATES = 100;

/**
 * An earlier business-context answer offered for re-confirmation. It is a hint with provenance only: it is
 * never an accepted fact of the new assessment until the customer answers again there.
 */
export const reassessmentContextCandidateSchema = z.strictObject({
  baseFactId: z.uuid(),
  kind: z.enum(ASSESSMENT_FACT_KINDS),
  statement: z.string().min(1).max(20000),
  /** Use case and question of the interview answer that produced the fact, when it came from one. */
  useCaseId: z.string().min(1).nullable(),
  question: z.string().min(1).nullable(),
});
export type ReassessmentContextCandidate = z.infer<
  typeof reassessmentContextCandidateSchema
>;

export const reassessmentContextCandidateViewSchema =
  reassessmentContextCandidateSchema.extend({ candidateId: z.uuid() });
export type ReassessmentContextCandidateView = z.infer<
  typeof reassessmentContextCandidateViewSchema
>;

/** The resolved, immutable content a customer confirms. The plan digest covers exactly this object. */
export const reassessmentPlanPayloadSchema = z
  .strictObject({
    baseAssessmentId: z.uuid(),
    triggerType: z.enum(REASSESSMENT_TRIGGER_TYPES),
    executionMode: z.enum(REASSESSMENT_EXECUTION_MODES),
    purpose: z.enum(RULE_SET_ADMISSION_PURPOSES),
    businessContextMode: z.enum(REASSESSMENT_BUSINESS_CONTEXT_MODES),
    repositories: z
      .array(
        z.strictObject({
          baseRepositorySnapshotId: z.string().min(1),
          repositoryKey: z.string().min(1),
          repositoryId: z.string().min(1),
          repositoryFullName: z.string().min(1),
          sourcePathPrefix: z.string().nullable(),
          selectorType: z.enum(REASSESSMENT_SELECTOR_TYPES),
          /** Branch, ref or commit text the customer asked for; kept as snapshot provenance. */
          requestedRevision: z.string().min(1),
          previousCommit: commitShaSchema,
          targetCommit: commitShaSchema,
          changed: z.boolean(),
        }),
      )
      .min(1)
      .max(ASSESSMENT_REPOSITORY_LIMITS.maxRepositories),
    ruleSetVersionId: z.uuid(),
    ruleSetDigest: z.string().min(1),
    legalSourceVersionId: z.string().min(1),
    /** True when the target Rule Set is no longer ACTIVE: the report must say it is not the current legal position. */
    historicalLegalBasis: z.boolean(),
    legalEvaluationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
    scopeMode: z.enum(RULE_AUDIT_SCOPE_MODES),
    selectedRules: z.array(ruleIdentitySchema),
    unmappedRules: z.array(ruleIdentitySchema),
    versionChangedRuleCount: z.number().int().nonnegative(),
    // Omission on historical FULL plans preserves their original signed payload.
    legalImpact: legalImpactSchema.optional(),
    // Part of the digested payload, so a changed code projection invalidates the confirmed plan.
    codeImpact: codeImpactSchema.optional(),
    /** Earlier answers to re-confirm (CONFIRM_PREVIOUS only); empty when business facts are collected again. */
    contextCandidates: z
      .array(reassessmentContextCandidateSchema)
      .max(MAX_REASSESSMENT_CONTEXT_CANDIDATES)
      .default([]),
  })
  .refine(
    (plan) =>
      plan.executionMode !== REASSESSMENT_EXECUTION_MODES.INCREMENTAL ||
      plan.legalImpact !== undefined,
    { path: ["legalImpact"], message: "INCREMENTAL_REQUIRES_LEGAL_IMPACT" },
  );
export type ReassessmentPlanPayload = z.infer<
  typeof reassessmentPlanPayloadSchema
>;

export const reassessmentPreviewResponseSchema = z.strictObject({
  planId: z.uuid(),
  planDigest: repositorySetDigestSchema,
  expiresAt: z.iso.datetime(),
  plan: reassessmentPlanPayloadSchema,
  selectedRuleCount: z.number().int().nonnegative(),
  estimatedRulesToExecute: z.number().int().nonnegative(),
  // The final estimate is subject to rebinding and the decision integrity gate.
  reuseEstimateProvisional: z.boolean().optional(),
});
export type ReassessmentPreviewResponse = z.infer<
  typeof reassessmentPreviewResponseSchema
>;

/** Result of confirming a plan: the new assessment and how far its audit start got. */
export const reassessmentOutcomeSchema = z.strictObject({
  reassessmentId: z.uuid(),
  targetAssessmentId: z.string().min(1),
  status: z.enum(REASSESSMENT_STATUSES),
  failureCode: z.string().nullable(),
});
export type ReassessmentOutcomeDto = z.infer<typeof reassessmentOutcomeSchema>;

/** One lineage edge between a base assessment and an assessment created from it. */
export const reassessmentLineageEntrySchema = z.strictObject({
  reassessmentId: z.uuid(),
  baseAssessmentId: z.string().min(1),
  targetAssessmentId: z.string().nullable(),
  status: z.enum(REASSESSMENT_STATUSES),
  triggerType: z.enum(REASSESSMENT_TRIGGER_TYPES),
  baseRuleSetVersionId: z.string().min(1),
  targetRuleSetVersionId: z.string().min(1),
  /** True when the target used a no-longer-current Rule Set: its report is not the current legal position. */
  historicalLegalBasis: z.boolean(),
  /** True when the customer chose to carry over valid results and run affected rules later. */
  deferAudit: z.boolean().optional(),
  legalEvaluationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  createdAt: z.iso.datetime(),
  repositories: z.array(
    z.strictObject({
      repositoryKey: z.string().min(1),
      selectorType: z.enum(REASSESSMENT_SELECTOR_TYPES),
      previousCommit: commitShaSchema,
      targetCommit: commitShaSchema,
      changed: z.boolean(),
    }),
  ),
});
export type ReassessmentLineageEntry = z.infer<
  typeof reassessmentLineageEntrySchema
>;

/** How many superseded Rule Sets a customer can pick from when choosing a historical legal basis. */
export const MAX_REASSESSMENT_HISTORICAL_RULE_SETS = 20;

/**
 * Everything the create-reassessment screen needs in one read: what the base used, what can be chosen, and
 * which rules the customer can pick from. All choices are already admitted, so the form never offers one the
 * preview would reject for policy reasons.
 */
export const reassessmentOptionsSchema = z.strictObject({
  assessmentName: z.string().min(1),
  repositories: z
    .array(
      z.strictObject({
        baseRepositorySnapshotId: z.string().min(1),
        repositoryKey: z.string().min(1),
        repositoryFullName: z.string().min(1),
        sourcePathPrefix: z.string().nullable(),
        commit: commitShaSchema,
        /** Branch the base snapshot was taken from, when it was chosen by branch. */
        branch: z.string().nullable(),
      }),
    )
    .min(1),
  baseRuleSet: z.strictObject({ id: z.uuid(), version: z.string().min(1) }),
  /** The Rule Set that is current and admitted now; null when none is available. */
  currentRuleSet: z
    .strictObject({ id: z.uuid(), version: z.string().min(1) })
    .nullable(),
  historicalRuleSets: z
    .array(
      z.strictObject({
        id: z.uuid(),
        version: z.string().min(1),
        activatedAt: z.iso.datetime().nullable(),
        supersededAt: z.iso.datetime().nullable(),
      }),
    )
    .max(MAX_REASSESSMENT_HISTORICAL_RULE_SETS),
  /** The base Rule Set's catalog, for choosing rules again. */
  rules: z.array(
    z.strictObject({
      assessmentRuleId: z.string().min(1),
      assessmentRuleVersion: z.string().min(1),
      concept: z.string(),
    }),
  ),
  previousSelectedRuleIds: z.array(z.string().min(1)),
});
export type ReassessmentOptions = z.infer<typeof reassessmentOptionsSchema>;
