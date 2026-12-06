import { z } from "zod";
import { BILLING_RECONCILIATION_ACTIONS } from "@lcsp/contracts/billing";

// Evidence is required for every write; refund acknowledgement refers to an already completed full transfer.
export const paymentDecisionSchema = z
  .object({
    action: z.enum(BILLING_RECONCILIATION_ACTIONS),
    paymentCode: z.string().trim().max(200),
    rationale: z
      .string()
      .trim()
      .min(1, "pages.admin.billing.decision.required")
      .max(2000),
    refundReference: z.string().trim().max(200),
    refundConfirmed: z.boolean(),
  })
  .superRefine((value, context) => {
    if (
      value.action === BILLING_RECONCILIATION_ACTIONS.SETTLE &&
      !value.paymentCode
    )
      context.addIssue({
        code: "custom",
        path: ["paymentCode"],
        message: "pages.admin.billing.decision.required",
      });
    if (value.action === BILLING_RECONCILIATION_ACTIONS.RECORD_REFUND) {
      if (!value.refundReference)
        context.addIssue({
          code: "custom",
          path: ["refundReference"],
          message: "pages.admin.billing.decision.required",
        });
      if (!value.refundConfirmed)
        context.addIssue({
          code: "custom",
          path: ["refundConfirmed"],
          message: "pages.admin.billing.decision.required",
        });
    }
  });
