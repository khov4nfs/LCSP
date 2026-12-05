import { z } from "zod";
import { findingRiskDimensionProposalSchema } from "../assessment-domain/schemas.ts";
import {
  COMPLIANCE_RISK_LEVELS,
  LCSP_AUTOMATIC_RISK_RUBRIC,
  RISK_ASSESSMENT_LIMITATIONS,
  RISK_ASSESSMENT_STATUSES,
} from "./risk-assessment.ts";
import { ASSESSMENT_REPORT_V3_LIMITS } from "./constants.ts";

const basisSchema = z.strictObject({
  assessmentRuleId: z.string().min(1).max(200),
  decisionId: z.uuid(),
  decisionRevision: z.number().int().nonnegative(),
  impact: findingRiskDimensionProposalSchema,
  exposure: findingRiskDimensionProposalSchema,
  legalBasis: z.array(z.strictObject({
    legalSourceVersionId: z.uuid(),
    legalSourceVersion: z.string().min(1).max(ASSESSMENT_REPORT_V3_LIMITS.MAX_TEXT_CHARS),
    documentId: z.string().min(1).max(ASSESSMENT_REPORT_V3_LIMITS.MAX_IDENTIFIER_CHARS),
    locator: z.string().min(1).max(ASSESSMENT_REPORT_V3_LIMITS.MAX_TEXT_CHARS),
    contentSha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })).min(1).max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
});
const level = z.enum(COMPLIANCE_RISK_LEVELS).nullable();
const status = z.enum(RISK_ASSESSMENT_STATUSES);
const limitation = z.enum(RISK_ASSESSMENT_LIMITATIONS);

// Both variants are strictly typed. Automatic severity is checked against the
// immutable report by V3/V4 refinement, not accepted on the strength of this shape.
export const unassessedReportRiskSnapshotSchema = z.strictObject({
  statutoryAiRisk: z.literal(RISK_ASSESSMENT_STATUSES.NOT_ASSESSED),
  aggregateFindingRisk: z.strictObject({
    status: z.literal(RISK_ASSESSMENT_STATUSES.NOT_ASSESSED),
    riskLevel: z.null(),
  }),
  rubricVersion: z.null(),
});

export const automaticReportRiskSnapshotSchema = z.strictObject({
  rubricVersion: z.literal(LCSP_AUTOMATIC_RISK_RUBRIC.version),
  statutoryAiRisk: z.enum(["NOT_ASSESSED", "CLASSIFIED", "UNKNOWN", "NOT_APPLICABLE"]),
  aggregateFindingRisk: z.strictObject({
    status,
    riskLevel: level,
    highestKnownRiskLevel: level,
    limitations: z.array(limitation).max(Object.keys(RISK_ASSESSMENT_LIMITATIONS).length),
  }),
  findings: z.array(z.strictObject({
    assessmentRuleId: z.string().min(1).max(200),
    status,
    riskLevel: level,
    limitation: limitation.nullable(),
    reviewedBasis: basisSchema.nullable(),
  })).max(ASSESSMENT_REPORT_V3_LIMITS.MAX_RULE_DETAILS),
});
export const reportRiskSnapshotSchema = z.union([
  unassessedReportRiskSnapshotSchema,
  automaticReportRiskSnapshotSchema,
]);
