import { Inject } from "@nestjs/common";
import { CommandHandler } from "@nestjs/cqrs";
import type { ICommandHandler } from "@nestjs/cqrs";
import {
  BILLING_AUDIT_EVENT_TYPES,
  BILLING_RECONCILIATION_ACTIONS,
  PAYMENT_RECONCILIATION_REASONS,
  PAYMENT_RECONCILIATION_STATUSES,
} from "@lcsp/contracts/billing";
import {
  BILLING_TRANSACTION_PORT,
  type BillingTransactionPort,
} from "../../../domain/repositories/billing-transaction.port.js";
import { RejectBillingPaymentCommand } from "./reject-billing-payment.command.js";

@CommandHandler(RejectBillingPaymentCommand)
export class RejectBillingPaymentHandler implements ICommandHandler<RejectBillingPaymentCommand> {
  constructor(
    @Inject(BILLING_TRANSACTION_PORT)
    private readonly transactions: BillingTransactionPort,
  ) {}

  /**
   * Business purpose: Close an unresolved payment or record evidence of a completed full bank refund.
   * Business rules:
   * - Matched/already rejected payments cannot change; distinct duplicate transfers may only record an external refund.
   * - Refund references attest an external transfer already completed, never trigger a transfer or wallet debit.
   * Execution flow:
   * 1. Read the current payment and validate its unresolved version and state.
   * 2. Close it as rejected and persist the rationale and optional refund reference atomically.
   * Failure cases:
   * - Concurrent or repeated decisions fail without financial writes; missing rationale is rejected.
   * Side effects:
   * - Payment status/version and decision record only; no wallet, token or bank mutations.
   */
  async execute(command: RejectBillingPaymentCommand) {
    const input = command.input;
    if (!input.rationale.trim()) throw new Error("RATIONALE_REQUIRED");
    const initial = await this.transactions.runForUser(
      "billing-payment:" + input.paymentId,
      ({ payment }) => payment.findById(input.paymentId),
    );
    if (!initial) throw new Error("PAYMENT_NOT_FOUND");
    return this.transactions.runForUser(
      initial.userId ?? "billing-payment:" + input.paymentId,
      async (repos) => {
        const payment = await repos.payment.findById(input.paymentId);
        if (
          !payment ||
          payment.reconciliationStatus !== input.expectedStatus ||
          payment.reconciliationVersion !== input.expectedVersion ||
          payment.reconciliationStatus ===
            PAYMENT_RECONCILIATION_STATUSES.MATCHED ||
          payment.reconciliationStatus ===
            PAYMENT_RECONCILIATION_STATUSES.REJECTED ||
          (payment.reconciliationStatus ===
            PAYMENT_RECONCILIATION_STATUSES.DUPLICATE &&
            !input.refundReference)
        )
          throw new Error("RECONCILIATION_VERSION_CONFLICT");
        if (
          input.refundReference &&
          payment.reconciliationReason ===
            PAYMENT_RECONCILIATION_REASONS.INBOUND_REQUIRED
        )
          throw new Error("BILLING_ORDER_NOT_ELIGIBLE");
        const rejected = await repos.payment.setStatus(
          payment.id,
          PAYMENT_RECONCILIATION_STATUSES.REJECTED,
          payment.userId ?? undefined,
          payment.billingOrderId ?? undefined,
          // Closing the case retains its original mismatch/unmatched reason for investigation.
          undefined,
          input.expectedVersion,
        );
        await repos.audit.append({
          // Keep external refund evidence distinct from model reconciliation replay records.
          eventType: input.refundReference
            ? BILLING_AUDIT_EVENT_TYPES.paymentRefundRecorded
            : BILLING_AUDIT_EVENT_TYPES.reconciliationDecided,
          actorId: input.actorId,
          correlationId: input.correlationId,
          resourceId: payment.id,
          payload: {
            action: input.refundReference
              ? BILLING_RECONCILIATION_ACTIONS.RECORD_REFUND
              : BILLING_RECONCILIATION_ACTIONS.REJECT,
            refundReference: input.refundReference ?? null,
            refundedAmountVnd: input.refundReference
              ? payment.amountMinorUnits.toString()
              : null,
            rationale: input.rationale,
            beforePaymentStatus: payment.reconciliationStatus,
            afterPaymentStatus: rejected.reconciliationStatus,
            providerTransactionId: payment.providerTransactionId,
            webhookEventId: payment.webhookEventId,
            billingOrderId: payment.billingOrderId,
            userId: payment.userId,
          },
        });
        return { id: rejected.id, status: rejected.reconciliationStatus };
      },
    );
  }
}
