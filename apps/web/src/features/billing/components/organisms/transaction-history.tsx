"use client";

import {
  BILLING_ORDER_STATUSES,
  type BillingOrderView,
} from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";

import { Button } from "@/components/ui/button";

import { PaymentStatusBadge } from "../molecules/payment-status-badge";

type TransactionHistoryProps = {
  locale: Locale;
  orders: BillingOrderView[];
  page: number;
  pageSize: number;
  totalCount: number;
  isFetching: boolean;
  previousLabel: string;
  nextLabel: string;
  formatAmount: (value: string) => string;
  formatDate: (value: string) => string;
  onPageChange: (page: number) => void;
  onOpenOrder: (orderId: string) => void;
};

/**
 * Business purpose: Render the paginated customer top-up transaction history table aligned to Figma master 1682:1261 (LCSP Data / Table row / payment)
 * and Frame 32 (1687:3338 "Top-up history").
 * Business rules:
 * - Table header uses muted light blue-gray background `#EAF1F4` matching Figma node 1687:3340.
 * - Rows include leading status dot (yellow for pending, green for credited, red for failed/expired), formatted date, tabular VND amount, payment code, and StatusBadge.
 * - Shows empty state when no orders exist and exposes view actions only for actionable pending/reconciliation orders.
 * - Preserves server pagination bounds and disables navigation while fetching.
 * Execution flow:
 * 1. Render table rows with status indicator dot, formatted date, tabular VND amount, monospace payment code, and PaymentStatusBadge.
 * 2. Render bottom summary text "Showing X illustrative payment orders" and pagination controls when totalCount > 0.
 * Failure cases:
 * - Empty orders array renders localized empty-state copy without crashing.
 * Side effects:
 * - Triggers onPageChange and onOpenOrder callbacks for parent query state updates.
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

  return (
    <section
      aria-labelledby="billing-history-heading"
      className="mt-4 rounded-2xl border border-border/70 bg-card p-4 shadow-sm sm:p-5"
      data-component="TransactionHistory"
    >
      <h3 id="billing-history-heading" className="text-base font-semibold text-foreground">
        {resolveMessage(
          locale,
          "pages.workspace.settingsHub.billing.historyTitle",
        )}
      </h3>

      {orders.length === 0 ? (
        <p className="mt-3 rounded-xl border border-dashed border-border/70 p-5 text-xs text-muted-foreground">
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.historyEmpty",
          )}
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-xl border border-border/70 bg-background">
          <table className="w-full min-w-145 text-left text-xs">
            <caption className="sr-only">
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.historyTitle",
              )}
            </caption>
            <thead className="bg-[#EAF1F4] text-[#48586A] dark:bg-muted/40 dark:text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-semibold">
                  {resolveMessage(
                    locale,
                    "pages.workspace.settingsHub.billing.createdAt",
                  )}
                </th>
                <th className="px-4 py-3 font-semibold">
                  {resolveMessage(
                    locale,
                    "pages.workspace.settingsHub.billing.orderAmount",
                  )}
                </th>
                <th className="px-4 py-3 font-semibold">
                  {resolveMessage(
                    locale,
                    "pages.workspace.settingsHub.billing.paymentCode",
                  )}
                </th>
                <th className="px-4 py-2.5 font-semibold">
                  {resolveMessage(
                    locale,
                    "pages.workspace.settingsHub.billing.statusLabel",
                  )}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {orders.map((order) => {
                const dotColorClass =
                  order.status === BILLING_ORDER_STATUSES.CREDITED
                    ? "bg-[#087F75]"
                    : order.status === BILLING_ORDER_STATUSES.PENDING_PAYMENT ||
                        order.status === BILLING_ORDER_STATUSES.PENDING_RECONCILIATION
                      ? "bg-[#E47F0A]"
                      : "bg-[#D44D58]";
                const isActionable =
                  order.status === BILLING_ORDER_STATUSES.PENDING_PAYMENT ||
                  order.status === BILLING_ORDER_STATUSES.PENDING_RECONCILIATION;

                return (
                  <tr
                    key={order.id}
                    onClick={isActionable ? () => onOpenOrder(order.id) : undefined}
                    className={
                      isActionable
                        ? "cursor-pointer transition-colors hover:bg-muted/20"
                        : "transition-colors hover:bg-muted/20"
                    }
                  >
                    <td className="px-4 py-3 font-medium text-foreground">
                      <div className="flex items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className={`size-2 shrink-0 rounded-full ${dotColorClass}`}
                        />
                        <span>{formatDate(order.createdAt)}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 tabular-nums font-medium text-foreground">
                      {formatAmount(order.amountVnd)}
                    </td>
                    <td className="px-4 py-3 font-mono text-muted-foreground">
                      {order.paymentCode}
                    </td>
                    <td className="px-4 py-3">
                      <PaymentStatusBadge
                        locale={locale}
                        status={order.status}
                        showDot={false}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {totalCount > 0 ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
          <span>
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.billing.historyCountSubtitle",
            ).replace("{count}", String(orders.length))}
          </span>

          <nav
            aria-label={resolveMessage(
              locale,
              "pages.workspace.settingsHub.billing.historyTitle",
            )}
            className="flex flex-wrap items-center gap-3"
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
        </div>
      ) : null}
    </section>
  );
}
