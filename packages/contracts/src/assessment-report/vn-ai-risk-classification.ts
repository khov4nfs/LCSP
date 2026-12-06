import { LEGAL_RISK_LEVELS, type LegalRiskLevel } from "../legal-source/risk-levels.ts";

// These predicates represent a reviewed application of the effective legal text,
// not keywords or a customer's self-selected risk label. Unknown is explicit.
export const VN_RISK_PREDICATE_FINDINGS = {
  ESTABLISHED: "ESTABLISHED",
  REFUTED: "REFUTED",
  UNKNOWN: "UNKNOWN",
} as const;
type PredicateFinding =
  (typeof VN_RISK_PREDICATE_FINDINGS)[keyof typeof VN_RISK_PREDICATE_FINDINGS];

export const VN_AI_RISK_CLASSIFICATION_STATUSES = {
  CLASSIFIED: "CLASSIFIED",
  UNKNOWN: "UNKNOWN",
  NOT_APPLICABLE: "NOT_APPLICABLE",
} as const;

export const VN_AI_RISK_CLASSIFICATION_POLICY = {
  version: "VN_AI_RISK_2026_08_15",
  // The high-risk list's effective date is distinct from its issuance date.
  effectiveFrom: "2026-08-15",
  sourceLocators: {
    law: "134/2025/QH15, Điều 9 khoản 1; Điều 10",
    decree: "142/2026/NĐ-CP, Điều 6 khoản 2, 3; Điều 8; Điều 9 khoản 1, 3",
    decision: "33/2026/QĐ-TTg, Điều 1, 2, 3 khoản 1; Phụ lục",
  },
} as const;

// Input is a pure post-review candidate. The server must establish that the
// exact corpus, reviewed predicates and date are applicable before invoking it.
export type VnAiRiskClassificationInput = {
  asOfDate: string;
  effectiveSourcesVerified: boolean;
  isAiSystem: PredicateFinding;
  highRiskListMembership: PredicateFinding;
  // Membership must already resolve specific catalogue entries and Art. 8
  // exceptions, including the Art. 8(5) decision-list override.
  mediumRiskCondition: PredicateFinding;
  mediumRiskExclusion: PredicateFinding;
};

type VnAiRiskClassificationResult = {
  status: (typeof VN_AI_RISK_CLASSIFICATION_STATUSES)[keyof typeof VN_AI_RISK_CLASSIFICATION_STATUSES];
  riskLevel: LegalRiskLevel | null;
  policyVersion: typeof VN_AI_RISK_CLASSIFICATION_POLICY.version;
};

/**
 * Business purpose: Apply Vietnamese statutory risk precedence rules to independently verified legal predicates.
 *
 * Business rules:
 * - Effective list membership takes precedence over medium/low thresholds; MEDIUM requires exclusion from HIGH plus the medium condition without exception.
 * - Invalid calendar dates, pre-effective dates, or unverified sources force UNKNOWN; a refuted AI system yields NOT_APPLICABLE.
 *
 * Execution flow:
 * 1. Validate calendar format, policy effective date, and verified official corpus prerequisite.
 * 2. Handle non-AI systems (NOT_APPLICABLE) and unresolved `isAiSystem` predicates (UNKNOWN).
 * 3. Evaluate high-risk membership first, then medium-risk condition and exclusion precedence for LOW/MEDIUM/UNKNOWN.
 *
 * Failure cases:
 * - Invalid dates, unverified sources, or unresolved material predicates withhold classification and return UNKNOWN with null `riskLevel`.
 *
 * Side effects:
 * - None; pure calculation with no review, persistence, or report publication.
 */
export function classifyReviewedVnAiRisk(
  input: VnAiRiskClassificationInput,
): VnAiRiskClassificationResult {
  const findings = VN_RISK_PREDICATE_FINDINGS;
  const statuses = VN_AI_RISK_CLASSIFICATION_STATUSES;
  const policyVersion = VN_AI_RISK_CLASSIFICATION_POLICY.version;
  const unknown = { status: statuses.UNKNOWN, riskLevel: null, policyVersion };
  const date = new Date(input.asOfDate + "T00:00:00.000Z");
  // Reject normalized impossible calendar dates and pre-list assessments.
  if (
    input.effectiveSourcesVerified !== true ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate) ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== input.asOfDate ||
    input.asOfDate < VN_AI_RISK_CLASSIFICATION_POLICY.effectiveFrom
  ) return unknown;
  if (input.isAiSystem === findings.REFUTED) {
    return { status: statuses.NOT_APPLICABLE, riskLevel: null, policyVersion };
  }
  if (input.isAiSystem !== findings.ESTABLISHED) return unknown;
  if (input.highRiskListMembership === findings.ESTABLISHED) {
    return { status: statuses.CLASSIFIED, riskLevel: LEGAL_RISK_LEVELS.high, policyVersion };
  }
  if (input.highRiskListMembership !== findings.REFUTED) return unknown;
  if (
    input.mediumRiskCondition === findings.REFUTED ||
    input.mediumRiskExclusion === findings.ESTABLISHED
  ) {
    return { status: statuses.CLASSIFIED, riskLevel: LEGAL_RISK_LEVELS.low, policyVersion };
  }
  if (
    input.mediumRiskCondition === findings.ESTABLISHED &&
    input.mediumRiskExclusion === findings.REFUTED
  ) {
    return { status: statuses.CLASSIFIED, riskLevel: LEGAL_RISK_LEVELS.medium, policyVersion };
  }
  return unknown;
}
