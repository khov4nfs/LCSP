import type { BillingAdminPaymentRow } from "@lcsp/contracts/billing";

export type PaymentInvestigationDialogProps = {
  payment: BillingAdminPaymentRow | null;
  closeLabel: string;
  description: string;
  labels: {
    customer: string;
    amount: string;
    credits: string;
    webhook: string;
    status: string;
    gateway: string;
  };
  unknownAccountLabel: string;
  sepayNameLabel: string;
  formatVnd: (amount: string | undefined) => string;
  getWebhookStatusLabel: (item: BillingAdminPaymentRow) => string;
  getOrderStatusLabel: (item: BillingAdminPaymentRow) => string;
  onClose: () => void;
};

export type PaymentDetailProps = {
  label: string;
  value: string;
  secondary?: string;
};

export type PaymentEvidenceProps = Omit<
  PaymentInvestigationDialogProps,
  "payment" | "onClose" | "closeLabel" | "description"
> & { payment: BillingAdminPaymentRow };
