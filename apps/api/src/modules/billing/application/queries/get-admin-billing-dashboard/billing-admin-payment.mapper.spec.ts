import { describe, it, expect } from "@jest/globals";
import {
  BILLING_ORDER_STATUSES,
  PAYMENT_RECONCILIATION_STATUSES,
  BILLING_ADMIN_GATEWAYS,
} from "@lcsp/contracts/billing";
import {
  toBillingAdminPaymentRow,
  BILLING_ADMIN_PAYMENT_RELATIONS,
  type BillingAdminPaymentRecord,
} from "./billing-admin-payment.mapper.js";

describe("Admin payment comparison projection", () => {
  it("selects and returns the original order amount separately from the transfer amount", () => {
    expect(BILLING_ADMIN_PAYMENT_RELATIONS.billingOrder.select).toHaveProperty(
      "amountMinorUnits",
      true,
    );
    const payment = {
      id: "payment-1",
      provider: BILLING_ADMIN_GATEWAYS.sepay,
      providerTransactionId: "provider-1",
      amountMinorUnits: 100n,
      reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.AMOUNT_MISMATCH,
      reconciliationReason: null,
      receivedAt: new Date("2026-12-06T01:00:00Z"),
      reconciledAt: null,
      user: null,
      billingOrder: {
        id: "order-1",
        paymentCode: "LCSP-1",
        status: BILLING_ORDER_STATUSES.PENDING_RECONCILIATION,
        creditUnits: 500n,
        amountMinorUnits: 200n,
        user: { id: "u1", email: "test@example.com", displayName: "Test" },
      },
    } as BillingAdminPaymentRecord;
    expect(toBillingAdminPaymentRow(payment)).toMatchObject({
      amountVnd: "100",
      order: { amountVnd: "200", creditUnits: "500" },
    });
  });
});
