import { z } from "zod";
import {
  RULE_DECISION_BASIS_FINDINGS,
  RULE_DECISION_CRITERION_OUTCOMES,
} from "../assessment/agentic-runtime.ts";

export const ASSESSMENT_COMPARISON_SCHEMA_VERSION =
  "LCSP_ASSESSMENT_COMPARISON_V1" as const;

/** Verdict of one rule inside one assessment. NOT_RUN = no accepted decision (never read as compliant). */
export const RULE_COMPARISON_VERDICTS = {
  COMPLIANT: "COMPLIANT",
  NON_COMPLIANT: "NON_COMPLIANT",
  INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE",
  NOT_APPLICABLE: "NOT_APPLICABLE",
  NOT_RUN: "NOT_RUN",
} as const;
export type RuleComparisonVerdict =
  (typeof RULE_COMPARISON_VERDICTS)[keyof typeof RULE_COMPARISON_VERDICTS];

export const RULE_TRANSITIONS = {
  IMPROVED: "IMPROVED",
  REGRESSED: "REGRESSED",
  UNCHANGED: "UNCHANGED",
  NEW_RULE: "NEW_RULE",
  REMOVED_RULE: "REMOVED_RULE",
  NOT_COMPARABLE: "NOT_COMPARABLE",
} as const;
export type RuleTransition =
  (typeof RULE_TRANSITIONS)[keyof typeof RULE_TRANSITIONS];

export const RULE_TRANSITION_DETAILS = {
  ISSUE_REMAINS: "ISSUE_REMAINS",
  EVIDENCE_RESOLVED: "EVIDENCE_RESOLVED",
  EVIDENCE_GAP: "EVIDENCE_GAP",
} as const;
export type RuleTransitionDetail =
  (typeof RULE_TRANSITION_DETAILS)[keyof typeof RULE_TRANSITION_DETAILS];

export const RULE_NOT_COMPARABLE_REASONS = {
  NOT_RUN_BASE: "NOT_RUN_BASE",
  NOT_RUN_TARGET: "NOT_RUN_TARGET",
  APPLICABILITY_CHANGED: "APPLICABILITY_CHANGED",
  UNCERTAIN_VERDICT_SHIFT: "UNCERTAIN_VERDICT_SHIFT",
  SPLIT_OR_MERGED: "SPLIT_OR_MERGED",
  LINEAGE_UNVERIFIED: "LINEAGE_UNVERIFIED",
} as const;
export type RuleNotComparableReason =
  (typeof RULE_NOT_COMPARABLE_REASONS)[keyof typeof RULE_NOT_COMPARABLE_REASONS];

export const RULE_APPLICABILITY_CHANGES = {
  BECAME_APPLICABLE: "BECAME_APPLICABLE",
  BECAME_NOT_APPLICABLE: "BECAME_NOT_APPLICABLE",
} as const;
export type RuleApplicabilityChange =
  (typeof RULE_APPLICABILITY_CHANGES)[keyof typeof RULE_APPLICABILITY_CHANGES];

export const RULE_LINEAGE_RELATIONSHIPS = {
  UNCHANGED: "UNCHANGED",
  MODIFIED: "MODIFIED",
  REPLACED: "REPLACED",
  SPLIT: "SPLIT",
  MERGED: "MERGED",
  REMOVED: "REMOVED",
  NEW: "NEW",
} as const;
export type RuleLineageRelationship =
  (typeof RULE_LINEAGE_RELATIONSHIPS)[keyof typeof RULE_LINEAGE_RELATIONSHIPS];

export const RULE_LINEAGE_VERIFICATION_STATES = {
  AUTO_VERIFIED: "AUTO_VERIFIED",
  PENDING_ADMIN_REVIEW: "PENDING_ADMIN_REVIEW",
  ADMIN_VERIFIED: "ADMIN_VERIFIED",
  ADMIN_REJECTED: "ADMIN_REJECTED",
} as const;
export type RuleLineageVerificationState =
  (typeof RULE_LINEAGE_VERIFICATION_STATES)[keyof typeof RULE_LINEAGE_VERIFICATION_STATES];

/** Per-rule differences that are *proven* by stored rule data (not causal claims). */
export const RULE_CHANGE_SIGNALS = {
  RULE_VERSION_CHANGED: "RULE_VERSION_CHANGED",
  RULE_CONTENT_CHANGED: "RULE_CONTENT_CHANGED",
  LEGAL_REQUIREMENTS_CHANGED: "LEGAL_REQUIREMENTS_CHANGED",
  LEGAL_CITATIONS_CHANGED: "LEGAL_CITATIONS_CHANGED",
  REPLACED_VIA_LINEAGE: "REPLACED_VIA_LINEAGE",
} as const;
export type RuleChangeSignal =
  (typeof RULE_CHANGE_SIGNALS)[keyof typeof RULE_CHANGE_SIGNALS];

