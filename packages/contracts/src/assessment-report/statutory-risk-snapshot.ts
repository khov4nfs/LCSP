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
 * Business purpose: Compute the VN statutory AI risk classification from source-bound predicates and verified sources.
 *
 * Business rules:
 * - Catalogue rows must uniquely match allowed official entries; missing or duplicate rows prevent exclusion.
 * - All three pinned statutory source documents must be present and effective on or before `asOfDate`.
 *
 * Execution flow:
 * 1. Validate catalogue row identifiers and uniqueness, plus exact pinned source roles, hashes, and effective dates.
 * 2. Derive high-risk list membership from the evaluated catalogue rows.
 * 3. Classify the statutory risk outcome using `classifyReviewedVnAiRisk`.
 *
 * Failure cases:
 * - Duplicate/unknown rows, mismatched source pins, or incomplete material predicates downgrade classification to UNKNOWN.
 *
 * Side effects:
 * - None; pure statutory calculation with no database or network calls.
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
 * Business purpose: Reject altered statutory risk snapshots or foreign evidence bindings at report read time.
 *
 * Business rules:
 * - Every non-UNKNOWN predicate must cite at least one legal reference and one non-coverage report evidence item.
 * - The stored status, riskLevel, and policyVersion must exactly match recalculation under `calculateStatutoryRisk`.
 *
 * Execution flow:
 * 1. Collect non-coverage evidence IDs from the immutable report and check `legalSourceVersionId` matches `sourceId`.
 * 2. Validate that all predicate evidence IDs exist in the report and non-UNKNOWN predicates carry both evidence and legal refs.
 * 3. Recompute statutory classification and assert exact equality on status, riskLevel, and policyVersion.
 *
 * Failure cases:
 * - Foreign evidence IDs, mismatched legal source IDs, or tampered classification results return false.
 *
 * Side effects:
 * - None; pure read-only verification helper.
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
