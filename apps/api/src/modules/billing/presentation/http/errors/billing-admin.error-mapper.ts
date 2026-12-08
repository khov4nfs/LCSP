import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { BILLING_RECONCILIATION_ERROR_CODES } from "@lcsp/contracts/billing";
import { BILLING_ERROR_CODES } from "@lcsp/contracts/billing";

/**
 * Business purpose: Translate payment decision failures into safe Admin-facing problems.
 * Business rules:
 * - Missing payments or order selectors produce a not-found response; conflicts never expose persistence internals.
 * Execution flow:
 * 1. Match known business errors and emit the canonical problem with its correct HTTP status.
 * Failure cases:
 * - Unknown failures propagate to the global masked exception filter.
 * Side effects:
 * - Throws an HTTP problem; no persistence writes.
 */
export function toBillingAdminProblem(
  error: unknown,
  correlationId: string,
): never {
  const code = error instanceof Error ? error.message : "INTERNAL_ERROR";
  const mapped = code.startsWith("BILLING_REPORTING_INVALID_INPUT")
    ? ([BILLING_ERROR_CODES.validationFailed, 400] as const)
    : code === "PAYMENT_NOT_FOUND" || code === "BILLING_ORDER_NOT_FOUND"
      ? ([BILLING_RECONCILIATION_ERROR_CODES.paymentNotFound, 404] as const)
      : code === "RATIONALE_REQUIRED"
        ? ([BILLING_RECONCILIATION_ERROR_CODES.rationaleRequired, 400] as const)
        : code === "BILLING_RECONCILIATION_OWNERSHIP_CONFLICT"
          ? ([
              BILLING_RECONCILIATION_ERROR_CODES.ownershipConflict,
              409,
            ] as const)
          : code === "BILLING_ORDER_NOT_ELIGIBLE"
            ? ([
                BILLING_RECONCILIATION_ERROR_CODES.orderNotEligible,
                409,
              ] as const)
            : code === "BILLING_AMOUNT_MISMATCH"
              ? ([
                  BILLING_RECONCILIATION_ERROR_CODES.amountMismatch,
                  422,
                ] as const)
              : code === "RECONCILIATION_VERSION_CONFLICT" ||
                  code === "BILLING_ORDER_STATE_CONFLICT"
                ? ([
                    BILLING_RECONCILIATION_ERROR_CODES.staleDecision,
                    409,
                  ] as const)
                : null;
  if (!mapped) {
    if (error instanceof Error) throw error;
    throw new Error("INTERNAL_ERROR", { cause: error });
  }
  throw problemException(mapped[0], correlationId, { status: mapped[1] });
}
