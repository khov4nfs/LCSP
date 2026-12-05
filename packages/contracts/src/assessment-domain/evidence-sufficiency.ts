import { z } from "zod";

/**
 * Canonical value sets and schemas for Evidence-Driven Autonomous Decision Making
 * and Decision Traceability (Tasks 02, 03, 05, 14).
 *
 * Why: Every lifecycle phase and server-owned decision gate must evaluate evidence
 * sufficiency and record decision provenance against a single authoritative contract
 * instead of per-phase ad hoc confidence scores or duplicated enums.
 */

export const EVIDENCE_SUFFICIENCY_STATUSES = {
  SUFFICIENT: "SUFFICIENT",
  INSUFFICIENT: "INSUFFICIENT",
  CONFLICTING: "CONFLICTING",
  UNVERIFIABLE: "UNVERIFIABLE",
} as const;
export type EvidenceSufficiencyStatus =
  (typeof EVIDENCE_SUFFICIENCY_STATUSES)[keyof typeof EVIDENCE_SUFFICIENCY_STATUSES];

export const DECISION_DISPOSITIONS = {
  AUTO_ACCEPT: "AUTO_ACCEPT",
  INVESTIGATE_FURTHER: "INVESTIGATE_FURTHER",
  REQUEST_HUMAN_INPUT: "REQUEST_HUMAN_INPUT",
  DEFER_AS_UNKNOWN: "DEFER_AS_UNKNOWN",
} as const;
export type DecisionDisposition =
  (typeof DECISION_DISPOSITIONS)[keyof typeof DECISION_DISPOSITIONS];

export const EVIDENCE_SUFFICIENCY_CRITERIA = {
  RELEVANCE: "RELEVANCE",
  PROVENANCE: "PROVENANCE",
  AUTHORITY: "AUTHORITY",
  COMPLETENESS: "COMPLETENESS",
  CONSISTENCY: "CONSISTENCY",
  TRACEABILITY: "TRACEABILITY",
  FRESHNESS: "FRESHNESS",
  COUNTEREVIDENCE: "COUNTEREVIDENCE",
  MATERIALITY: "MATERIALITY",
} as const;
export type EvidenceSufficiencyCriterion =
  (typeof EVIDENCE_SUFFICIENCY_CRITERIA)[keyof typeof EVIDENCE_SUFFICIENCY_CRITERIA];

export const DECISION_SOURCES = {
  AGENT: "AGENT",
  HUMAN: "HUMAN",
  SERVER_VERIFIED: "SERVER_VERIFIED",
} as const;
export type DecisionSource =
  (typeof DECISION_SOURCES)[keyof typeof DECISION_SOURCES];

export const DECISION_VERIFICATION_STATUSES = {
  VERIFIED: "VERIFIED",
  REJECTED: "REJECTED",
  PENDING_VERIFICATION: "PENDING_VERIFICATION",
  UNVERIFIED: "UNVERIFIED",
} as const;
export type DecisionVerificationStatus =
  (typeof DECISION_VERIFICATION_STATUSES)[keyof typeof DECISION_VERIFICATION_STATUSES];

export const LIFECYCLE_DECISION_PHASES = {
  REPOSITORY_ANALYSIS: "REPOSITORY_ANALYSIS",
  BUSINESS_CONTEXT: "BUSINESS_CONTEXT",
  RULE_SELECTION: "RULE_SELECTION",
  APPLICABILITY: "APPLICABILITY",
  AUDIT_RULE: "AUDIT_RULE",
  FINDING_VERIFICATION: "FINDING_VERIFICATION",
  RISK_ASSESSMENT: "RISK_ASSESSMENT",
  GAP_ANALYSIS: "GAP_ANALYSIS",
  REMEDIATION_RECOMMENDATION: "REMEDIATION_RECOMMENDATION",
  REPORT_GENERATION: "REPORT_GENERATION",
} as const;
export type LifecycleDecisionPhase =
  (typeof LIFECYCLE_DECISION_PHASES)[keyof typeof LIFECYCLE_DECISION_PHASES];

export const FACT_CATEGORIES = {
  TECHNICAL: "TECHNICAL",
  BUSINESS: "BUSINESS",
  OPERATIONAL: "OPERATIONAL",
  LEGAL: "LEGAL",
} as const;
export type FactCategory =
  (typeof FACT_CATEGORIES)[keyof typeof FACT_CATEGORIES];

