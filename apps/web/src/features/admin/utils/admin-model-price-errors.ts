import { BILLING_ERROR_CODES } from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";

/**
 * Business purpose: Explain a failed price save without leaking raw server diagnostics.
 * Business rules:
 * - Only canonical pricing codes select domain feedback; transport or unknown failures remain unconfirmed saves.
 * Execution flow: 1. Read the propagated error code. 2. Map interval, state and rate failures. 3. Default to retry guidance.
 * Failure cases:
 * - Network timeouts and unrecognized exceptions return unconfirmed-save guidance without exposing server diagnostics.
 * Side effects:
 * - Pure message-key selection; no request or persistence.
 */
export function modelPriceErrorMessage(error: unknown): MessageKey {
  switch (error instanceof Error ? error.message : undefined) {
    case BILLING_ERROR_CODES.modelPricingOverlapConflict:
      return "pages.admin.aiConfiguration.overlapError";
    case BILLING_ERROR_CODES.modelPricingInvalidInterval:
      return "pages.admin.aiConfiguration.intervalPriceError";
    case BILLING_ERROR_CODES.modelPricingNotFound:
    case BILLING_ERROR_CODES.modelPricingInvalidState:
      return "pages.admin.aiConfiguration.stalePriceError";
    case BILLING_ERROR_CODES.modelPricingIncompleteRates:
      return "pages.admin.aiConfiguration.incompletePriceError";
    case BILLING_ERROR_CODES.idempotencyConflict:
      return "pages.admin.aiConfiguration.identityPriceError";
    default:
      return "pages.admin.aiConfiguration.connectionPriceError";
  }
}
