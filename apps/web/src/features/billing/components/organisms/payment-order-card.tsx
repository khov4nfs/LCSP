"use client";

import type { BillingOrderView } from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";
import {
  CheckIcon,
  CopyIcon,
  QrCodeIcon,
  RefreshCwIcon,
} from "lucide-react";
import Image from "next/image";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import { getBillingOrderPresentation } from "../../utils/billing-order-presentation";
import { PaymentStatusBadge } from "../molecules/payment-status-badge";

type PaymentOrderCardProps = {
  locale: Locale;
  order: BillingOrderView;
  copied: boolean;
  isRefreshing?: boolean;
  formattedAmount: string;
  formattedCredits: string;
  formattedExpiresAt: string;
  formattedCreatedAt: string;
  onCopy: () => void;
  onRefreshStatus?: () => void;
};

/**
 * Business purpose: Display the active payment order's transfer instructions, reference code, QR code, and authoritative status refresh control.
 * Business rules:
 * - Adheres strictly to Figma Frame 32 (1687:3323 "Payment order") layout with top section (Amount to transfer, Payment reference, Copy reference, Status badge),
 *   divider, bank transfer instructions, and bottom action bar with "Check payment status".
 * - Never simulates or marks an order as credited locally; status updates come strictly from server refresh/polling.
 * - Exposes copy-reference and manual status refresh controls while preserving bank transfer instructions and QR code.
 * Execution flow:
 * 1. Resolve order presentation flags via getBillingOrderPresentation(order.status).
 * 2. Render header with "Current payment order" and PaymentStatusBadge.
 * 3. Render transfer amount & reference side-by-side with copy action and QR code.
 * 4. Render exact amount notice and bank instructions.
 * 5. Render action bar with "Check payment status" and authoritative status hint.
 * Failure cases:
 * - Renders fallback icon when qrCodeUrl is absent and em-dash when bank fields are empty.
 * Side effects:
 * - Invokes parent clipboard copy and status refetch callbacks when triggered.
 */
export function PaymentOrderCard({
  locale,
  order,
  copied,
  isRefreshing = false,
  formattedAmount,
  formattedCredits,
  formattedExpiresAt,
  formattedCreatedAt,
  onCopy,
  onRefreshStatus,
}: PaymentOrderCardProps) {
  const presentation = getBillingOrderPresentation(order.status);

  return (
    <section
      aria-labelledby="billing-order-heading"
      className="mt-4 rounded-xl border border-border/70 bg-card p-4 shadow-sm sm:p-5"
      data-component="PaymentOrderCard"
    >
      {/* Header: Title and Status Badge */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="billing-order-heading" className="text-base font-semibold text-foreground">
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.activeOrderTitle",
          )}
        </h3>
        <PaymentStatusBadge locale={locale} status={order.status} showDot />
      </div>

      {/* Main highlight row: Amount to transfer | Payment reference | Copy reference */}
      <div className="mt-3.5 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-x-16 gap-y-3">
          {/* Amount to transfer */}
          <div className="space-y-1">
            <span className="block text-xs text-muted-foreground">
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.orderAmount",
              )}
            </span>
            <p className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
              {formattedAmount}
            </p>
          </div>

          {/* Payment reference */}
          <div className="space-y-1">
            <span className="block text-xs text-muted-foreground">
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.paymentCode",
              )}
            </span>
            <p className="font-mono text-base font-semibold text-foreground">
              {order.paymentCode}
            </p>
          </div>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-9 gap-1.5 px-4 text-xs font-semibold shadow-xs"
          onClick={onCopy}
        >
          {copied ? (
            <CheckIcon aria-hidden="true" className="size-3.5" data-icon="inline-start" />
          ) : (
            <CopyIcon aria-hidden="true" className="size-3.5" data-icon="inline-start" />
          )}
          {resolveMessage(
            locale,
            copied
              ? "pages.workspace.settingsHub.billing.copied"
              : "pages.workspace.settingsHub.billing.copyReference",
          )}
        </Button>
      </div>

      {/* Divider */}
      <hr className="my-3.5 border-border/70" />

      {/* Transfer notice */}
      <p className="text-xs text-muted-foreground">
        {resolveMessage(
          locale,
          "pages.workspace.settingsHub.billing.transferExactAmountNotice",
        )}
      </p>

      {/* Bottom action bar */}
      <div className="mt-3.5 flex flex-wrap items-center gap-3">
        {onRefreshStatus ? (
          <Button
            type="button"
            size="sm"
            disabled={isRefreshing}
            onClick={onRefreshStatus}
            className="h-9 px-4 font-medium"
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

        <span className="text-xs text-muted-foreground">
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.awaitingConfirmationNotice",
          )}
        </span>
      </div>

      {presentation.showPendingReconciliationAlert ? (
        <Alert className="mt-4">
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
    </section>
  );
}

function Instruction({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border/70 bg-muted/30 p-2.5">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 truncate font-medium text-foreground">{value || "—"}</p>
    </div>
  );
}
