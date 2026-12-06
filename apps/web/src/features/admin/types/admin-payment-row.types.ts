import type { BillingAdminPaymentRow } from "@lcsp/contracts/billing";

export type AdminPaymentRowProps = {
  item: BillingAdminPaymentRow;
  orderLabel: string;
  customerLabel: string;
  customerEmail?: string;
  amountLabel: string;
  creditsLabel: string;
  gatewayLabel: string;
  webhookLabel: string;
  orderStatusLabel: string;
  actionLabel: string;
  onSelect: (item: BillingAdminPaymentRow) => void;
};
