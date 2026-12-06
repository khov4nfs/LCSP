import { it, expect } from "@jest/globals";
import {
  BILLING_ADMIN_PAYMENT_FILTERS,
  BILLING_ADMIN_ATTENTION_STATUSES,
  PAYMENT_RECONCILIATION_STATUSES,
} from "@lcsp/contracts/billing";
import { billingAdminPaymentStatusWhere } from "./billing-admin-window.js";
it("shares all three unresolved statuses between KPI drilldown and export", () => {
  expect(
    billingAdminPaymentStatusWhere(
      BILLING_ADMIN_PAYMENT_FILTERS.needsAttention,
    ),
  ).toEqual({ in: [...BILLING_ADMIN_ATTENTION_STATUSES] });
  expect(
    billingAdminPaymentStatusWhere(BILLING_ADMIN_PAYMENT_FILTERS.all),
  ).toBeUndefined();
  expect(
    billingAdminPaymentStatusWhere(BILLING_ADMIN_PAYMENT_FILTERS.matched),
  ).toBe(PAYMENT_RECONCILIATION_STATUSES.MATCHED);
});
