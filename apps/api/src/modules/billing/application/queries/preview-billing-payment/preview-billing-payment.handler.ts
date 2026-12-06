import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";
import {
  BILLING_ORDER_STATUSES,
  PAYMENT_RECONCILIATION_STATUSES,
  PAYMENT_RECONCILIATION_REASONS,
} from "@lcsp/contracts/billing";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { PreviewBillingPaymentQuery } from "./preview-billing-payment.query.js";

@QueryHandler(PreviewBillingPaymentQuery)
export class PreviewBillingPaymentHandler implements IQueryHandler<PreviewBillingPaymentQuery> {
  constructor(private readonly prisma: PrismaService) {}
  /**
   * Business purpose: Show the exact customer and entitlement an Admin is about to credit.
   * Business rules:
   * - Admin-only transport supplies an exact code and current payment version; financial facts come from persistence.
   * - Only unresolved incoming payments and eligible same-owner, same-amount orders may preview.
   * Execution flow:
   * 1. Read the completed payment and exact order with its safe owner identity.
   * 2. Validate eligibility and return read-only financial facts; confirmation revalidates in its own transaction.
   * Failure cases:
   * - Missing records, stale versions, outgoing transfers, owner conflicts or amount differences reject the preview.
   * Side effects:
   * - Read-only database queries; no reservations, wallet writes or transfers.
   */
  async execute(query: PreviewBillingPaymentQuery) {
    const payment = await this.prisma.paymentTransaction.findFirst({
      where: { id: query.paymentId, processingComplete: true },
    });
    if (!payment) throw new Error("PAYMENT_NOT_FOUND");
    if (
      payment.reconciliationVersion !== query.expectedVersion ||
      [
        PAYMENT_RECONCILIATION_STATUSES.MATCHED,
        PAYMENT_RECONCILIATION_STATUSES.DUPLICATE,
        PAYMENT_RECONCILIATION_STATUSES.REJECTED,
      ].some((status) => status === payment.reconciliationStatus)
    )
      throw new Error("RECONCILIATION_VERSION_CONFLICT");
    const order = await this.prisma.billingOrder.findUnique({
      where: { paymentCode: query.paymentCode },
      include: { user: { select: { displayName: true, email: true } } },
    });
    if (!order) throw new Error("BILLING_ORDER_NOT_FOUND");
    if (
      payment.reconciliationReason ===
        PAYMENT_RECONCILIATION_REASONS.INBOUND_REQUIRED ||
      ![
        BILLING_ORDER_STATUSES.PENDING_PAYMENT,
        BILLING_ORDER_STATUSES.PENDING_RECONCILIATION,
        BILLING_ORDER_STATUSES.EXPIRED,
      ].some((status) => status === order.status)
    )
      throw new Error("BILLING_ORDER_NOT_ELIGIBLE");
    if (
      (payment.userId && payment.userId !== order.userId) ||
      (payment.billingOrderId && payment.billingOrderId !== order.id)
    )
      throw new Error("BILLING_RECONCILIATION_OWNERSHIP_CONFLICT");
    if (payment.amountMinorUnits !== order.amountMinorUnits)
      throw new Error("BILLING_AMOUNT_MISMATCH");
    // Amounts and owner come from the selected order, never client-entered credit values.
    return {
      amountVnd: payment.amountMinorUnits.toString(),
      order: {
        id: order.id,
        paymentCode: order.paymentCode,
        amountVnd: order.amountMinorUnits.toString(),
        creditUnits: order.creditUnits.toString(),
        status: order.status,
        account: order.user,
      },
    };
  }
}