export const CHANGE_FACTORS = {
  REPOSITORY: "REPOSITORY",
  LEGAL_SOURCE: "LEGAL_SOURCE",
  RULE_SET: "RULE_SET",
  BUSINESS_FACTS: "BUSINESS_FACTS",
  MODEL: "MODEL",
  INSTRUCTION: "INSTRUCTION",
} as const;
export type ChangeFactor = (typeof CHANGE_FACTORS)[keyof typeof CHANGE_FACTORS];

export const CHANGE_FACTOR_STATES = {
  CHANGED: "CHANGED",
  UNCHANGED: "UNCHANGED",
  UNKNOWN: "UNKNOWN",
} as const;
export type ChangeFactorState =
  (typeof CHANGE_FACTOR_STATES)[keyof typeof CHANGE_FACTOR_STATES];

/** Identifies whether a comparison side was loaded from a published report or live rule decisions. */
export const COMPARISON_SNAPSHOT_SOURCES = {
  FINAL_REPORT: "FINAL_REPORT",
  LIVE_DECISIONS: "LIVE_DECISIONS",
} as const;
export type ComparisonSnapshotSource =
  (typeof COMPARISON_SNAPSHOT_SOURCES)[keyof typeof COMPARISON_SNAPSHOT_SOURCES];

export const ASSESSMENT_COMPARISON_ERROR_CODES = {
  REPORT_UNAVAILABLE: "ASSESSMENT_COMPARISON_REPORT_UNAVAILABLE",
  SAME_ASSESSMENT: "ASSESSMENT_COMPARISON_SAME_ASSESSMENT",
  LINEAGE_REVIEW_NOT_FOUND: "ASSESSMENT_RULE_LINEAGE_REVIEW_NOT_FOUND",
} as const;
export type AssessmentComparisonErrorCode =
  (typeof ASSESSMENT_COMPARISON_ERROR_CODES)[keyof typeof ASSESSMENT_COMPARISON_ERROR_CODES];

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const idSchema = z.string().min(1);

export const ruleComparisonSchema = z.strictObject({
  previousRuleId: idSchema.nullable(),
  currentRuleId: idSchema.nullable(),
  previousVerdict: z.enum(RULE_COMPARISON_VERDICTS).nullable(),
  currentVerdict: z.enum(RULE_COMPARISON_VERDICTS).nullable(),
  // Decision pins exist only for provisional sides and bind lazy details to the verdict already shown.
  previousDecisionId: z.uuid().optional(),
  currentDecisionId: z.uuid().optional(),
  transition: z.enum(RULE_TRANSITIONS),
  detail: z.enum(RULE_TRANSITION_DETAILS).nullable(),
  applicabilityChange: z.enum(RULE_APPLICABILITY_CHANGES).nullable(),
  notComparableReason: z.enum(RULE_NOT_COMPARABLE_REASONS).nullable(),
  lineageRelationship: z.enum(RULE_LINEAGE_RELATIONSHIPS),
  lineageGroupId: z.string().nullable(),
  changeSignals: z.array(z.enum(RULE_CHANGE_SIGNALS)),
  concept: z.string(),
  mainGroup: z.string().nullable(),
});
export type RuleComparison = z.infer<typeof ruleComparisonSchema>;

// Live details expose an allowlisted display projection, never the stored evidence payload.
export const comparisonDecisionDetailSchema = z.strictObject({
  assessmentId: idSchema,
  decisionId: z.uuid(),
  assessmentRuleId: idSchema,
  concept: z.string(),
  legalIntent: z.string(),
  applicabilityGuidance: z.string(),
  rationale: z.string(),
  requirements: z.array(z.string()),
  findings: z.array(z.string()),
  // Keep run outcomes typed so each side can show a criterion result or a recorded applicability finding.
  criteria: z
    .array(
      z.strictObject({
        criterionId: idSchema,
        statement: z.string(),
        outcome: z.enum(RULE_DECISION_CRITERION_OUTCOMES),
        rationale: z.string(),
        missingInformation: z.string().nullable(),
      }),
    )
    .default([]),
  applicabilityFindings: z
    .array(
      z.strictObject({
        finding: z.enum(RULE_DECISION_BASIS_FINDINGS),
        rationale: z.string(),
      }),
    )
    .default([]),
  evidence: z.array(
    z.strictObject({
      evidenceId: z.uuid(),
      safeLocator: z.string().nullable(),
      repository: z.string().nullable(),
    }),
  ),
  legalReferences: z.array(
    z.strictObject({
      documentId: z.string(),
      locator: z.string(),
      // Published snapshots can carry a verified title; live details may only have the pinned address.
      documentTitle: z.string().optional(),
    }),
  ),
});
export type ComparisonDecisionDetail = z.infer<
  typeof comparisonDecisionDetailSchema
>;

