import {
  CARRY_FORWARD_OUTCOMES,
  type CarryForwardReport,
  type CarryForwardRuleReport,
} from "@lcsp/contracts/legal-rule-catalog";

/**
 * Business purpose: Name the localized label of a rule's carry-forward outcome, so an Admin never reads a raw status code.
 *
 * Business rules:
 * - Every outcome has its own EN and VI wording under the catalog message namespace.
 *
 * Execution flow:
 * 1. Build the message key for the outcome.
 *
 * Failure cases:
 * - None; the key is resolved by the shared message resolver.
 *
 * Side effects:
 * - None: a pure mapping that reads and writes nothing.
 */
export const carryForwardOutcomeKey = (outcome: string) =>
  `carryForward.outcome.${outcome}`;

/**
 * Business purpose: Name the localized explanation of why a cited provision stopped a rule from being carried.
 *
 * Business rules:
 * - Each kind of provision change has its own wording; no locator or raw code is shown.
 *
 * Execution flow:
 * 1. Build the message key for the change.
 *
 * Failure cases:
 * - None; a code without its own wording resolves through the shared message fallback instead of failing.
 *
 * Side effects:
 * - None: a pure mapping that reads and writes nothing.
 */
export const carryForwardChangeKey = (change: string) =>
  `carryForward.change.${change}`;

/**
 * Business purpose: Name the localized reason an import could not match a rule, falling back to a general reason for an unknown code.
 *
 * Business rules:
 * - Only the reasons the API defines have specific wording; anything else, or no reason, gets the general wording instead of a raw code.
 *
 * Execution flow:
 * 1. Use the reason's own key when it is a known reason, otherwise the default key.
 *
 * Failure cases:
 * - None; unknown or missing reasons resolve to the default.
 *
 * Side effects:
 * - None: a pure mapping that reads and writes nothing.
 */
export function carryForwardUnmatchedKey(reason: string | null | undefined) {
  return reason === "NOT_IN_CATALOG" ||
    reason === "SOURCE_TEXT_CHANGED" ||
    reason === "AMBIGUOUS"
    ? `carryForward.unmatched.${reason}`
    : "carryForward.unmatched.DEFAULT";
}

/**
 * Business purpose: List the rules an Admin still has to act on after a carry-forward, so finished rules do not bury them.
 *
 * Business rules:
 * - Carried rules and rules already up to date need nothing more; every other outcome needs preparation or a decision.
 * - The report's own order is kept so the list is stable between a check and a real run.
 *
 * Execution flow:
 * 1. Keep the rules whose outcome is neither carried nor already current.
 *
 * Failure cases:
 * - None; an empty report gives an empty list.
 *
 * Side effects:
 * - None: a pure filter that reads and writes nothing.
 */
export function rulesNeedingAttention(
  report: Pick<CarryForwardReport, "rules">,
): CarryForwardRuleReport[] {
  return report.rules.filter(
    (rule) =>
      rule.outcome !== CARRY_FORWARD_OUTCOMES.CARRIED &&
      rule.outcome !== CARRY_FORWARD_OUTCOMES.ALREADY_CURRENT,
  );
}
