import type { z } from "zod";
import type { ReactNode } from "react";
import type { BillingAdminPaymentRow } from "@lcsp/contracts/billing";
import type { paymentDecisionSchema } from "../schemas/payment-decision.schema";
export type PaymentDecisionForm = z.infer<typeof paymentDecisionSchema>;
export type PaymentDecisionProps = {
  payment: BillingAdminPaymentRow;
  onClose: () => void;
};
export type PaymentDecisionFieldsProps = {
  disabled: boolean;
  refundOnly: boolean;
  children?: ReactNode;
};
