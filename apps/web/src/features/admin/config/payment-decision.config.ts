import { BILLING_RECONCILIATION_ERROR_CODES } from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { BILLING_RECONCILIATION_ACTIONS } from "@lcsp/contracts/billing";

// Three explicit choices reveal the available decisions without opening a dropdown.
export const PAYMENT_DECISION_OPTIONS = [
  {
    value: BILLING_RECONCILIATION_ACTIONS.SETTLE,
    labelKey: "pages.admin.billing.decision.creditShort",
  },
  {
    value: BILLING_RECONCILIATION_ACTIONS.RECORD_REFUND,
    labelKey: "pages.admin.billing.decision.refundShort",
  },
  {
    value: BILLING_RECONCILIATION_ACTIONS.REJECT,
    labelKey: "pages.admin.billing.decision.rejectShort",
  },
] as const satisfies readonly { value: string; labelKey: MessageKey }[];
// Explain the actual rejected guard without displaying internal server messages.
export const PAYMENT_DECISION_ERROR_KEYS: Record<string, MessageKey> = {
  [BILLING_RECONCILIATION_ERROR_CODES.staleDecision]:
    "pages.admin.billing.decision.stale",
  [BILLING_RECONCILIATION_ERROR_CODES.amountMismatch]:
    "pages.admin.billing.decision.mismatch",
  [BILLING_RECONCILIATION_ERROR_CODES.paymentNotFound]:
    "pages.admin.billing.decision.notFound",
  [BILLING_RECONCILIATION_ERROR_CODES.ownershipConflict]:
    "pages.admin.billing.decision.ownerConflict",
  [BILLING_RECONCILIATION_ERROR_CODES.orderNotEligible]:
    "pages.admin.billing.decision.ineligible",
};
