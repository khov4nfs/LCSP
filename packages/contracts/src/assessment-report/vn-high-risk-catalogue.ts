import {
  VN_RISK_PREDICATE_FINDINGS,
} from "./vn-ai-risk-classification.ts";

// Official Gazette 395, 14 July 2026, pp. 59–71. Page numbers refer to
// the printed Gazette, not the PDF index. Labels are navigation only:
// the full description and Article 2 govern, never a label or keyword.
export const VN_HIGH_RISK_CATALOGUE_SOURCE = {
  documentNumber: "33/2026/QĐ-TTg",
  originalSha256: "62287ada1add99bef29c41fa171743a78e352912449305fa9e554ec3d138d00e",
  effectiveFrom: "2026-08-15",
  gazetteIssue: 395,
  article: "Điều 2; Phụ lục",
} as const;

export const VN_HIGH_RISK_CATALOGUE = [
  { id: "I.1", pages: [59, 59], conformityArticle13Point: "b", navigationKey: "learning-content" },
  { id: "I.2", pages: [59, 60], conformityArticle13Point: "b", navigationKey: "learner-assessment" },
  { id: "I.3", pages: [60, 60], conformityArticle13Point: "b", navigationKey: "learner-monitoring" },
  { id: "II.1", pages: [60, 60], conformityArticle13Point: "b", navigationKey: "ethnic-benefits-scoring" },
  { id: "II.2", pages: [60, 61], conformityArticle13Point: "b", navigationKey: "ethnic-religious-validation" },
  { id: "II.3", pages: [61, 61], conformityArticle13Point: "b", navigationKey: "religious-registration" },
  { id: "II.4", pages: [61, 61], conformityArticle13Point: "a", navigationKey: "ethnic-benefits-decision" },
  { id: "II.5", pages: [61, 61], conformityArticle13Point: "a", navigationKey: "benefits-suspension" },
  { id: "II.6", pages: [61, 61], conformityArticle13Point: "a", navigationKey: "budget-allocation" },
  { id: "II.7", pages: [62, 62], conformityArticle13Point: "a", navigationKey: "ethnic-religious-profiling" },
  { id: "III.1", pages: [62, 62], conformityArticle13Point: "b", navigationKey: "surgical-robot" },
  { id: "III.2", pages: [62, 62], conformityArticle13Point: "a", navigationKey: "autonomous-treatment-robot" },
  { id: "IV.1", pages: [62, 63], conformityArticle13Point: "b", navigationKey: "bank-transaction" },
  { id: "IV.2", pages: [63, 63], conformityArticle13Point: "b", navigationKey: "credit-decision" },
  { id: "V.1", pages: [63, 63], conformityArticle13Point: "a", navigationKey: "public-interest-civil-litigation-biometrics" },
  { id: "VI.1", pages: [63, 64], conformityArticle13Point: "b", navigationKey: "autonomous-transport" },
  { id: "VI.2", pages: [64, 64], conformityArticle13Point: "b", navigationKey: "traffic-signal-dispatch" },
  { id: "VI.3", pages: [64, 64], conformityArticle13Point: "b", navigationKey: "critical-infrastructure-control" },
  { id: "VI.4", pages: [65, 65], conformityArticle13Point: "b", navigationKey: "infrastructure-shutdown" },
  { id: "VI.5", pages: [65, 65], conformityArticle13Point: "b", navigationKey: "construction-public-service-decisions" },
  { id: "VI.6", pages: [65, 66], conformityArticle13Point: "b", navigationKey: "traffic-enforcement-biometrics" },
  { id: "VI.7", pages: [66, 66], conformityArticle13Point: "b", navigationKey: "automated-air-traffic-management" },
  { id: "VI.8", pages: [66, 66], conformityArticle13Point: "b", navigationKey: "air-traffic-control-decisions" },
  { id: "VI.9", pages: [66, 66], conformityArticle13Point: "b", navigationKey: "trajectory-conflict" },
  { id: "VI.10", pages: [66, 67], conformityArticle13Point: "b", navigationKey: "airport-slots" },
  { id: "VI.11", pages: [67, 67], conformityArticle13Point: "b", navigationKey: "autonomous-flight" },
  { id: "VI.12", pages: [67, 67], conformityArticle13Point: "b", navigationKey: "collision-avoidance" },
  { id: "VI.13", pages: [67, 67], conformityArticle13Point: "b", navigationKey: "emergency-flight" },
  { id: "VI.14", pages: [67, 68], conformityArticle13Point: "b", navigationKey: "aviation-weather-decisions" },
  { id: "VI.15", pages: [68, 68], conformityArticle13Point: "b", navigationKey: "surface-movement" },
  { id: "VI.16", pages: [68, 68], conformityArticle13Point: "b", navigationKey: "stand-gate-allocation" },
  { id: "VI.17", pages: [68, 68], conformityArticle13Point: "b", navigationKey: "airside-vehicles" },
  { id: "VI.18", pages: [68, 68], conformityArticle13Point: "b", navigationKey: "authorized-uav" },
  { id: "VI.19", pages: [69, 69], conformityArticle13Point: "b", navigationKey: "aircraft-maintenance" },
  { id: "VI.20", pages: [69, 69], conformityArticle13Point: "b", navigationKey: "aviation-fuel" },
  { id: "VI.21", pages: [69, 69], conformityArticle13Point: "b", navigationKey: "baggage-screening" },
  { id: "VI.22", pages: [69, 69], conformityArticle13Point: "b", navigationKey: "passenger-behavior" },
  { id: "VI.23", pages: [70, 70], conformityArticle13Point: "b", navigationKey: "passenger-security-denial" },
  { id: "VI.24", pages: [70, 70], conformityArticle13Point: "b", navigationKey: "counter-uav" },
  { id: "VI.25", pages: [70, 70], conformityArticle13Point: "b", navigationKey: "aviation-power-control" },
  { id: "VI.26", pages: [70, 70], conformityArticle13Point: "b", navigationKey: "runway-incursion" },
  { id: "VI.27", pages: [70, 70], conformityArticle13Point: "b", navigationKey: "runway-foreign-object" },
  { id: "VI.28", pages: [71, 71], conformityArticle13Point: "b", navigationKey: "airport-infrastructure" },
  { id: "VI.29", pages: [71, 71], conformityArticle13Point: "b", navigationKey: "precision-landing" },
  { id: "VI.30", pages: [71, 71], conformityArticle13Point: "b", navigationKey: "airport-security-access" },
  { id: "VI.31", pages: [71, 71], conformityArticle13Point: "b", navigationKey: "obstacle-enforcement" },
] as const;

