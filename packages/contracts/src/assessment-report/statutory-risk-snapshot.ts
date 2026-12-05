import { z } from "zod";
import { statutoryRiskProposalSchema } from "../assessment-domain/schemas.ts";
import { LEGAL_RISK_LEVELS } from "../legal-source/risk-levels.ts";
import { classifyReviewedVnAiRisk, VN_AI_RISK_CLASSIFICATION_STATUSES, VN_AI_RISK_CLASSIFICATION_POLICY } from "./vn-ai-risk-classification.ts";
import { deriveVnHighRiskListMembership, VN_HIGH_RISK_CATALOGUE, VN_HIGH_RISK_CATALOGUE_SOURCE, type CatalogueRowEvaluation } from "./vn-high-risk-catalogue.ts";

export const statutoryRiskSnapshotSchema = z.strictObject({
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  legalSourceVersionId: z.uuid(),
  effectiveSourcesVerified: z.boolean(),
  predicates: statutoryRiskProposalSchema,
  status: z.enum(VN_AI_RISK_CLASSIFICATION_STATUSES),
  riskLevel: z.enum(LEGAL_RISK_LEVELS).nullable(),
  policyVersion: z.literal(VN_AI_RISK_CLASSIFICATION_POLICY.version),
});
export type StatutoryRiskSnapshot = z.infer<typeof statutoryRiskSnapshotSchema>;

/**
 * Business purpose: Compute statutory classification from source-bound predicates.
 * Business rules: Missing catalogue rows cannot establish exclusion; only the server verifies effective sources.
 * Execution flow: 1. Validate row identities. 2. Derive membership. 3. Apply statutory precedence.
 * Failure cases: Duplicate/unknown rows and incomplete material predicates yield UNKNOWN.
 * Side effects: None.
 */
export function calculateStatutoryRisk(snapshot: Pick<StatutoryRiskSnapshot, "asOfDate" | "effectiveSourcesVerified" | "predicates">) {
  const allowed = new Set<string>(VN_HIGH_RISK_CATALOGUE.map(row => row.id));
  const rows = snapshot.predicates.catalogueRows;
  const valid = rows.every(row => allowed.has(row.rowId)) && new Set(rows.map(row => row.rowId)).size === rows.length;
  const evaluations = rows.map(row => ({ rowId: row.rowId, finding: row.predicate.finding })) as CatalogueRowEvaluation[];
  return classifyReviewedVnAiRisk({
    asOfDate: snapshot.asOfDate,
    effectiveSourcesVerified: snapshot.effectiveSourcesVerified && valid,
    isAiSystem: snapshot.predicates.isAiSystem.finding,
    highRiskListMembership: deriveVnHighRiskListMembership(VN_HIGH_RISK_CATALOGUE_SOURCE.originalSha256, evaluations),
    mediumRiskCondition: snapshot.predicates.mediumRiskCondition.finding,
    mediumRiskExclusion: snapshot.predicates.mediumRiskExclusion.finding,
  });
}

/**
 * Business purpose: Reject altered statutory results and foreign evidence at report read time.
 * Business rules: The classification must reproduce under the pinned policy and all evidence must belong to the report.
 * Execution flow: 1. Compare legal source pin. 2. Check evidence membership. 3. Recompute classification.
 * Failure cases: Invalid bindings or changed level return false.
 * Side effects: None.
 */
export function statutoryRiskMatchesReport(snapshot: StatutoryRiskSnapshot, sourceId: string, evidence: readonly { evidenceId: string; type: string }[]): boolean {
  const ids = new Set(evidence.filter(item => item.type !== "SEARCH_COVERAGE").map(item => item.evidenceId));
  const p = snapshot.predicates;
  const predicates = [p.isAiSystem, p.mediumRiskCondition, p.mediumRiskExclusion, ...p.catalogueRows.map(row => row.predicate)];
  const result = calculateStatutoryRisk(snapshot);
  return snapshot.legalSourceVersionId === sourceId &&
    predicates.every(predicate => predicate.evidenceIds.every(id => ids.has(id)) &&
      (predicate.finding === "UNKNOWN" || (predicate.evidenceIds.length > 0 && predicate.legalRefs.length > 0))) &&
    result.status === snapshot.status && result.riskLevel === snapshot.riskLevel && result.policyVersion === snapshot.policyVersion;
}
