import { REASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment-domain";
import { PROBLEM_KEYS } from "@lcsp/contracts/auth";
import { HttpStatus } from "@nestjs/common";
import { problemException } from "../../../../platform/http/filters/error.factory.js";

/**
 * Business purpose: Tell the customer to request a new preview when the reviewed legal state no longer applies.
 * Business rules:
 * - Preview confirmation and audit admission use the same conflict code and recovery text.
 * Execution flow:
 * 1. Build the localized HTTP conflict for the request correlation ID.
 * Failure cases:
 * - Callers throw this conflict before admitting work under a stale legal projection.
 * Side effects:
 * - Pure error construction.
 */
export function reassessmentLegalProjectionChanged(correlationId: string) {
  return problemException(
    REASSESSMENT_ERROR_CODES.LEGAL_PROJECTION_CHANGED,
    correlationId,
    {
      status: HttpStatus.CONFLICT,
      detailKey: PROBLEM_KEYS.reassessmentLegalProjectionChanged,
    },
  );
}

/**
 * Business purpose: Tell the customer to request a new preview when the code change sets a plan relied on are no longer
 * the stored, immutable comparisons.
 * Business rules:
 * - Same recovery as a changed legal projection: preview again; HTTP 409 with the code-projection problem code.
 * Execution flow:
 * 1. Build the HTTP conflict for the request correlation ID.
 * Failure cases:
 * - Callers throw this conflict before creating a reassessment from a stale code projection.
 * Side effects:
 * - Pure error construction.
 */
export function reassessmentCodeProjectionChanged(correlationId: string) {
  return problemException(
    REASSESSMENT_ERROR_CODES.CODE_PROJECTION_CHANGED,
    correlationId,
    { status: HttpStatus.CONFLICT },
  );
}
