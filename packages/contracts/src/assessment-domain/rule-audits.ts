import { z } from "zod";
import {
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  ruleDecisionSchema,
} from "../assessment/agentic-runtime.ts";
import {
  repositoryKeySchema,
  repositorySetDigestSchema,
} from "./repository-set.ts";
import {
  RULE_CATALOG_REVIEW_STATES,
  ruleCatalogGroupSchema,
  ruleCatalogMembershipSchema,
} from "./rule-groups.ts";

export const ASSESSMENT_AUDIT_MODES = {
  LEGACY_FULL: "LEGACY_FULL",
  CUSTOMER_SELECTED: "CUSTOMER_SELECTED",
} as const;
export const RULE_AUDIT_SCOPE_MODES = {
  SELECTED_RULES: "SELECTED_RULES",
  FULL_RULE_SET: "FULL_RULE_SET",
} as const;
export const RULE_AUDIT_STATUSES = {
  QUEUED: "QUEUED",
  RUNNING: "RUNNING",
  WAITING_FOR_CUSTOMER: "WAITING_FOR_CUSTOMER",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
  INTERRUPTED: "INTERRUPTED",
  CANCELLED: "CANCELLED",
} as const;
export type RuleAuditStatus =
  (typeof RULE_AUDIT_STATUSES)[keyof typeof RULE_AUDIT_STATUSES];
/**
 * Statuses that close a request for good: COMPLETED finished, FAILED was abandoned by the customer
 * (retrying it stays optional), CANCELLED was stopped. INTERRUPTED is absent on purpose: the runtime
 * records an interruption as WAITING_FOR_CUSTOMER, a request that can still resume.
 */
export const RULE_AUDIT_NEW_REQUEST_ALLOWED_STATUSES = [
  RULE_AUDIT_STATUSES.COMPLETED,
  RULE_AUDIT_STATUSES.FAILED,
  RULE_AUDIT_STATUSES.CANCELLED,
] as const satisfies readonly RuleAuditStatus[];

/**
 * Business purpose: Decide whether the customer may freeze a new rule-audit scope given the assessment's latest request, so a failed run never locks the assessment and the customer is not forced to retry it.
 * Business rules:
 * - With no earlier request a new audit is always allowed.
 * - A new audit is allowed after a COMPLETED, FAILED or CANCELLED request; QUEUED, RUNNING, WAITING_FOR_CUSTOMER and INTERRUPTED requests are still active, so only one active request exists at a time.
 * - A newer request supersedes an abandoned FAILED one; the server only retries the request bound to the current audit revision.
 * Execution flow:
 * 1. Return true when there is no latest request.
 * 2. Otherwise return whether its status is in RULE_AUDIT_NEW_REQUEST_ALLOWED_STATUSES.
 * Failure cases:
 * - An unknown status string is treated as active and returns false (fail closed).
 * Side effects:
 * - Pure; shared by the web picker (button enablement) and the API submit guard.
 */
export function ruleAuditAllowsNewRequest(
  latestStatus: string | null | undefined,
): boolean {
  if (latestStatus == null) return true;
  return (
    RULE_AUDIT_NEW_REQUEST_ALLOWED_STATUSES as readonly string[]
  ).includes(latestStatus);
}
/** Durable transport stage; never a legal verdict or a grant of execution authority. */
export const RULE_AUDIT_DISPATCH_STATES = {
  WAITING_FOR_DISPATCH: "WAITING_FOR_DISPATCH",
  WAITING_FOR_WORKER: "WAITING_FOR_WORKER",
  WAITING_FOR_CAPACITY: "WAITING_FOR_CAPACITY",
  STARTING: "STARTING",
  BLOCKED: "BLOCKED",
  UNAVAILABLE: "UNAVAILABLE",
} as const;
export type RuleAuditDispatchState =
  (typeof RULE_AUDIT_DISPATCH_STATES)[keyof typeof RULE_AUDIT_DISPATCH_STATES];

export const RULE_AUDIT_PROGRESS_STATES = {
  NOT_SELECTED: "NOT_SELECTED",
  QUEUED: "QUEUED",
  INVESTIGATING: "INVESTIGATING",
  WAITING_FOR_CUSTOMER: "WAITING_FOR_CUSTOMER",
  RESULT_READY: "RESULT_READY",
  FAILED: "FAILED",
  INTERRUPTED: "INTERRUPTED",
  STALE: "STALE",
} as const;

export const ruleIdentitySchema = z.strictObject({
  assessmentRuleId: z.string().min(1),
  assessmentRuleVersion: z.string().min(1),
});

