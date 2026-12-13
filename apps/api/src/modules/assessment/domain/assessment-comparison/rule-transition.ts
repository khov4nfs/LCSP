import {
  RULE_APPLICABILITY_CHANGES as AC,
  RULE_COMPARISON_VERDICTS as V,
  RULE_NOT_COMPARABLE_REASONS as NR,
  RULE_TRANSITIONS as T,
  RULE_TRANSITION_DETAILS as D,
  type RuleApplicabilityChange,
  type RuleComparisonVerdict,
  type RuleNotComparableReason,
  type RuleTransition,
  type RuleTransitionDetail,
} from "@lcsp/contracts/assessment-domain";

export interface VerdictTransition {
  transition: RuleTransition;
  detail: RuleTransitionDetail | null;
  applicabilityChange: RuleApplicabilityChange | null;
  notComparableReason: RuleNotComparableReason | null;
}

/**
 * Business purpose: Build a contract-shaped transition.
 * Business rules:
 * - Unspecified annotations stay null.
 * Execution flow:
 * 1. Apply the decision and its optional annotations.
 * Failure cases:
 * - Absent annotations use the contract defaults.
 * Side effects:
 * - Returns a new transition value.
 */
const result = (
  transition: RuleTransition,
  extra: Partial<Omit<VerdictTransition, "transition">> = {},
): VerdictTransition => ({
  transition,
  detail: null,
  applicabilityChange: null,
  notComparableReason: null,
  ...extra,
});

/**
 * Business purpose: Say whether one rule got better, worse or stayed the same between two assessments,
 * without ever turning "not checked" or "no longer applies" into a compliance claim.
 * Business rules:
 * - A rule with no accepted decision (NOT_RUN) on either side is never compared.
 * - A change between NOT_APPLICABLE and an applicable verdict is an applicability change, reported separately;
 *   it is neither an improvement nor a regression.
 * - NON_COMPLIANT <-> INSUFFICIENT_EVIDENCE is uncertain: the finding moved from "known bad" to "unknown" or back.
 * - Only COMPLIANT/NON_COMPLIANT/INSUFFICIENT_EVIDENCE pairs yield IMPROVED, REGRESSED or UNCHANGED.
 * Execution flow:
 * 1. Reject NOT_RUN sides.
 * 2. Handle applicability changes.
 * 3. Same verdict -> UNCHANGED (flag a remaining issue).
 * 4. Apply the improvement/regression table; anything else is an uncertain shift.
 * Failure cases:
 * - None thrown; unmatched combinations return NOT_COMPARABLE with a reason.
 * Side effects:
 * - Pure calculation; reads and writes nothing.
 */
export function classifyVerdictTransition(
  previous: RuleComparisonVerdict,
  current: RuleComparisonVerdict,
): VerdictTransition {
  if (previous === V.NOT_RUN)
    return result(T.NOT_COMPARABLE, { notComparableReason: NR.NOT_RUN_BASE });
  if (current === V.NOT_RUN)
    return result(T.NOT_COMPARABLE, { notComparableReason: NR.NOT_RUN_TARGET });
  if (previous === V.NOT_APPLICABLE && current === V.NOT_APPLICABLE)
    return result(T.UNCHANGED);
  if (previous === V.NOT_APPLICABLE) {
    return result(T.NOT_COMPARABLE, {
      applicabilityChange: AC.BECAME_APPLICABLE,
      notComparableReason: NR.APPLICABILITY_CHANGED,
    });
  }
  if (current === V.NOT_APPLICABLE) {
    return result(T.NOT_COMPARABLE, {
      applicabilityChange: AC.BECAME_NOT_APPLICABLE,
      notComparableReason: NR.APPLICABILITY_CHANGED,
    });
  }
  if (previous === current) {
    return result(
      T.UNCHANGED,
      previous === V.NON_COMPLIANT ? { detail: D.ISSUE_REMAINS } : {},
    );
  }
  if (current === V.COMPLIANT) {
    return result(
      T.IMPROVED,
      previous === V.INSUFFICIENT_EVIDENCE
        ? { detail: D.EVIDENCE_RESOLVED }
        : {},
    );
  }
  if (previous === V.COMPLIANT) {
    return result(
      T.REGRESSED,
      current === V.INSUFFICIENT_EVIDENCE ? { detail: D.EVIDENCE_GAP } : {},
    );
  }
  return result(T.NOT_COMPARABLE, {
    notComparableReason: NR.UNCERTAIN_VERDICT_SHIFT,
  });
}