const comparisonSideSchema = z.strictObject({
  assessmentId: idSchema,
  name: z.string(),
  createdAt: z.string(),
  // Live-decision comparisons are allowed before a FINAL_REPORT exists, so report pins are nullable.
  snapshotSource: z
    .enum(COMPARISON_SNAPSHOT_SOURCES)
    .default(COMPARISON_SNAPSHOT_SOURCES.FINAL_REPORT),
  reportArtifactId: z.string().uuid().nullable(),
  reportDigest: sha256Schema.nullable(),
  ruleSetVersionId: idSchema,
  ruleSetVersion: z.string(),
  ruleSetDigest: z.string(),
  legalSourceVersionId: idSchema,
  repositoryCommit: z.string(),
  repositorySetDigest: z.string().nullable(),
  scopeMode: z.string(),
  scopeRuleCount: z.number().int().nonnegative(),
});

const verdictCountsSchema = z.strictObject({
  compliant: z.number().int().nonnegative(),
  nonCompliant: z.number().int().nonnegative(),
  insufficientEvidence: z.number().int().nonnegative(),
});

export const assessmentComparisonSchema = z.strictObject({
  schemaVersion: z.literal(ASSESSMENT_COMPARISON_SCHEMA_VERSION),
  // True when at least one side comes from LIVE_DECISIONS rather than a published FINAL_REPORT.
  isProvisional: z.boolean().default(false),
  base: comparisonSideSchema,
  target: comparisonSideSchema,
  scope: z.strictObject({
    equivalent: z.boolean(),
    sameRuleSet: z.boolean(),
    onlyInBaseScope: z.array(idSchema),
    onlyInTargetScope: z.array(idSchema),
  }),
  summary: z.strictObject({
    /** Rules applicable and decided in BOTH assessments: the only basis for a percentage. */
    commonRuleCount: z.number().int().nonnegative(),
    base: verdictCountsSchema,
    target: verdictCountsSchema,
    improved: z.number().int().nonnegative(),
    regressed: z.number().int().nonnegative(),
    issueRemains: z.number().int().nonnegative(),
    newRules: z.number().int().nonnegative(),
    removedRules: z.number().int().nonnegative(),
    notComparable: z.number().int().nonnegative(),
  }),
  attribution: z.strictObject({
    factors: z.record(z.enum(CHANGE_FACTORS), z.enum(CHANGE_FACTOR_STATES)),
    changedFactors: z.array(z.enum(CHANGE_FACTORS)),
    unknownFactors: z.array(z.enum(CHANGE_FACTORS)),
    /** Only set when exactly one factor changed and none is unknown. Still a candidate, never a proof. */
    soleCandidate: z.enum(CHANGE_FACTORS).nullable(),
    causeEstablished: z.literal(false),
  }),
  lineage: z.strictObject({
    digest: sha256Schema,
    pendingReviewCount: z.number().int().nonnegative(),
  }),
  rules: z.array(ruleComparisonSchema),
  comparisonDigest: sha256Schema,
});
export type AssessmentComparison = z.infer<typeof assessmentComparisonSchema>;

export const assessmentHistorySchema = z.strictObject({
  rootAssessmentId: idSchema,
  nodes: z.array(
    z.strictObject({
      assessmentId: idSchema,
      name: z.string(),
      createdAt: z.string(),
      lifecycleState: z.string().nullable(),
      ruleSetVersion: z.string().nullable(),
      reportDigest: sha256Schema.nullable(),
    }),
  ),
  edges: z.array(
    z.strictObject({
      reassessmentId: idSchema,
      baseAssessmentId: idSchema,
      targetAssessmentId: idSchema,
      triggerType: z.string(),
      createdAt: z.string(),
    }),
  ),
});
export type AssessmentHistory = z.infer<typeof assessmentHistorySchema>;

export const ruleLineageEntrySchema = z.strictObject({
  sourceRuleId: z.string().nullable(),
  targetRuleId: z.string().nullable(),
  // The persisted key lets admins select an individual candidate without rebuilding its identity.
  edgeKey: z.string().min(1),
  groupId: z.string().nullable(),
  relationship: z.enum(RULE_LINEAGE_RELATIONSHIPS),
  verificationState: z.enum(RULE_LINEAGE_VERIFICATION_STATES),
  evidence: z.record(z.string(), z.unknown()).nullable(),
});
export type RuleLineageEntry = z.infer<typeof ruleLineageEntrySchema>;

export const REVIEW_DECISIONS = { VERIFY: "VERIFY", REJECT: "REJECT" } as const;
export const ruleLineageReviewRequestSchema = z
  .strictObject({
    baseRuleSetVersionId: idSchema,
    /** Group and edge selectors are exclusive to keep group decisions atomic. */
    groupId: z.string().min(1).nullable(),
    edgeKey: z.string().min(1).nullable(),
    decision: z.enum(REVIEW_DECISIONS),
  })
  .refine(({ groupId, edgeKey }) => (groupId === null) !== (edgeKey === null), {
    message: "Select one lineage group or one edge.",
  });
export type RuleLineageReviewRequest = z.infer<
  typeof ruleLineageReviewRequestSchema
>;
