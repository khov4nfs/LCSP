import { z } from "zod";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  COMPLIANCE_MONITORING_LIMITS,
} from "./constants.ts";

/** Monthly spend limit and concurrency of the reassessments a monitor may start on its own. */
export const budgetPolicySchema = z.strictObject({
  monthlyCreditCap: z.number().int().positive(),
  maxConcurrentReassessments: z.number().int().min(1).max(5).default(1),
});
export type BudgetPolicy = z.infer<typeof budgetPolicySchema>;

/** Which legal changes a monitor reacts to. */
export const legalScopePolicySchema = z.strictObject({
  trackRuleSetActivation: z.boolean(),
  trackEffectDates: z.boolean(),
});
export type LegalScopePolicy = z.infer<typeof legalScopePolicySchema>;

export const DEFAULT_LEGAL_SCOPE_POLICY: LegalScopePolicy = {
  trackRuleSetActivation: true,
  trackEffectDates: true,
};

const repositoryKeySchema = z
  .string()
  .min(1)
  .max(COMPLIANCE_MONITORING_LIMITS.maxRepositoryKeyLength);
const branchSchema = z
  .string()
  .trim()
  .min(1)
  .max(COMPLIANCE_MONITORING_LIMITS.maxBranchLength);

/** One baseline repository the caller chooses to monitor, optionally on a specific branch. */
export const complianceMonitorRepositorySelectionSchema = z.strictObject({
  repositoryKey: repositoryKeySchema,
  /** Defaults to the branch the baseline snapshot was pinned from; never the repository default branch. */
  branch: branchSchema.optional(),
});
export type ComplianceMonitorRepositorySelection = z.infer<
  typeof complianceMonitorRepositorySelectionSchema
>;

export const createComplianceMonitorRequestSchema = z.strictObject({
  baselineAssessmentId: z.uuid(),
  /** A subset of the baseline's repositories; omitted means every baseline repository. */
  repositories: z
    .array(complianceMonitorRepositorySelectionSchema)
    .min(1)
    .max(50)
    .optional(),
  executionPolicy: z
    .enum(COMPLIANCE_EXECUTION_POLICIES)
    .default(COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY),
  /** Explicit opt-in the server timestamps; required whenever the policy is AUTO_REASSESS. */
  consentToAutoReassess: z.boolean().optional(),
  budgetPolicy: budgetPolicySchema.nullish(),
  legalScopePolicy: legalScopePolicySchema.optional(),
  monitorGitChanges: z.boolean().default(true),
  monitorLegalChanges: z.boolean().default(true),
});
/** What a client sends (defaults optional). */
export type CreateComplianceMonitorRequest = z.input<
  typeof createComplianceMonitorRequestSchema
>;
/** The validated request with defaults applied; what handlers receive. */
export type CreateComplianceMonitorInput = z.output<
  typeof createComplianceMonitorRequestSchema
>;

export const updateComplianceMonitorRequestSchema = z
  .strictObject({
    /** The `updatedAt` the client last read; a different stored value means a lost-update conflict. */
    updatedAt: z.iso.datetime({ offset: true }),
    executionPolicy: z.enum(COMPLIANCE_EXECUTION_POLICIES).optional(),
    consentToAutoReassess: z.boolean().optional(),
    budgetPolicy: budgetPolicySchema.nullable().optional(),
    legalScopePolicy: legalScopePolicySchema.optional(),
    monitorGitChanges: z.boolean().optional(),
    monitorLegalChanges: z.boolean().optional(),
  })
  .refine(
    (value) =>
      Object.keys(value).some(
        (key) =>
          key !== "updatedAt" && value[key as keyof typeof value] !== undefined,
      ),
    { message: "At least one field to change is required." },
  );
export type UpdateComplianceMonitorRequest = z.infer<
  typeof updateComplianceMonitorRequestSchema
>;

