import {
  BILLING_ADMIN_GATEWAYS,
  type BillingAdminPaymentRow,
} from "@lcsp/contracts/billing";
import {
  formatBillingCredits,
  billingReceivedLabel,
} from "../../utils/admin-billing-presentation";
import { TooltipProvider } from "@/components/ui/tooltip";

import { AdminPaymentCard } from "../molecules/admin-payment-card";
import { AdminPaymentRow } from "../molecules/admin-payment-row";

type AdminPaymentTableProps = {
  items: BillingAdminPaymentRow[];
  tableAriaLabel: string;
  columns: {
    order: string;
    customer: string;
    amount: string;
    credits: string;
    gateway: string;
    webhook: string;
    status: string;
    action: string;
  };
  unknownOrderLabel: string;
  unknownAccountLabel: string;
  sepayNameLabel: string;
  viewActionLabel: string;
  reviewActionLabel: string;
  formatVnd: (amount: string | undefined) => string;
  getWebhookStatusLabel: (item: BillingAdminPaymentRow) => string;
  getOrderStatusLabel: (item: BillingAdminPaymentRow) => string;
  onSelectPayment: (item: BillingAdminPaymentRow) => void;
};

/**
 * Business purpose: Render the admin billing payment table with fixed column proportions and per-row investigation actions.
 * Business rules:
 * - Preserves payment identity, financial, status and UTC receipt-time columns (Order, Customer account, Amount, Credits, Gateway, Webhook, Status, Action).
 * - Highlights payments requiring reconciliation review with the localized Review action label.
 * Execution flow:
 * 1. Render colgroup and table header row.
 * 2. Map each BillingAdminPaymentRow into AdminPaymentRow with formatted VND amounts and status labels.
 * Failure cases:
 * - Empty or loading states are handled by the parent container before rendering this table.
 * Side effects:
 * - Delegates row selection to onSelectPayment.
 */
export function AdminPaymentTable({
  items,
  tableAriaLabel,
  columns,
  unknownOrderLabel,
  unknownAccountLabel,
  sepayNameLabel,
  viewActionLabel,
  formatVnd,
  getWebhookStatusLabel,
  getOrderStatusLabel,
  onSelectPayment,
}: AdminPaymentTableProps) {
  // Build one presentation projection for both desktop rows and mobile cards.
  const rows = items.map((item) => ({
    item,
    orderLabel: item.order?.paymentCode ?? unknownOrderLabel,
    customerLabel:
      item.account?.displayName?.trim() ||
      item.account?.email ||
      unknownAccountLabel,
    customerEmail: item.account?.displayName?.trim()
      ? item.account.email
      : undefined,
    amountLabel: formatVnd(item.amountVnd),
    creditsLabel: formatBillingCredits(item.order?.creditUnits),
    gatewayLabel:
      item.provider === BILLING_ADMIN_GATEWAYS.sepay
        ? sepayNameLabel
        : item.provider,
    webhookLabel: getWebhookStatusLabel(item),
    orderStatusLabel: getOrderStatusLabel(item),
    actionLabel: viewActionLabel,
    onSelect: onSelectPayment,
  }));
  return (
    <TooltipProvider>
      <div
        className="hidden overflow-x-auto px-3 pt-2 xl:block"
        data-component="AdminPaymentTable"
      >
        <table
          aria-label={tableAriaLabel}
          className="w-full min-w-240 table-fixed text-left text-sm"
        >
          <colgroup>
            {/* Keep financial and identity columns bounded while reserving space for receipt time. */}
            {[13, 17, 11, 11, 8, 12, 10, 12, 6].map((width, index) => (
              <col key={index} style={{ width: `${width}%` }} />
            ))}
          </colgroup>
          <thead className="border-b border-border text-xs text-muted-foreground">
            <tr>
              <th className="whitespace-nowrap px-2 py-3 font-medium">
                {columns.order}
              </th>
              <th className="whitespace-nowrap px-2 py-3 font-medium">
                {columns.customer}
              </th>
              {/* Monetary columns use right-aligned tabular numerals to prevent overlap with adjacent text */}
              <th className="whitespace-nowrap px-2 py-3 text-right font-medium">
                {columns.amount}
              </th>
              <th className="whitespace-nowrap px-2 py-3 text-right font-medium">
                {columns.credits}
              </th>
              <th className="whitespace-nowrap px-2 py-3 font-medium">
                {columns.gateway}
              </th>
              <th className="whitespace-nowrap px-2 py-3 font-medium">
                {columns.webhook}
              </th>
              <th className="whitespace-nowrap px-2 py-3 font-medium">
                {columns.status}
              </th>
              <th className="whitespace-nowrap px-2 py-3 font-medium">
                {billingReceivedLabel()}
              </th>
              <th className="whitespace-nowrap px-2 py-3 font-medium">
                {columns.action}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((props) => (
              <AdminPaymentRow key={props.item.id} {...props} />
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid gap-3 p-3 xl:hidden">
        {rows.map((props) => (
          <AdminPaymentCard key={props.item.id} {...props} />
        ))}
      </div>
    </TooltipProvider>
  );
}
