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
 * Business purpose: Apply the Vietnamese statutory risk precedence to independently reviewed legal predicates.
 * Business rules: The effective list has priority; MEDIUM requires confirmed exclusion from HIGH and the medium condition without an applicable exception. LOW requires confirmed exclusion from both classes. This calculation is not an authorization boundary or official certification.
 * Execution flow: 1. Verify the effective policy date and corpus review prerequisite. 2. Check the AI system scope. 3. Evaluate HIGH first, then medium conditions and exclusions. 4. Return UNKNOWN for unresolved material predicates.
 * Failure cases: Invalid date, unverified sources or unresolved facts withhold classification; a confirmed non-system is NOT_APPLICABLE.
 * Side effects: None; no review, persistence or report publication is performed.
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
