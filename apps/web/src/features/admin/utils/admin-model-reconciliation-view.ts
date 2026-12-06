import {
  ADMISSION_STATES,
  PROVIDER_REJECTION_REASONS,
  BILLING_INTEGRITY_REASONS,
  BILLING_ERROR_CODES,
  RECONCILIATION_CASE_STATES,
  type BillingReconciliationCaseItem,
} from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";

export const RECONCILIATION_IMPACTS = {
  held: "HELD",
  released: "RELEASED",
  unknown: "UNKNOWN",
} as const;
/**
 * Business purpose: Explain a reconciliation case using persisted execution state rather than its financial exposure amount.
 * Business rules:
 * - PRICING_PENDING is completed work; missing totals remain unknown, never inferred from exposure.
 * - Interrupted transport releases capacity but keeps financial review open; replacement-lease Resume may incur another provider charge. Unknown states do not claim the customer can proceed; a held call explains only same-wallet AI waiting, never an account ban.
 * Execution flow:
 * 1. Classify the admission's physical slot state. 2. Map recorded reasons to business copy.
 * Failure cases:
 * - Missing names and unrecognized reasons display neutral labels without leaking resource IDs.
 * Side effects:
 * - Pure presentation mapping; no financial state change.
 */
export function reconciliationView(
  item: Pick<BillingReconciliationCaseItem, "admission" | "operational"> & Partial<Pick<BillingReconciliationCaseItem, "state">>,
) {
  // Financial review can stay open while the provider call has already ended.
  const state = item.admission.state;
  const integrityHold = (state === ADMISSION_STATES.DISPATCH_UNKNOWN || state === ADMISSION_STATES.OUTCOME_UNKNOWN) && item.state === RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW;
  const held = integrityHold || [
    ADMISSION_STATES.ADMITTED,
    ADMISSION_STATES.IN_FLIGHT,
    ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
  ].some(candidate => candidate === state);
  // Financial uncertainty no longer occupies physical capacity; it still needs reconciliation.
  const interrupted = !integrityHold && (state === ADMISSION_STATES.DISPATCH_UNKNOWN || state === ADMISSION_STATES.OUTCOME_UNKNOWN);
  const released = [
    ADMISSION_STATES.DISPATCH_UNKNOWN,
    ADMISSION_STATES.OUTCOME_UNKNOWN,
    ADMISSION_STATES.PRICING_PENDING,
    ADMISSION_STATES.USAGE_PENDING,
    ADMISSION_STATES.SETTLED,
    ADMISSION_STATES.CONFIRMED_NO_USAGE,
    ADMISSION_STATES.EXPIRED,
    ADMISSION_STATES.REVOKED,
    ADMISSION_STATES.REJECTED,
    ADMISSION_STATES.COMPENSATED,
  ].some(candidate => candidate === state);
  const impact = held
    ? RECONCILIATION_IMPACTS.held
    : released
      ? RECONCILIATION_IMPACTS.released
      : RECONCILIATION_IMPACTS.unknown;
  const priceReason =
    state === ADMISSION_STATES.PRICING_PENDING ||
    item.operational?.reason ===
      BILLING_INTEGRITY_REASONS.missingPinnedTariffSnapshot ||
    item.operational?.reason ===
      BILLING_ERROR_CODES.modelPricingIncompleteRates ||
    item.operational?.reason ===
      BILLING_INTEGRITY_REASONS.unsupportedPricedBucket;
  // A financial review label must not be mistaken for account suspension or an active provider call.
  const activeCall = state === ADMISSION_STATES.ADMITTED || state === ADMISSION_STATES.IN_FLIGHT;
  const status = state === ADMISSION_STATES.USAGE_PENDING ? "usagePending" : state === ADMISSION_STATES.PRICING_PENDING ? "pricing" : activeCall ? "inProgress" : interrupted ? "waitingOutcome" : held ? "waitingOutcome" : released ? "resolvedStatus" : "unknownImpact";
  const hint = state === ADMISSION_STATES.USAGE_PENDING ? "usagePendingHint" : state === ADMISSION_STATES.PRICING_PENDING ? "pricingHint" : activeCall ? "runningHint" : interrupted ? "interruptedHint" : held ? "heldHint" : released ? "resolvedHint" : "unknownImpact";
  const reasonKey = state === ADMISSION_STATES.USAGE_PENDING ? "missingUsage" : item.operational?.reason === BILLING_INTEGRITY_REASONS.missingPinnedTariffSnapshot ? "missingPrice" : item.operational?.reason === BILLING_ERROR_CODES.modelPricingIncompleteRates ? "incompletePrice" : item.operational?.reason === BILLING_INTEGRITY_REASONS.unsupportedPricedBucket ? "unsupportedPrice" : priceReason
    ? "pricing"
    : state === ADMISSION_STATES.DISPATCH_UNKNOWN
      ? "timeout"
      : state === ADMISSION_STATES.OUTCOME_UNKNOWN
        ? "missingUsage"
        : state === ADMISSION_STATES.CONFIRMED_NO_USAGE
          ? item.operational?.reason ===
            PROVIDER_REJECTION_REASONS.quotaExceeded
            ? "quota"
            : "noUsage"
          : "review";
  return {
    impact,
    statusKey: `pages.admin.modelReconciliation.workspace.${status}` as MessageKey,
    hintKey: `pages.admin.modelReconciliation.workspace.${hint}` as MessageKey,
    impactKey:
      `pages.admin.modelReconciliation.workspace.${held ? "held" : released ? "released" : "unknownImpact"}` as MessageKey,
    reasonKey:
      `pages.admin.modelReconciliation.workspace.${reasonKey}` as MessageKey,
    customer:
      item.operational?.customerName ||
      resolveAppMessage(
        "pages.admin.modelReconciliation.workspace.customerUnknown",
      ),
    assessment:
      item.operational?.assessmentName ||
      resolveAppMessage(
        "pages.admin.modelReconciliation.workspace.assessmentUnknown",
      ),
    model:
      item.operational?.resolvedModel ??
      resolveAppMessage("pages.admin.modelReconciliation.none"),
    pricingPending: state === ADMISSION_STATES.PRICING_PENDING,
  };
}
