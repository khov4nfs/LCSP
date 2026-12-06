import { PAYMENT_RECONCILIATION_REASONS } from "@lcsp/contracts/billing";
import type { PaymentReconciliationReason } from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";

// Preserve the stored reason; null evidence uses a separate unknown label in the dialog.
export const PAYMENT_REASON_LABELS = {
  [PAYMENT_RECONCILIATION_REASONS.INBOUND_REQUIRED]:
    "pages.admin.billing.details.reasons.INBOUND_REQUIRED",
  [PAYMENT_RECONCILIATION_REASONS.UNMATCHED_PAYMENT_CODE]:
    "pages.admin.billing.details.reasons.UNMATCHED_PAYMENT_CODE",
  [PAYMENT_RECONCILIATION_REASONS.AMBIGUOUS_ORDER_MATCH]:
    "pages.admin.billing.details.reasons.AMBIGUOUS_ORDER_MATCH",
  [PAYMENT_RECONCILIATION_REASONS.UNDERPAYMENT]:
    "pages.admin.billing.details.reasons.UNDERPAYMENT",
  [PAYMENT_RECONCILIATION_REASONS.OVERPAYMENT]:
    "pages.admin.billing.details.reasons.OVERPAYMENT",
  [PAYMENT_RECONCILIATION_REASONS.EXPIRED_ORDER]:
    "pages.admin.billing.details.reasons.EXPIRED_ORDER",
  [PAYMENT_RECONCILIATION_REASONS.OWNERSHIP_CONFLICT]:
    "pages.admin.billing.details.reasons.OWNERSHIP_CONFLICT",
  [PAYMENT_RECONCILIATION_REASONS.RECOVERABLE_EXCEPTION]:
    "pages.admin.billing.details.reasons.RECOVERABLE_EXCEPTION",
  [PAYMENT_RECONCILIATION_REASONS.DUPLICATE_PROVIDER_TRANSACTION]:
    "pages.admin.billing.details.reasons.DUPLICATE_PROVIDER_TRANSACTION",
} as const satisfies Record<PaymentReconciliationReason, MessageKey>;

export const PAYMENT_DETAIL_KEYS = {
  title: "pages.admin.billing.details.title",
  description: "pages.admin.billing.details.description",
  customer: "pages.admin.billing.details.customer",
  payment: "pages.admin.billing.details.payment",
  order: "pages.admin.billing.details.order",
  reconciliation: "pages.admin.billing.details.reconciliation",
  providerReference: "pages.admin.billing.details.providerReference",
  paymentCode: "pages.admin.billing.details.paymentCode",
  receivedAmount: "pages.admin.billing.details.receivedAmount",
  orderAmount: "pages.admin.billing.details.orderAmount",
  receivedAt: "pages.admin.billing.details.receivedAt",
  reconciledAt: "pages.admin.billing.details.reconciledAt",
  reason: "pages.admin.billing.details.reason",
  noReason: "pages.admin.billing.details.noReason",
  technical: "pages.admin.billing.details.technical",
  paymentId: "pages.admin.billing.details.paymentId",
  orderId: "pages.admin.billing.details.orderId",
} as const satisfies Record<string, MessageKey>;