// Why: Represent verified statutory ancestor provisions (such as Điều and Khoản above a Điểm) consistently
// across both rule-audit catalog citations and HITL legal-basis citations without circular schema imports.
// How: Strict object schema storing each ancestor locator and its verified statutory wording in document order.
export const humanRequestLegalCitationParentSchema = z.strictObject({
  locator: z.string().min(1),
  content: z.string().min(1),
});
export type HumanRequestLegalCitationParent = z.infer<
  typeof humanRequestLegalCitationParentSchema
>;

/** Customer intent is pinned to exact server identities; FULL_RULE_SET is an explicit opt-in. */
export const submitRuleAuditSchema = z.strictObject({
  idempotencyKey: z.uuid(),
  expectedAuditRevision: z.number().int().nonnegative(),
  ruleSetVersionId: z.uuid(),
  ruleSetDigest: z.string().min(1),
  repositorySnapshotId: z.string().min(1),
  repositoryCommit: z.string().regex(/^[a-f0-9]{40,64}$/i),
  /** Proof of the whole pinned repository set; required once an assessment pins more than one repository. */
  repositorySetDigest: repositorySetDigestSchema.optional(),
  scopeMode: z.enum(RULE_AUDIT_SCOPE_MODES),
  rules: z.array(ruleIdentitySchema).max(10000),
  // Explicit customer intent to re-evaluate the selected pinned rules with Root.
  forceFresh: z.literal(true).optional(),
});
export type SubmitRuleAudit = z.infer<typeof submitRuleAuditSchema>;

export const ruleAuditCatalogSchema = z.strictObject({
  groups: z.array(ruleCatalogGroupSchema).default([]),
  groupingState: z
    .enum(RULE_CATALOG_REVIEW_STATES)
    .default(RULE_CATALOG_REVIEW_STATES.REVIEW_REQUIRED),
  excludedRuleCount: z.number().int().nonnegative().default(0),
  assessmentId: z.string().min(1),
  auditMode: z.enum(ASSESSMENT_AUDIT_MODES),
  auditRevision: z.number().int().nonnegative(),
  ruleSetVersionId: z.uuid(),
  ruleSetDigest: z.string().min(1),
  repositorySnapshotId: z.string().min(1),
  repositoryCommit: z.string().min(1),
  repositorySetDigest: repositorySetDigestSchema.optional(),
  latestRequestId: z.uuid().nullable(),
  latestRequestStatus: z.enum(RULE_AUDIT_STATUSES).nullable(),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable(),
  rules: z.array(
    ruleIdentitySchema.extend({
      membership: ruleCatalogMembershipSchema.nullable().default(null),
      concept: z.string().min(1),
      summary: z.string().min(1),
      // Older catalog responses can omit context while the backend is upgraded.
      qualifiers: z.array(z.string()).optional(),
      investigationGoals: z.array(z.string()).optional(),
      legalRequirements: z.array(
        z.strictObject({
          legalRequirementId: z.string().min(1),
          title: z.string().min(1),
          sources: z
            .array(
              z.strictObject({
                documentId: z.string().min(1),
                locator: z.string().min(1),
                documentRowId: z.uuid().nullable().optional(),
                documentTitle: z.string().min(1).optional(),
                // Verified article heading (e.g. "Điều 10. ...") derived from chunk hierarchy metadata.
                articleHeading: z.string().min(1).nullable().optional(),
                documentNumber: z.string().nullable().optional(),
                legalSourceVersionId: z.uuid().nullable().optional(),
                sourceUrl: z.string().nullable().optional(),
                effectiveStatus: z.string().nullable().optional(),
                effectiveDate: z.string().nullable().optional(),
                hasOriginal: z.boolean().optional(),
                rawContent: z.string().nullable().optional(),
                parentContexts: z
                  .array(humanRequestLegalCitationParentSchema)
                  .optional(),
                contentSha256: z.string().min(1).nullable().optional(),
                sourceSha256: z.string().min(1).nullable().optional(),
                provenanceVerified: z.boolean().optional(),
              }),
            )
            .default([]),
        }),
      ),
      progress: z.enum(RULE_AUDIT_PROGRESS_STATES),
      decisionId: z.uuid().nullable(),
      /** Verdict of the rule's current accepted decision; null when the rule has no result yet or the rule is not applicable. */
      previousCompliance: z
        .enum(RULE_DECISION_COMPLIANCE_OUTCOMES)
        .nullable()
        .default(null),
      /** Number of assessment-evidence references in the current accepted decision; null when there is no decision. */
      evidenceCount: z.number().int().nonnegative().nullable().default(null),
    }),
  ),
});
export type RuleAuditCatalog = z.infer<typeof ruleAuditCatalogSchema>;

