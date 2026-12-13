import { REASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment-domain";
import type { MessageKey } from "@lcsp/i18n";

import { ApiRequestError } from "@/lib/api/api-request";

import {
  REASSESSMENT_PROBLEM_MESSAGE_KEYS,
  REASSESSMENT_REPREVIEW_CODES,
} from "../config/reassessment.config";

const GENERIC_ERROR_KEY: MessageKey = "assessment.reassessment.errors.generic";

/**
 * Business purpose: Tell the customer, in plain words, why a reassessment step was refused.
 * Business rules:
 * - Known refusals map to specific guidance; anything else gets one generic retry message and never exposes codes.
 * Execution flow:
 * 1. Read the refusal code from an API error. 2. Look up its customer message.
 * Failure cases:
 * - Codes this screen has no wording for, and non-API errors, resolve to the generic message.
 * Side effects:
 * - Pure calculation.
 */
export function reassessmentErrorMessageKey(error: unknown): MessageKey {
  if (!(error instanceof ApiRequestError)) return GENERIC_ERROR_KEY;
  return REASSESSMENT_PROBLEM_MESSAGE_KEYS[error.problemCode] ?? GENERIC_ERROR_KEY;
}

/**
 * Business purpose: Decide when a refusal means the reviewed plan is dead and the customer must preview again.
 * Business rules:
 * - Expired, missing, altered or already-used plans can never be confirmed, so retrying the same click is pointless.
 * Execution flow:
 * 1. Compare the refusal code with the plan-ending codes.
 * Failure cases:
 * - Non-API errors never require a new preview.
 * Side effects:
 * - Pure calculation.
 */
export function requiresNewPreview(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    REASSESSMENT_REPREVIEW_CODES.has(error.problemCode)
  );
}

/**
 * Business purpose: Recognise that the assessment simply is not finished, so the screen explains that instead of
 * offering a retry that cannot succeed.
 * Business rules:
 * - Only the base-not-eligible refusal counts.
 * Execution flow:
 * 1. Compare the refusal code.
 * Failure cases:
 * - Non-API errors are not "not eligible".
 * Side effects:
 * - Pure calculation.
 */
export function isBaseNotEligible(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.problemCode === REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE
  );
}
