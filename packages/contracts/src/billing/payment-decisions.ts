import { z } from "zod";
import {
  BILLING_ORDER_STATUSES,
  PAYMENT_RECONCILIATION_STATUSES,
} from "./statuses.ts";

// Shared schemas bound Admin evidence and expose only safe receipt/owner facts.
export const billingPaymentPreviewRequestSchema = z.strictObject({
  paymentCode: z.string().trim().min(1).max(200),
  expectedVersion: z.number().int().safe().nonnegative(),
});
export const billingPaymentPreviewSchema = z.object({
  amountVnd: z.string().regex(/^\d+$/),
  order: z.object({
    id: z.string().min(1),
    paymentCode: z.string().min(1),
    amountVnd: z.string().regex(/^\d+$/),
    creditUnits: z.string().regex(/^\d+$/),
    status: z.enum(BILLING_ORDER_STATUSES),
    account: z.object({ displayName: z.string().nullable(), email: z.email() }),
  }),
});
export const billingPaymentDecisionDetailSchema = z.object({
  id: z.string().min(1),
  reconciliationVersion: z.number().int().safe().nonnegative(),
  reconciliationStatus: z.enum(PAYMENT_RECONCILIATION_STATUSES),
  decision: z
    .object({
      rationale: z.string(),
      refundReference: z.string().nullable(),
      recordedAt: z.string(),
    })
    .nullable(),
});
export const billingPaymentDecisionResultSchema = z.object({
  id: z.string(),
  status: z.enum(PAYMENT_RECONCILIATION_STATUSES),
});
export type BillingPaymentPreview = z.infer<typeof billingPaymentPreviewSchema>;
export type BillingPaymentDecisionDetail = z.infer<
  typeof billingPaymentDecisionDetailSchema
>;
