import { z } from "zod";
import { statutoryRiskProposalSchema } from "../assessment-domain/schemas.ts";
import { LEGAL_RISK_LEVELS } from "../legal-source/risk-levels.ts";
import { classifyReviewedVnAiRisk, VN_AI_RISK_CLASSIFICATION_STATUSES, VN_AI_RISK_CLASSIFICATION_POLICY } from "./vn-ai-risk-classification.ts";
import { deriveVnHighRiskListMembership, VN_HIGH_RISK_CATALOGUE, VN_HIGH_RISK_CATALOGUE_SOURCE, type CatalogueRowEvaluation } from "./vn-high-risk-catalogue.ts";

// These exact official Gazette originals are the classifier's versioned legal policy.
export const VN_STATUTORY_SOURCE_PINS = {
  LAW: "181b8687613093eaf42d09af506999a22c7b13453ede8ef574ac48de2e1fdd1b",
  DECREE: "b2f71e9b86a878e4e91e0f59478b893f98a7db853112de66f3a7c58cbf392e18",
  DECISION: VN_HIGH_RISK_CATALOGUE_SOURCE.originalSha256,
} as const;

export const statutoryRiskSourceSchema = z.strictObject({
  role: z.enum(["LAW", "DECREE", "DECISION"]),
  documentId: z.string().min(1).max(200),
  originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export const statutoryRiskSnapshotSchema = z.strictObject({
  sources: z.array(statutoryRiskSourceSchema).max(3),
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
export function calculateStatutoryRisk(snapshot: Pick<StatutoryRiskSnapshot, "asOfDate" | "effectiveSourcesVerified" | "predicates" | "sources">) {
  const allowed = new Set<string>(VN_HIGH_RISK_CATALOGUE.map(row => row.id));
  const rows = snapshot.predicates.catalogueRows;
  const valid = rows.every(row => allowed.has(row.rowId)) && new Set(rows.map(row => row.rowId)).size === rows.length;
  const evaluations = rows.map(row => ({ rowId: row.rowId, finding: row.predicate.finding })) as CatalogueRowEvaluation[];
  const sourcesValid = snapshot.sources.length === 3 &&
    new Set(snapshot.sources.map(source => source.role)).size === 3 &&
    new Set(snapshot.sources.map(source => source.documentId)).size === 3 &&
    snapshot.sources.every(source => source.originalSha256 === VN_STATUTORY_SOURCE_PINS[source.role] && source.effectiveDate <= snapshot.asOfDate);
  return classifyReviewedVnAiRisk({
    asOfDate: snapshot.asOfDate,
    effectiveSourcesVerified: snapshot.effectiveSourcesVerified && valid && sourcesValid,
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
