import { resolveMessage } from "@lcsp/i18n";

import type { TransactionHistoryEntriesProps } from "../../types/transaction-history.types";
import { BillingHistoryOrderAction } from "./billing-history-order-action";
import { PaymentStatusBadge } from "./payment-status-badge";

// Reserve the visible row for amount, date and status. The reference can be disclosed on demand.
export function TransactionHistoryMobileList({
  locale,
  orders,
  formatAmount,
  formatDate,
  onOpenOrder,
}: TransactionHistoryEntriesProps) {
  return (
    <ul className="mt-3 divide-y divide-border rounded-lg border border-border @2xl:hidden">
      {orders.map((order) => (
        <li key={order.id} className="space-y-2 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-semibold wrap-anywhere tabular-nums">
                {formatAmount(order.amountVnd)}
              </p>
              <time
                dateTime={order.createdAt}
                className="block text-xs text-muted-foreground"
              >
                {formatDate(order.createdAt)}
              </time>
            </div>
            <PaymentStatusBadge locale={locale} status={order.status} showDot />
          </div>
          <details className="text-xs text-muted-foreground">
            <summary className="w-fit cursor-pointer rounded-sm py-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.paymentCode",
              )}
            </summary>
            <p className="mt-1 font-mono wrap-anywhere text-foreground">
              {order.paymentCode}
            </p>
          </details>
          <BillingHistoryOrderAction
            locale={locale}
            order={order}
            onOpenOrder={onOpenOrder}
          />
        </li>
      ))}
    </ul>
  );
}
