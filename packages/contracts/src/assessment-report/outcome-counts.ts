import {
  RULE_DECISION_OUTCOMES,
  ruleDecisionOutcomeOf,
  type RuleDecisionApplicability,
  type RuleDecisionComplianceOutcome,
  type RuleDecisionOutcome,
} from "../assessment/agentic-runtime.ts";

import {
  ASSESSMENT_REPORT_SUMMARY_STATEMENTS,
  type AssessmentReportSummaryStatement,
} from "./constants.ts";

/** One counter per presented rule outcome, keyed by the `outcomeSummary` field names. */
export type ReportOutcomeCounts = {
  applicableCompliant: number;
  applicableNonCompliant: number;
  notApplicable: number;
  insufficientEvidence: number;
};

/**
 * Total on purpose: adding a `RuleDecisionOutcome` without choosing its counter is a compile error, so an
 * unsettled rule can never fall into a catch-all bucket.
 */
const COUNTER_BY_OUTCOME: Record<
  RuleDecisionOutcome,
  keyof ReportOutcomeCounts
> = {
  [RULE_DECISION_OUTCOMES.NOT_APPLICABLE]: "notApplicable",
  [RULE_DECISION_OUTCOMES.COMPLIANT]: "applicableCompliant",
  [RULE_DECISION_OUTCOMES.NON_COMPLIANT]: "applicableNonCompliant",
  [RULE_DECISION_OUTCOMES.INSUFFICIENT_EVIDENCE]: "insufficientEvidence",
};

/**
 * Business purpose: Count accepted rule decisions by presented outcome, the single place where a report summary,
 * its integrity check and the customer-facing executive text get their numbers.
 *
 * Business rules:
 * - Every decision lands in exactly one of the four outcomes; `INSUFFICIENT_EVIDENCE` is counted on its own and is
 *   never folded into compliant or non-compliant.
 * - A corrupt applicable decision without a compliance value is not counted; it fails loudly.
 *
 * Execution flow:
 * 1. Start every counter at zero.
 * 2. Classify each decision with `ruleDecisionOutcomeOf` and increment its counter.
 *
 * Failure cases:
 * - Throws when a decision cannot be classified, so a report is never published with a silently wrong total.
 *
 * Side effects:
 * - Pure; nothing is persisted.
 */
export function countReportOutcomes(
  decisions: Iterable<{
    applicability: RuleDecisionApplicability;
    compliance: RuleDecisionComplianceOutcome | null;
  }>,
): ReportOutcomeCounts {
  const counts: ReportOutcomeCounts = {
    applicableCompliant: 0,
    applicableNonCompliant: 0,
    notApplicable: 0,
    insufficientEvidence: 0,
  };
  for (const decision of decisions) {
    counts[COUNTER_BY_OUTCOME[ruleDecisionOutcomeOf(decision)]] += 1;
  }
  return counts;
}

/**
 * Business purpose: Choose the honest one-line headline for a report summary, so a report never claims "no
 * non-compliant findings" while some rules could not be determined.
 *
 * Business rules:
 * - Any non-compliant rule makes the headline "non-compliant findings present", regardless of other rules.
 * - With none, undetermined rules downgrade the headline from a clean result to "no non-compliant findings, but
 *   some rules could not be determined".
 * - Only a summary with neither claims a clean "no non-compliant findings".
 *
 * Execution flow:
 * 1. Check non-compliant findings first, then undetermined rules, then fall through to the clean headline.
 *
 * Failure cases:
 * - None; every count combination yields exactly one headline.
 *
 * Side effects:
 * - Pure; nothing is persisted.
 */
export function reportSummaryStatementOf(
  counts: Pick<
    ReportOutcomeCounts,
    "applicableNonCompliant" | "insufficientEvidence"
  >,
): AssessmentReportSummaryStatement {
  if (counts.applicableNonCompliant > 0) {
    return ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NON_COMPLIANT_FINDINGS_PRESENT;
  }
  if (counts.insufficientEvidence > 0) {
    return ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS_WITH_UNDETERMINED_RULES;
  }
  return ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS;
}

/**
 * Business purpose: Identify when the report can state that its assessed scope yielded no non-compliance findings.
 * Business rules:
 * - At least one rule must be resolved, and no reported rule may be non-compliant or undetermined.
 * Execution flow:
 * 1. Check for at least one compliant or not-applicable rule.
 * 2. Exclude reports with non-compliant or insufficient-evidence outcomes.
 * Failure cases:
 * - Empty or unresolved outcomes return false and retain the recorded risk status.
 * Side effects:
 * - Pure presentation predicate; no risk score or statutory classification is assigned.
 */
export function hasOnlyCompliantOrNotApplicableOutcomes(
  counts: ReportOutcomeCounts,
): boolean {
  return (
    counts.applicableCompliant + counts.notApplicable > 0 &&
    counts.applicableNonCompliant === 0 &&
    counts.insufficientEvidence === 0
  );
}