type RowId = (typeof VN_HIGH_RISK_CATALOGUE)[number]["id"];
type Finding = (typeof VN_RISK_PREDICATE_FINDINGS)[keyof typeof VN_RISK_PREDICATE_FINDINGS];
export type CatalogueRowEvaluation = {
  rowId: RowId;
  finding: Finding;
};

/**
 * Business purpose: Reduce evaluations across the operative Vietnamese high-risk AI catalogue rows into a single membership predicate.
 *
 * Business rules:
 * - Source document hash must match the pinned official catalogue; duplicate or unknown row IDs invalidate evaluation.
 * - Any ESTABLISHED row establishes HIGH membership; REFUTED requires refuting every row in the complete catalogue.
 *
 * Execution flow:
 * 1. Verify the official catalogue `originalSha256` against the pinned hash.
 * 2. Validate that all row IDs belong to `VN_HIGH_RISK_CATALOGUE`, are unique, and have valid predicate findings.
 * 3. Reduce over the inventory: ESTABLISHED wins first, otherwise REFUTED only when all catalogue rows are REFUTED.
 *
 * Failure cases:
 * - Mismatched source hash, duplicate or unknown row IDs, missing catalogue coverage without a match, or unresolved rows return UNKNOWN.
 *
 * Side effects:
 * - None; pure reduction that grants no independent authority to caller inputs.
 */
export function deriveVnHighRiskListMembership(
  originalSha256: string,
  evaluations: readonly CatalogueRowEvaluation[],
): Finding {
  const f = VN_RISK_PREDICATE_FINDINGS;
  if (originalSha256 !== VN_HIGH_RISK_CATALOGUE_SOURCE.originalSha256) return f.UNKNOWN;
  const allowed = new Set<string>(VN_HIGH_RISK_CATALOGUE.map((row) => row.id));
  const seen = new Set<string>();
  for (const row of evaluations) {
    if (!allowed.has(row.rowId) || seen.has(row.rowId) || !Object.values(f).includes(row.finding)) return f.UNKNOWN;
    seen.add(row.rowId);
  }
  if (evaluations.some((row) => row.finding === f.ESTABLISHED)) return f.ESTABLISHED;
  return seen.size === allowed.size && evaluations.every((row) => row.finding === f.REFUTED)
    ? f.REFUTED
    : f.UNKNOWN;
}
