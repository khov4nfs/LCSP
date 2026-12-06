"use client";

import { resolveMessage } from "@lcsp/i18n";

import { Button } from "@/components/ui/button";
import type { TransactionHistoryProps } from "../../types/transaction-history.types";
import { BillingHistoryOrderAction } from "../molecules/billing-history-order-action";
import { PaymentStatusBadge } from "../molecules/payment-status-badge";
import { TransactionHistoryMobileList } from "../molecules/transaction-history-mobile-list";

/**
 * Business purpose: Let customers review past top-ups and reopen unresolved orders at any pane width.
 * Business rules:
 * - Both layouts present the same server page and format order amounts in VND.
 * - Pagination stays within server-reported bounds and is disabled while fetching.
 * Execution flow:
 * 1. Present transactions as a table in a wide pane or a list in a narrow pane.
 * 2. Offer the shared order action for unresolved statuses and show navigation when multiple pages exist.
 * Failure cases:
 * - An empty order list displays localized empty-state text.
 * Side effects:
 * - Delegates page changes and selection of existing orders to the parent.
 */
export function TransactionHistory({
  locale,
  orders,
  page,
  pageSize,
  totalCount,
  isFetching,
  previousLabel,
  nextLabel,
  formatAmount,
  formatDate,
  onPageChange,
  onOpenOrder,
}: TransactionHistoryProps) {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const title = resolveMessage(
    locale,
    "pages.workspace.settingsHub.billing.historyTitle",
  );

  return (
    <section
      aria-labelledby="billing-history-heading"
      className="rounded-xl border border-border bg-card p-4 @md:p-5"
      data-component="TransactionHistory"
    >
      <h3
        id="billing-history-heading"
        className="text-base font-semibold text-foreground"
      >
        {title}
      </h3>

      {orders.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.historyEmpty",
          )}
        </p>
      ) : (
        <>
          {/* Base the layout on the content pane so the modal can reflow independently of the viewport. */}
          <TransactionHistoryMobileList
            locale={locale}
            orders={orders}
            formatAmount={formatAmount}
            formatDate={formatDate}
            onOpenOrder={onOpenOrder}
          />
          <div className="mt-3 hidden overflow-x-auto rounded-lg border border-border @2xl:block">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">{title}</caption>
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-3 font-semibold">
                    {resolveMessage(
                      locale,
                      "pages.workspace.settingsHub.billing.createdAt",
                    )}
                  </th>
                  <th scope="col" className="px-3 py-3 font-semibold">
                    {resolveMessage(
                      locale,
                      "pages.workspace.settingsHub.billing.amountLabel",
                    )}
                  </th>
                  <th scope="col" className="px-3 py-3 font-semibold">
                    {resolveMessage(
                      locale,
                      "pages.workspace.settingsHub.billing.paymentCode",
                    )}
                  </th>
                  <th scope="col" className="px-3 py-3 font-semibold">
                    {resolveMessage(
                      locale,
                      "pages.workspace.settingsHub.billing.statusLabel",
                    )}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {orders.map((order) => (
                  <tr key={order.id}>
                    <td className="px-3 py-3">
                      <time dateTime={order.createdAt}>
                        {formatDate(order.createdAt)}
                      </time>
                    </td>
                    <td className="px-3 py-3 font-medium tabular-nums">
                      {formatAmount(order.amountVnd)}
                    </td>
                    <td className="px-3 py-3 font-mono text-xs wrap-anywhere text-muted-foreground">
                      {order.paymentCode}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <PaymentStatusBadge
                          locale={locale}
                          status={order.status}
                          showDot
                        />
                        <BillingHistoryOrderAction
                          locale={locale}
                          order={order}
                          onOpenOrder={onOpenOrder}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {totalPages > 1 ? (
        <nav
          aria-label={title}
          className="mt-4 flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground"
        >
          <span aria-live="polite">
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.billing.historyPage",
            )}{" "}
            {page} / {totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page <= 1 || isFetching}
            onClick={() => onPageChange(page - 1)}
          >
            {previousLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page >= totalPages || isFetching}
            onClick={() => onPageChange(page + 1)}
          >
            {nextLabel}
          </Button>
        </nav>
      ) : null}
    </section>
  );
}
