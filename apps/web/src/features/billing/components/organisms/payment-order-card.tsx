"use client";

import type { BillingOrderView } from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";
import { CheckIcon, CopyIcon, RefreshCwIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import { getBillingOrderPresentation } from "../../utils/billing-order-presentation";
import { PaymentStatusBadge } from "../molecules/payment-status-badge";
import { PaymentTransferQr } from "../molecules/payment-transfer-qr";

type PaymentOrderCardProps = {
  locale: Locale;
  order: BillingOrderView;
  copied: boolean;
  isRefreshing?: boolean;
  formattedAmount: string;
  formattedExpiresAt?: string;
  onCopy: () => void;
  onRefreshStatus?: () => void;
};

/**
 * Business purpose: Show the selected order and guide the customer through its remaining payment action.
 * Business rules:
 * - Only pending-payment orders show the configured QR, transfer instructions, or the copy action.
 * - Reconciliation orders can be refreshed; terminal orders remain visible as a summary.
 * Execution flow:
 * 1. Resolve order presentation flags via getBillingOrderPresentation(order.status).
 * 2. Show amount, reference, and authoritative status.
 * 3. Show the configured QR and recipient for a pending transfer or the reconciliation guidance, and offer status refresh for unresolved orders.
 * Failure cases:
 * - When expiration is unavailable, omit the deadline while keeping the reported order state.
 * - When the QR is missing or fails to load, keep the manual transfer details available.
 * Side effects:
 * - Invokes parent clipboard copy and status refetch callbacks when triggered.
 */
export function PaymentOrderCard({
  locale,
  order,
  copied,
  isRefreshing = false,
  formattedAmount,
  formattedExpiresAt,
  onCopy,
  onRefreshStatus,
}: PaymentOrderCardProps) {
  const presentation = getBillingOrderPresentation(order.status);
  const { bankName, bankAccountNumber, accountHolder, qrCodeUrl } =
    order.paymentInstructions;
  const qrUrl = qrCodeUrl.trim();
  // Display only the server-configured destination and preserve account number text, including leading zeroes.
  const transferDestination = [
    {
      label: resolveMessage(
        locale,
        "pages.workspace.settingsHub.billing.bankName",
      ),
      value: bankName,
    },
    {
      label: resolveMessage(
        locale,
        "pages.workspace.settingsHub.billing.accountNumber",
      ),
      value: bankAccountNumber,
    },
    {
      label: resolveMessage(
        locale,
        "pages.workspace.settingsHub.billing.accountHolder",
      ),
      value: accountHolder,
    },
  ].filter(({ value }) => value.trim().length > 0);

  return (
    <section
      aria-labelledby="billing-order-heading"
      className="rounded-xl border border-border bg-card p-4 @md:p-5"
      data-component="PaymentOrderCard"
    >
      {/* Header: Title and Status Badge */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3
          id="billing-order-heading"
          className="text-base font-semibold text-foreground"
        >
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.activeOrderTitle",
          )}
        </h3>
        <PaymentStatusBadge locale={locale} status={order.status} showDot />
      </div>

      {/* Main highlight row: Amount to transfer | Payment reference | Copy reference */}
      <div className="mt-3.5 flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-8 gap-y-3">
          {/* Amount to transfer */}
          <div className="min-w-0 space-y-1">
            <span className="block text-xs text-muted-foreground">
              {resolveMessage(
                locale,
                presentation.showPendingPaymentHint
                  ? "pages.workspace.settingsHub.billing.orderAmount"
                  : "pages.workspace.settingsHub.billing.estimateAmount",
              )}
            </span>
            <p className="text-2xl font-semibold tracking-tight wrap-anywhere text-foreground tabular-nums">
              {formattedAmount}
            </p>
          </div>

          {/* Payment reference */}
          <div className="min-w-0 space-y-1">
            <span className="block text-xs text-muted-foreground">
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.paymentCode",
              )}
            </span>
            <p className="font-mono text-base font-semibold wrap-anywhere text-foreground">
              {order.paymentCode}
            </p>
          </div>
        </div>

        {presentation.showPendingPaymentHint ? (
          <Button type="button" size="lg" className="px-3" onClick={onCopy}>
            {copied ? (
              <CheckIcon
                aria-hidden="true"
                className="size-3.5"
                data-icon="inline-start"
              />
            ) : (
              <CopyIcon
                aria-hidden="true"
                className="size-3.5"
                data-icon="inline-start"
              />
            )}
            {resolveMessage(
              locale,
              copied
                ? "pages.workspace.settingsHub.billing.copied"
                : "pages.workspace.settingsHub.billing.copyReference",
            )}
          </Button>
        ) : null}
      </div>

      {/* Divider */}
      {!presentation.isTerminal ? (
        <div className="mt-4 space-y-3 border-t border-border pt-4">
          {/* Pair the order's QR with the manual transfer details and stack them in narrow settings panes. */}
          {presentation.showPendingPaymentHint ? (
            <div className="flex flex-col gap-4 @lg:flex-row @lg:items-start">
              {qrUrl ? (
                <PaymentTransferQr
                  key={`${order.id}:${qrUrl}`}
                  locale={locale}
                  qrUrl={qrUrl}
                />
              ) : null}
              <div className="min-w-0 flex-1 space-y-3">
                {transferDestination.length > 0 ? (
                  <dl className="grid gap-3 rounded-lg bg-muted/50 p-3 @2xl:grid-cols-3">
                    {transferDestination.map(({ label, value }) => (
                      <div key={label} className="min-w-0">
                        <dt className="text-xs text-muted-foreground">
                          {label}
                        </dt>
                        <dd className="mt-1 text-sm font-medium wrap-anywhere tabular-nums">
                          {value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
                <p className="text-sm text-muted-foreground">
                  {resolveMessage(
                    locale,
                    "pages.workspace.settingsHub.billing.transferExactAmountNotice",
                  )}
                </p>
              </div>
            </div>
          ) : null}

          {/* Bottom action bar */}
          <div className="flex flex-wrap items-center gap-3">
            {onRefreshStatus ? (
              <Button
                type="button"
                size="lg"
                variant="outline"
                disabled={isRefreshing}
                onClick={onRefreshStatus}
                className="px-3"
              >
                {/* Keep idle refresh icon on the left, and move spinning loader to the right during active checks. */}
                {!isRefreshing ? (
                  <RefreshCwIcon
                    aria-hidden="true"
                    data-icon="inline-start"
                    className="size-3.5"
                  />
                ) : null}
                {resolveMessage(
                  locale,
                  isRefreshing
                    ? "pages.workspace.settingsHub.billing.checkingPaymentStatus"
                    : "pages.workspace.settingsHub.billing.checkPaymentStatus",
                )}
                {isRefreshing ? (
                  <RefreshCwIcon
                    aria-hidden="true"
                    data-icon="inline-end"
                    className="size-3.5 animate-spin"
                  />
                ) : null}
              </Button>
            ) : null}

            {presentation.showPendingPaymentHint && formattedExpiresAt ? (
              <p className="text-xs text-muted-foreground">
                {resolveMessage(
                  locale,
                  "pages.workspace.settingsHub.billing.expiresAt",
                )}{" "}
                {formattedExpiresAt}
              </p>
            ) : null}
          </div>

          {presentation.showPendingReconciliationAlert ? (
            <Alert>
              <AlertTitle>
                {resolveMessage(
                  locale,
                  "pages.workspace.settingsHub.billing.pendingReconciliationTitle",
                )}
              </AlertTitle>
              <AlertDescription>
                {resolveMessage(
                  locale,
                  "pages.workspace.settingsHub.billing.pendingReconciliationDescription",
                )}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
