import { ruleDecisionSchema } from "@lcsp/contracts/assessment";
import {
  CODE_RULE_VERDICTS,
  SHADOW_COMPARED_FIELDS,
  SHADOW_OUTCOMES,
  type CodeRuleVerdict,
  type ShadowComparedField,
  type ShadowMetrics,
  type ShadowMismatchFields,
  type ShadowOutcome,
} from "@lcsp/contracts/assessment-domain";

/** The three parts of a decision the shadow gate compares: applicability, compliance and per-criterion outcomes. */
export interface ComparableDecision {
  applicability: string;
  compliance: string | null;
  criteria: ReadonlyArray<{ criterionId: string; outcome: string }>;
}

export interface ShadowComparison {
  outcome: Extract<
    ShadowOutcome,
    typeof SHADOW_OUTCOMES.MATCH | typeof SHADOW_OUTCOMES.MISMATCH
  >;
  /** Null exactly when the outcome is MATCH. */
  mismatch: ShadowMismatchFields | null;
}

/**
 * Business purpose: Reduce a stored rule decision to the parts the shadow gate judges, so a decision the contract no
 * longer recognises can never be counted as agreeing with another one.
 * Business rules:
 * - Only a decision that satisfies the current rule-decision contract is comparable; rationale, references and
 *   wording are deliberately ignored because two correct investigations never phrase them identically.
 * Execution flow:
 * 1. Validate the stored decision JSON against the rule-decision contract.
 * 2. Keep applicability, compliance and the criterion id / outcome pairs.
 * Failure cases:
 * - Returns null for a decision that does not validate; the caller records NOT_COMPARABLE.
 * Side effects:
 * - Pure function: no persistence and no external calls.
 */
export function toComparableDecision(
  decision: unknown,
): ComparableDecision | null {
  const parsed = ruleDecisionSchema.safeParse(decision);
  if (!parsed.success) return null;
  return {
    applicability: parsed.data.applicability,
    compliance: parsed.data.compliance ?? null,
    criteria: parsed.data.criteria.map(({ criterionId, outcome }) => ({
      criterionId,
      outcome,
    })),
  };
}

/**
 * Business purpose: Decide whether the decision incremental reuse would have carried is the same conclusion the real
 * FULL run reached, which is the only evidence that allows reuse to be enforced (D8).
 * Business rules:
 * - Agreement means the same applicability, the same compliance outcome and the same outcome for every criterion id;
 *   a criterion present on only one side is a difference.
 * - Any difference is a MISMATCH naming every differing part and criterion id, never a partial credit.
 * Execution flow:
 * 1. Compare applicability and compliance.
 * 2. Index both criteria lists by criterion id and list every id whose outcome differs or that is on one side only.
 * 3. Return MATCH with no detail, or MISMATCH with the sorted field and criterion lists.
 * Failure cases:
 * - None; undecidable inputs are the caller's NOT_COMPARABLE and never reach this function.
 * Side effects:
 * - Pure function: no persistence and no external calls.
 */
export function compareShadowDecisions(
  shadow: ComparableDecision,
  real: ComparableDecision,
): ShadowComparison {
  const fields = new Set<ShadowComparedField>();
  if (shadow.applicability !== real.applicability) {
    fields.add(SHADOW_COMPARED_FIELDS.APPLICABILITY);
  }
  if (shadow.compliance !== real.compliance) {
    fields.add(SHADOW_COMPARED_FIELDS.COMPLIANCE);
  }
  const shadowOutcomes = new Map(
    shadow.criteria.map(({ criterionId, outcome }) => [criterionId, outcome]),
  );
  const realOutcomes = new Map(
    real.criteria.map(({ criterionId, outcome }) => [criterionId, outcome]),
  );
  const criterionIds = [
    ...new Set([...shadowOutcomes.keys(), ...realOutcomes.keys()]),
  ]
    .filter((id) => shadowOutcomes.get(id) !== realOutcomes.get(id))
    .sort();
  if (criterionIds.length > 0) fields.add(SHADOW_COMPARED_FIELDS.CRITERIA);
  if (fields.size === 0) {
    return { outcome: SHADOW_OUTCOMES.MATCH, mismatch: null };
  }
  return {
    outcome: SHADOW_OUTCOMES.MISMATCH,
    mismatch: { fields: [...fields].sort(), criterionIds },
  };
}