export const complianceMonitorListQuerySchema = z.strictObject({
  baselineAssessmentId: z.uuid().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(COMPLIANCE_MONITORING_LIMITS.maxPageSize)
    .default(COMPLIANCE_MONITORING_LIMITS.defaultPageSize),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ComplianceMonitorListQuery = z.infer<
  typeof complianceMonitorListQuerySchema
>;

export const complianceChangeEventListQuerySchema = z.strictObject({
  state: z.enum(COMPLIANCE_CHANGE_EVENT_STATES).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(COMPLIANCE_MONITORING_LIMITS.maxPageSize)
    .default(COMPLIANCE_MONITORING_LIMITS.defaultPageSize),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ComplianceChangeEventListQuery = z.infer<
  typeof complianceChangeEventListQuerySchema
>;

export const complianceMonitorRepositorySchema = z.strictObject({
  repositoryKey: z.string(),
  repositoryFullName: z.string(),
  branch: z.string(),
  baselineCommit: z.string(),
  lastObservedCommit: z.string().nullable(),
  lastObservedAt: z.iso.datetime({ offset: true }).nullable(),
  state: z.enum(COMPLIANCE_MONITOR_REPOSITORY_STATES),
});
export type ComplianceMonitorRepository = z.infer<
  typeof complianceMonitorRepositorySchema
>;

/** `CURRENT` is "no material change observed within the monitored scope", never a compliance verdict. */
export const complianceFreshnessSchema = z.strictObject({
  status: z.enum(COMPLIANCE_FRESHNESS_STATUSES),
  reasons: z.array(z.string()),
  evaluatedAt: z.iso.datetime({ offset: true }),
});
export type ComplianceFreshness = z.infer<typeof complianceFreshnessSchema>;

export const complianceMonitorSchema = z.strictObject({
  id: z.uuid(),
  baselineAssessmentId: z.string(),
  executionPolicy: z.enum(COMPLIANCE_EXECUTION_POLICIES),
  enabled: z.boolean(),
  monitorGitChanges: z.boolean(),
  monitorLegalChanges: z.boolean(),
  budgetPolicy: budgetPolicySchema.nullable(),
  legalScopePolicy: legalScopePolicySchema,
  autoReassessConsentedAt: z.iso.datetime({ offset: true }).nullable(),
  pausedReason: z.enum(COMPLIANCE_MONITOR_PAUSE_REASONS).nullable(),
  freshness: complianceFreshnessSchema,
  repositories: z.array(complianceMonitorRepositorySchema),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type ComplianceMonitor = z.infer<typeof complianceMonitorSchema>;

export const complianceMonitorListSchema = z.strictObject({
  items: z.array(complianceMonitorSchema),
  total: z.number().int().min(0),
  limit: z.number().int().min(1),
  offset: z.number().int().min(0),
});
export type ComplianceMonitorList = z.infer<typeof complianceMonitorListSchema>;

export const complianceChangeEventSchema = z.strictObject({
  id: z.uuid(),
  monitorId: z.uuid(),
  kind: z.enum(COMPLIANCE_CHANGE_EVENT_KINDS),
  state: z.enum(COMPLIANCE_CHANGE_EVENT_STATES),
  /** Observed commit pairs, rule-set pair or document references; never secrets. */
  payload: z.record(z.string(), z.unknown()),
  /** Advisory plan summary: candidates only, never a guarantee about the final reassessment. */
  planSummary: z.record(z.string(), z.unknown()).nullable(),
  reassessmentId: z.uuid().nullable(),
  settleAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type ComplianceChangeEvent = z.infer<typeof complianceChangeEventSchema>;

export const complianceChangeEventListSchema = z.strictObject({
  items: z.array(complianceChangeEventSchema),
  total: z.number().int().min(0),
  limit: z.number().int().min(1),
  offset: z.number().int().min(0),
});
export type ComplianceChangeEventList = z.infer<
  typeof complianceChangeEventListSchema
>;

/** The commit pair a repository moved over, as shown in a plan summary. */
export const compliancePlanSummaryRepositorySchema = z.strictObject({
  repositoryKey: z.string(),
  repositoryFullName: z.string(),
  previousCommit: z.string(),
  targetCommit: z.string(),
});
export type CompliancePlanSummaryRepository = z.infer<
  typeof compliancePlanSummaryRepositorySchema
>;

/** One changed legal provision group. Document number and effective date are null when no read API resolves them. */
export const compliancePlanSummaryLegalSchema = z.strictObject({
  documentNumberRef: z.string().nullable(),
  locator: z.string(),
  effectiveDate: z.string().nullable(),
  affectedRuleCount: z.number().int().min(0),
});
export type CompliancePlanSummaryLegal = z.infer<
  typeof compliancePlanSummaryLegalSchema
>;

/**
 * Advisory summary of what a change could cost to reassess. The counts are candidates, never a guarantee about the
 * final reassessment: rebinding and the decision gate can still send a candidate to re-investigation.
 */
export const compliancePlanSummarySchema = z.strictObject({
  /** Rules whose planned action is anything but a plain revalidation. */
  potentiallyAffected: z.number().int().min(0),
  /** Rules that are only revalidation candidates (may be reused). */
  unchangedCandidates: z.number().int().min(0),
  estimatedRulesToExecute: z.number().int().min(0),
  /** True when the plan holds review-required or unmapped rules a human must acknowledge. */
  hasReviewOrUnmappedRules: z.boolean(),
  /** Null when the base assessment has no settled usage to extrapolate from. */
  estimatedCredits: z.number().int().min(0).nullable(),
  repositories: z.array(compliancePlanSummaryRepositorySchema),
  legal: z.array(compliancePlanSummaryLegalSchema).optional(),
  /** Set when the plan could not be built; the owner must review before anything runs. */
  failureCode: z.string().optional(),
});
export type CompliancePlanSummary = z.infer<typeof compliancePlanSummarySchema>;

/** Body of the customer approval of a change event. Acknowledgements are only ever supplied by the customer. */
export const approveChangeEventRequestSchema = z.strictObject({
  acknowledgedUnmappedRuleIds: z
    .array(z.string().min(1))
    .max(10000)
    .default([]),
  acknowledgedReviewRuleIds: z.array(z.string().min(1)).max(10000).default([]),
  /** Optional caller-chosen reassessment idempotency key; defaults to one derived from the event id. */
  idempotencyKey: z.uuid().optional(),
});
export type ApproveChangeEventRequest = z.input<
  typeof approveChangeEventRequestSchema
>;
export type ApproveChangeEventInput = z.output<
  typeof approveChangeEventRequestSchema
>;

export const approveChangeEventResponseSchema = z.strictObject({
  eventId: z.uuid(),
  reassessmentId: z.uuid(),
  targetAssessmentId: z.string().nullable(),
  /** Every event folded into the one reassessment, the approved one included. */
  mergedEventIds: z.array(z.uuid()),
});
export type ApproveChangeEventResponse = z.infer<
  typeof approveChangeEventResponseSchema
>;

/** Which kind of e-mail a monitoring outbox row carries. */
export const COMPLIANCE_CHANGE_EMAIL_TYPES = {
  CHANGE_DETECTED: "CHANGE_DETECTED",
  MONITOR_PAUSED: "MONITOR_PAUSED",
} as const;
export type ComplianceChangeEmailType =
  (typeof COMPLIANCE_CHANGE_EMAIL_TYPES)[keyof typeof COMPLIANCE_CHANGE_EMAIL_TYPES];

/** Pause reasons the owner is e-mailed about; a user pause and an ineligible baseline are not. */
export const COMPLIANCE_PAUSE_EMAIL_REASONS = {
  REPOSITORY_ACCESS_LOST:
    COMPLIANCE_MONITOR_PAUSE_REASONS.REPOSITORY_ACCESS_LOST,
  BRANCH_DELETED: COMPLIANCE_MONITOR_PAUSE_REASONS.BRANCH_DELETED,
  BUDGET_EXHAUSTED: COMPLIANCE_MONITOR_PAUSE_REASONS.BUDGET_EXHAUSTED,
  CIRCUIT_OPEN: COMPLIANCE_MONITOR_PAUSE_REASONS.CIRCUIT_OPEN,
} as const;
export type CompliancePauseEmailReason =
  (typeof COMPLIANCE_PAUSE_EMAIL_REASONS)[keyof typeof COMPLIANCE_PAUSE_EMAIL_REASONS];

/** Event states that trigger a change e-mail: the owner is told, or asked to approve. */
export const COMPLIANCE_CHANGE_EMAIL_STATES = {
  PLANNED: COMPLIANCE_CHANGE_EVENT_STATES.PLANNED,
  AWAITING_APPROVAL: COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
} as const;
export type ComplianceChangeEmailState =
  (typeof COMPLIANCE_CHANGE_EMAIL_STATES)[keyof typeof COMPLIANCE_CHANGE_EMAIL_STATES];

const changeEmailBaseShape = {
  /** The monitor's owner: the only recipient, re-checked at delivery time. */
  ownerId: z.string().min(1),
  monitorId: z.uuid(),
  correlationId: z.string().min(1),
  repositories: z.array(compliancePlanSummaryRepositorySchema),
  counts: z.strictObject({
    potentiallyAffected: z.number().int().min(0),
    unchangedCandidates: z.number().int().min(0),
  }),
  legal: z.array(compliancePlanSummaryLegalSchema).optional(),
  /** Set when the plan could not be built: the e-mail asks for a review instead of quoting counts. */
  planFailureCode: z.string().optional(),
};

/**
 * Outbox payload of the monitoring e-mails. Opaque ids, commits and counts only: no source, token or address. The
 * recipient is always the owner of the monitor.
 */
export const complianceChangeEmailOutboxPayloadSchema = z.discriminatedUnion(
  "emailType",
  [
    z.object({
      ...changeEmailBaseShape,
      emailType: z.literal(COMPLIANCE_CHANGE_EMAIL_TYPES.CHANGE_DETECTED),
      eventId: z.uuid(),
      eventKind: z.enum(COMPLIANCE_CHANGE_EVENT_KINDS),
      state: z.enum(COMPLIANCE_CHANGE_EMAIL_STATES),
    }),
    z.object({
      ...changeEmailBaseShape,
      emailType: z.literal(COMPLIANCE_CHANGE_EMAIL_TYPES.MONITOR_PAUSED),
      pauseReason: z.enum(COMPLIANCE_PAUSE_EMAIL_REASONS),
    }),
  ],
);
export type ComplianceChangeEmailOutboxPayload = z.infer<
  typeof complianceChangeEmailOutboxPayloadSchema
>;
