import {
  CODE_REUSE_MODES,
  type CodeReuseMode,
} from "@lcsp/contracts/assessment-domain";

/**
 * Business purpose: Decide whether a reassessment plan analyses a code change per rule at all (D8 rollout).
 * Business rules:
 * - OFF keeps the historical behaviour: a changed repository blocks reuse for every rule and nothing is analysed.
 * - SHADOW and ENFORCED analyse the change and record per-rule verdicts in the plan.
 * Execution flow:
 * 1. Return true for every mode except OFF.
 * Failure cases:
 * - None: every contract mode maps to a decision.
 * Side effects:
 * - Pure function.
 */
export function codeImpactAnalysisEnabled(mode: CodeReuseMode): boolean {
  return mode !== CODE_REUSE_MODES.OFF;
}

/**
 * Business purpose: Decide whether decisions about changed code may count as reusable in the customer's estimate.
 * Business rules:
 * - Only ENFORCED lets code verdicts reduce the work; SHADOW records what would be reused without promising it, and
 *   legal-only reuse on unchanged repositories is unaffected by this switch.
 * Execution flow:
 * 1. Return true only for ENFORCED.
 * Failure cases:
 * - None: every contract mode maps to a decision.
 * Side effects:
 * - Pure function.
 */
export function codeReuseCountsTowardEstimate(mode: CodeReuseMode): boolean {
  return mode === CODE_REUSE_MODES.ENFORCED;
}