export interface ShadowGroupCount {
  codeVerdict: CodeRuleVerdict;
  /** Null while the real audit has not been compared yet. */
  shadowOutcome: ShadowOutcome | null;
  count: number;
}

export interface ShadowPlanTotals {
  /** Shadow-mode incremental reassessments whose audit was started. */
  observedReassessments: number;
  /** Rules those reassessments sent to audit in total. */
  observedPlanRules: number;
}

/**
 * Business purpose: Express a share of rules or comparisons without letting an empty denominator look like a
 * perfect or a failed result.
 * Business rules:
 * - An empty denominator yields null, not zero; a share is capped at one so inconsistent counts cannot exceed 100%.
 * Execution flow:
 * 1. Return null for a zero denominator, otherwise the capped quotient.
 * Failure cases:
 * - None: a zero denominator is answered with null instead of a division error.
 * Side effects:
 * - Pure function: no persistence and no external calls.
 */
function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.min(1, numerator / denominator) : null;
}

/**
 * Business purpose: Turn the stored shadow verdicts into the figures an administrator needs to decide whether code
 * reuse may be promoted from SHADOW to ENFORCED.
 * Business rules:
 * - Every recorded row is a rule incremental reuse would have carried, so each MISMATCH is an incorrect reuse.
 * - Only MATCH and MISMATCH are comparisons; NOT_COMPARABLE and not-yet-compared rows are reported separately and
 *   never improve accuracy.
 * - Accuracy and the fallback ratios are null (not zero) when their denominator is empty, so an empty system cannot
 *   look perfect and cannot look broken.
 * - The fallback rate is the complement of the would-reuse fraction: the share of observed plan rules that still
 *   run at Root.
 * Execution flow:
 * 1. Add up the grouped counts overall and per code verdict.
 * 2. Derive accuracy, incorrect-reuse count and the plan-based ratios.
 * Failure cases:
 * - None; empty input yields zero counts and null ratios.
 * Side effects:
 * - Pure function: no persistence and no external calls.
 */
export function buildShadowMetrics(input: {
  groups: readonly ShadowGroupCount[];
  plans: ShadowPlanTotals;
  generatedAt: Date;
}): ShadowMetrics {
  const totals = { match: 0, mismatch: 0, notComparable: 0, unresolved: 0 };
  const byVerdict = new Map<
    CodeRuleVerdict,
    ShadowMetrics["byCodeVerdict"][number]
  >();
  for (const verdict of Object.values(CODE_RULE_VERDICTS)) {
    byVerdict.set(verdict, {
      codeVerdict: verdict,
      wouldReuseRules: 0,
      match: 0,
      mismatch: 0,
      notComparable: 0,
      unresolved: 0,
    });
  }
  for (const group of input.groups) {
    const row = byVerdict.get(group.codeVerdict);
    if (!row) continue;
    row.wouldReuseRules += group.count;
    if (group.shadowOutcome === SHADOW_OUTCOMES.MATCH) {
      row.match += group.count;
      totals.match += group.count;
    } else if (group.shadowOutcome === SHADOW_OUTCOMES.MISMATCH) {
      row.mismatch += group.count;
      totals.mismatch += group.count;
    } else if (group.shadowOutcome === SHADOW_OUTCOMES.NOT_COMPARABLE) {
      row.notComparable += group.count;
      totals.notComparable += group.count;
    } else {
      row.unresolved += group.count;
      totals.unresolved += group.count;
    }
  }
  const wouldReuseRules =
    totals.match + totals.mismatch + totals.notComparable + totals.unresolved;
  const wouldReuseFraction = ratio(
    wouldReuseRules,
    input.plans.observedPlanRules,
  );
  return {
    shadowComparisons: totals.match + totals.mismatch,
    wouldReuseRules,
    match: totals.match,
    mismatch: totals.mismatch,
    notComparable: totals.notComparable,
    unresolved: totals.unresolved,
    incorrectReuseCount: totals.mismatch,
    decisionAccuracy: ratio(totals.match, totals.match + totals.mismatch),
    conservativeFallbackRate:
      wouldReuseFraction === null ? null : 1 - wouldReuseFraction,
    rulesWouldReuseFraction: wouldReuseFraction,
    observedReassessments: input.plans.observedReassessments,
    observedPlanRules: input.plans.observedPlanRules,
    byCodeVerdict: [...byVerdict.values()].filter(
      (row) => row.wouldReuseRules > 0,
    ),
    generatedAt: input.generatedAt.toISOString(),
  };
}
