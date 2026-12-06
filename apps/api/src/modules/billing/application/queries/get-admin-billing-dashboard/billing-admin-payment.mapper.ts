import type { Prisma } from "@prisma/client";
import type { BillingAdminPaymentRow } from "@lcsp/contracts/billing";

export const BILLING_ADMIN_PAYMENT_RELATIONS = {
  user: { select: { id: true, email: true, displayName: true } },
  billingOrder: {
    select: {
      id: true,
      paymentCode: true,
      status: true,
      creditUnits: true,
      // Read the original order price independently from the provider transfer amount.
      amountMinorUnits: true,
      user: { select: { id: true, email: true, displayName: true } },
    },
  },
} satisfies Prisma.PaymentTransactionInclude;

export type BillingAdminPaymentRecord = Prisma.PaymentTransactionGetPayload<{
  include: typeof BILLING_ADMIN_PAYMENT_RELATIONS;
}>;

/**
 * Business purpose: Project safe payment and order facts for Admin read-only comparison.
 * Business rules:
 * - Preserve received transfer amount and original order amount separately; never infer either from credit units.
 * - Prefer the linked order owner and exclude webhook secrets and payloads.
 * Execution flow:
 * 1. Resolve the recorded account relationship.
 * 2. Serialize validated identifiers, timestamps, financial amounts and reconciliation facts.
 * Failure cases:
 * - Missing linked orders or accounts remain null rather than invented matches.
 * Side effects:
 * - Pure projection; no payment, order or wallet writes.
 */
export function toBillingAdminPaymentRow(
  payment: BillingAdminPaymentRecord,
): BillingAdminPaymentRow {
  const account = payment.billingOrder?.user ?? payment.user ?? null;
  return {
    id: payment.id,
    provider: payment.provider,
    providerTransactionId: payment.providerTransactionId,
    amountVnd: payment.amountMinorUnits.toString(),
    reconciliationStatus: payment.reconciliationStatus,
    reconciliationReason: payment.reconciliationReason,
    receivedAt: payment.receivedAt.toISOString(),
    reconciledAt: payment.reconciledAt?.toISOString() ?? null,
    account: account
      ? {
          userId: account.id,
          email: account.email,
          displayName: account.displayName,
        }
      : null,
    order: payment.billingOrder
      ? {
          id: payment.billingOrder.id,
          paymentCode: payment.billingOrder.paymentCode,
          status: payment.billingOrder.status,
          creditUnits: payment.billingOrder.creditUnits.toString(),
          amountVnd: payment.billingOrder.amountMinorUnits?.toString() ?? null,
        }
      : null,
  };
}
