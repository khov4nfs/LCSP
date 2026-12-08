import { ApiRequestError } from "@/lib/api/api-request";
import { RULE_SET_REACTIVATION_ERROR_KEYS } from "../config/rule-set-lifecycle.config";

/**
 * Business purpose: Translate a backend Rule Set reactivation API error into an explicit localized `@lcsp/i18n` message key.
 *
 * Business rules:
 * - Known server problem codes (e.g., `TARGET_NOT_ELIGIBLE`, `PREPARATION_IN_PROGRESS`, `EXPECTED_ACTIVE_MISMATCH`) map to concrete precondition guidance.
 * - Unrecognized or non-API errors fall back cleanly to the generic reactivation failure key without exposing internal metadata.
 *
 * Execution flow:
 * 1. Inspect the error instance and extract `problemCode`.
 * 2. Resolve the mapped message key from `RULE_SET_REACTIVATION_ERROR_KEYS` or fall back to generic error key.
 *
 * Failure cases:
 * - Missing error or unknown code returns `"pages.complianceRuleSets.reactivation.errors.generic"`.
 *
 * Side effects:
 * - Pure key lookup; no side effects.
 */
export function resolveRuleSetReactivationErrorKey(error: unknown): string {
  if (!(error instanceof ApiRequestError)) {
    return "pages.complianceRuleSets.reactivation.errors.generic";
  }
  return (
    RULE_SET_REACTIVATION_ERROR_KEYS[error.problemCode] ??
    "pages.complianceRuleSets.reactivation.errors.generic"
  );
}
