import { QueryHandler } from "@nestjs/cqrs";
import type { IQueryHandler } from "@nestjs/cqrs";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { GetBillingReconciliationQuery } from "./get-billing-reconciliation.query.js";
import { BILLING_AUDIT_EVENT_TYPES } from "@lcsp/contracts/billing";

@QueryHandler(GetBillingReconciliationQuery)
export class GetBillingReconciliationHandler implements IQueryHandler<GetBillingReconciliationQuery> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Loads a completed payment decision and its verified receipt metadata.
   * Business rules:
   * - Pending callback ingress is excluded until worker reconciliation completes; existing Admin authorization remains required.
   * Execution flow:
   * 1. Read the completed payment. 2. Load its last Admin decision. 3. Return safe receipt and decision evidence.
   * Failure cases:
   * - Missing detail records and persistence failures retain the existing failure behavior.
   * Side effects:
   * - Read-only; no wallet balance, ledger entry or payment state is changed.
   */
  async execute(query: GetBillingReconciliationQuery) {
    const row = await this.prisma.paymentTransaction.findFirst({
      // Pending ingress must not become an Admin reconciliation decision.
      where: { id: query.paymentId, processingComplete: true },
      include: { billingOrder: true, user: true },
    });
    if (!row) throw new Error("PAYMENT_NOT_FOUND");
    // Existing audit storage carries refund evidence without adding a financial table or initiating refunds.
    const latest = await this.prisma.auditEvent.findFirst({
      where: {
        resourceId: row.id,
        eventType: {
          in: [
            BILLING_AUDIT_EVENT_TYPES.reconciliationSettled,
            BILLING_AUDIT_EVENT_TYPES.reconciliationDecided,
            BILLING_AUDIT_EVENT_TYPES.paymentRefundRecorded,
          ],
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const payload =
      latest?.payload &&
      typeof latest.payload === "object" &&
      !Array.isArray(latest.payload)
        ? latest.payload
        : null;
    return {
      decision: latest
        ? {
            rationale:
              typeof payload?.rationale === "string" ? payload.rationale : "",
            refundReference:
              typeof payload?.refundReference === "string"
                ? payload.refundReference
                : null,
            recordedAt: latest.createdAt.toISOString(),
          }
        : null,
      id: row.id,
      provider: row.provider,
      providerTransactionId: row.providerTransactionId,
      amountMinorUnits: row.amountMinorUnits.toString(),
      reconciliationStatus: row.reconciliationStatus,
      reconciliationReason: row.reconciliationReason,
      reconciliationVersion: row.reconciliationVersion,
      userId: row.userId,
      userEmail: row.user?.email ?? null,
      billingOrderId: row.billingOrderId,
      order: row.billingOrder
        ? {
            id: row.billingOrder.id,
            userId: row.billingOrder.userId,
            status: row.billingOrder.status,
            amountMinorUnits: row.billingOrder.amountMinorUnits.toString(),
            creditUnits: row.billingOrder.creditUnits.toString(),
            expiresAt: row.billingOrder.expiresAt,
            creditedAt: row.billingOrder.creditedAt,
          }
        : null,
      // Preserve the response contract using receipt metadata on the payment itself.
      webhookEvent: row.webhookEventId
        ? {
            id: row.webhookEventId,
            securityAcceptedAt: row.securityAcceptedAt,
            processedAt: row.processedAt,
          }
        : null,
    };
  }
}
