import type { ReassessmentOptions } from "@lcsp/contracts/assessment-domain";

/**
 * Business purpose: Name a legal version the way the customer knows it, from the choices they were offered.
 * Business rules:
 * - Looks in the base, current and earlier versions; the plan only carries ids, which are never shown.
 * Execution flow:
 * 1. Search the base, current and earlier versions for the id.
 * Failure cases:
 * - Returns null when the id is none of them, so the screen can omit the label instead of showing an id.
 * Side effects:
 * - Pure calculation.
 */
export function ruleSetLabel(
  options: ReassessmentOptions,
  ruleSetVersionId: string,
): string | null {
  const known = [
    options.baseRuleSet,
    ...(options.currentRuleSet ? [options.currentRuleSet] : []),
    ...options.historicalRuleSets,
  ];
  return known.find((ruleSet) => ruleSet.id === ruleSetVersionId)?.version ?? null;
}

/**
 * Business purpose: Name a rule by its concept so unmapped rules are recognisable without technical ids.
 * Business rules:
 * - Falls back to the rule id only when the catalog has no readable name for it.
 * Execution flow:
 * 1. Find the rule in the base catalog and return its concept.
 * Failure cases:
 * - An unknown or unnamed rule returns its id.
 * Side effects:
 * - Pure calculation.
 */
export function ruleConceptLabel(
  options: ReassessmentOptions,
  assessmentRuleId: string,
): string {
  const concept = options.rules.find(
    (rule) => rule.assessmentRuleId === assessmentRuleId,
  )?.concept;
  return concept || assessmentRuleId;
}