export const ruleAuditRequestViewSchema = z.strictObject({
  requestId: z.uuid(),
  assessmentId: z.string().min(1),
  requestRevision: z.number().int().positive(),
  scopeMode: z.enum(RULE_AUDIT_SCOPE_MODES),
  status: z.enum(RULE_AUDIT_STATUSES),
  dispatchState: z.enum(RULE_AUDIT_DISPATCH_STATES).optional(),
  ruleSetVersionId: z.uuid(),
  ruleSetDigest: z.string().min(1),
  repositorySnapshotId: z.string().min(1),
  repositoryCommit: z.string().min(1),
  repositorySetDigest: repositorySetDigestSchema.optional(),
  requestedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
  totalPinned: z.number().int().nonnegative(),
  requested: z.number().int().nonnegative(),
  ready: z.number().int().nonnegative(),
  notRequested: z.number().int().nonnegative(),
  rules: z.array(
    ruleIdentitySchema.extend({
      ordinal: z.number().int().nonnegative(),
      progress: z.enum(RULE_AUDIT_PROGRESS_STATES),
      decisionId: z.uuid().nullable(),
      /** Verdict the rule had before this request started; null when it had none. */
      previousCompliance: z
        .enum(RULE_DECISION_COMPLIANCE_OUTCOMES)
        .nullable()
        .default(null),
    }),
  ),
});
export type RuleAuditRequestView = z.infer<typeof ruleAuditRequestViewSchema>;

export const RULE_AUDIT_EXPORT_KINDS = {
  PARTIAL_SELECTED_RULE_AUDIT: "PARTIAL_SELECTED_RULE_AUDIT",
} as const;
export const RULE_AUDIT_EXPORT_SCHEMA_VERSION =
  "SELECTED_RULE_AUDIT_V1" as const;
export const ruleAuditExportRequestSchema = z.strictObject({
  idempotencyKey: z.uuid(),
});
export const ruleAuditRetryRequestSchema = z.strictObject({
  idempotencyKey: z.uuid(),
});
export const ruleAuditExportMetadataSchema = z.strictObject({
  exportId: z.uuid(),
  requestId: z.uuid(),
  contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.iso.datetime(),
});
export const ruleAuditExportSchema = z.strictObject({
  schemaVersion: z.literal(RULE_AUDIT_EXPORT_SCHEMA_VERSION),
  kind: z.literal(RULE_AUDIT_EXPORT_KINDS.PARTIAL_SELECTED_RULE_AUDIT),
  exportId: z.uuid(),
  requestId: z.uuid(),
  assessmentId: z.string().min(1),
  ruleSetVersionId: z.uuid(),
  ruleSetDigest: z.string().min(1),
  repositorySnapshotId: z.string().min(1),
  repositoryCommit: z.string().min(1),
  repositorySetDigest: repositorySetDigestSchema.optional(),
  /** Display-only summary of every pinned repository; authority is the digest. */
  repositories: z
    .array(
      z.strictObject({
        repositoryKey: repositoryKeySchema,
        repositoryFullName: z.string().min(1),
        repositoryCommit: z.string().min(1),
        sourcePathPrefix: z.string().nullable(),
      }),
    )
    .default([]),
  requestRevision: z.number().int().positive(),
  requestedRuleIds: z.array(z.string().min(1)).min(1),
  includedRuleIds: z.array(z.string().min(1)).min(1),
  notRequestedRuleCount: z.number().int().nonnegative(),
  exportedAt: z.iso.datetime(),
  results: z
    .array(
      z.strictObject({
        assessmentRuleId: z.string().min(1),
        assessmentRuleVersion: z.string().min(1),
        decisionId: z.uuid(),
        decisionRevision: z.number().int().positive(),
        decision: ruleDecisionSchema,
        evidence: z.array(
          z.strictObject({
            evidenceId: z.uuid(),
            type: z.string().min(1),
            repositoryCommit: z.string().min(1),
            repositoryKey: repositoryKeySchema.nullable().default(null),
            payload: z.unknown(),
          }),
        ),
        legalBasis: z.strictObject({
          concept: z.string().min(1),
          legalIntent: z.string().min(1),
          legalRequirements: z.array(
            z.strictObject({
              legalRequirementId: z.string().min(1),
              title: z.string().min(1),
              sources: z.array(
                z.strictObject({
                  documentId: z.string().min(1),
                  locator: z.string().min(1),
                }),
              ),
            }),
          ),
        }),
      }),
    )
    .min(1),
});
export type RuleAuditExport = z.infer<typeof ruleAuditExportSchema>;
