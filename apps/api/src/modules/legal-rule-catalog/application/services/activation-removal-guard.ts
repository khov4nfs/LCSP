import { LEGAL_RULE_CATALOG_ERRORS as E } from "@lcsp/contracts/legal-rule-catalog";
import { catalogFailure } from "./legal-rule-catalog-shared.js";

/**
 * Business purpose: Stop a publication from silently dropping Assessment Rules that the current ACTIVE Rule Set applies to new assessments.
 *
 * Business rules:
 * - Because every publication is a full snapshot of the selected results, any rule present in ACTIVE but absent from the candidate is a removal.
 * - An Admin may proceed only by explicitly acknowledging the removals in the same request.
 * - No removals, or no ACTIVE version to compare with, never requires acknowledgement.
 *
 * Execution flow:
 * 1. Read the removed count of the diff against ACTIVE.
 * 2. Reject when it is above zero and the request did not carry `acknowledgeRemovals: true`.
 *
 * Failure cases:
 * - Rejects with LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED (HTTP 422); the caller's transaction rolls back and ACTIVE is unchanged.
 *
 * Side effects:
 * - None beyond throwing a typed problem.
 */
export function assertRemovalsAcknowledged(
  diff: { removed: number },
  acknowledged: boolean | undefined,
  correlationId: string,
): void {
  if (diff.removed > 0 && acknowledged !== true)
    catalogFailure(E.REMOVAL_ACKNOWLEDGEMENT_REQUIRED, correlationId, 422);
}