export const evidenceSufficiencyStatusSchema = z.enum(
  EVIDENCE_SUFFICIENCY_STATUSES,
);
export const decisionDispositionSchema = z.enum(DECISION_DISPOSITIONS);
export const evidenceSufficiencyCriterionSchema = z.enum(
  EVIDENCE_SUFFICIENCY_CRITERIA,
);
export const decisionSourceSchema = z.enum(DECISION_SOURCES);
export const decisionVerificationStatusSchema = z.enum(
  DECISION_VERIFICATION_STATUSES,
);
export const lifecycleDecisionPhaseSchema = z.enum(LIFECYCLE_DECISION_PHASES);
export const factCategorySchema = z.enum(FACT_CATEGORIES);

export const evidenceSufficiencyCriterionResultSchema = z.strictObject({
  criterion: evidenceSufficiencyCriterionSchema,
  passed: z.boolean(),
  reason: z.string().trim().min(1).max(500).optional(),
});
export type EvidenceSufficiencyCriterionResult = z.infer<
  typeof evidenceSufficiencyCriterionResultSchema
>;

export const evidenceSufficiencyAssessmentSchema = z.strictObject({
  status: evidenceSufficiencyStatusSchema,
  disposition: decisionDispositionSchema,
  criteriaResults: z.array(evidenceSufficiencyCriterionResultSchema).min(1),
  failedCriteria: z.array(evidenceSufficiencyCriterionSchema),
  missingMaterialInfo: z.array(z.string().trim().min(1).max(500)).default([]),
  counterevidenceChecked: z.boolean(),
  rationale: z.string().trim().min(1).max(2000),
});
export type EvidenceSufficiencyAssessment = z.infer<
  typeof evidenceSufficiencyAssessmentSchema
>;

export const decisionTraceRecordSchema = z.strictObject({
  phase: lifecycleDecisionPhaseSchema,
  decisionSource: decisionSourceSchema,
  disposition: decisionDispositionSchema,
  evidenceSufficiency: evidenceSufficiencyStatusSchema,
  evidenceRefs: z.array(z.string().trim().min(1).max(240)),
  legalReferences: z.array(z.string().trim().min(1).max(240)),
  factDependencies: z.array(z.string().trim().min(1).max(240)),
  decisionRationale: z.string().trim().min(1).max(2000),
  verificationStatus: decisionVerificationStatusSchema,
  policyVersion: z.string().trim().min(1).max(120),
  snapshotRevision: z.string().trim().min(1).max(240),
});
export type DecisionTraceRecord = z.infer<typeof decisionTraceRecordSchema>;

export const REMEDIATION_ACTION_KINDS = {
  TECHNICAL_CODE_CHANGE: "TECHNICAL_CODE_CHANGE",
  TECHNICAL_CONFIG_CHANGE: "TECHNICAL_CONFIG_CHANGE",
  ORGANIZATIONAL_PROCESS: "ORGANIZATIONAL_PROCESS",
  DOCUMENTATION_UPDATE: "DOCUMENTATION_UPDATE",
} as const;
export type RemediationActionKind =
  (typeof REMEDIATION_ACTION_KINDS)[keyof typeof REMEDIATION_ACTION_KINDS];

export const gapAnalysisItemSchema = z.strictObject({
  assessmentRuleId: z.string().trim().min(1).max(160),
  legalRequirementId: z.string().trim().min(1).max(160),
  rootCause: z.string().trim().min(1).max(2000),
  affectedLocations: z.array(z.string().trim().min(1).max(500)),
  inDevelopmentScope: z.boolean(),
  evidenceRefs: z.array(z.string().trim().min(1).max(240)),
});
export type GapAnalysisItem = z.infer<typeof gapAnalysisItemSchema>;

export const remediationRecommendationSchema = z.strictObject({
  assessmentRuleId: z.string().trim().min(1).max(160),
  actionKind: z.enum(REMEDIATION_ACTION_KINDS),
  summary: z.string().trim().min(1).max(2000),
  targetFiles: z.array(z.string().trim().min(1).max(500)),
  requiresHumanAuthorization: z.boolean(),
  autoGeneratedFromFinding: z.boolean(),
});
export type RemediationRecommendation = z.infer<
  typeof remediationRecommendationSchema
>;
