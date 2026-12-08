import { EyeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import type { AdminPaymentRowProps } from "../../types/admin-payment-row.types";
import { formatBillingReceivedAt } from "../../utils/admin-billing-presentation";
import { AdminPaymentStatusBadge } from "./admin-payment-status-badge";

/**
 * Business purpose: Present one payment on narrow screens without forcing a wide table to scroll.
 * Business rules:
 * - Preserve identity, amount, order credits, UTC time and independent payment/order statuses.
 * - The only action opens existing read-only details.
 * Execution flow:
 * 1. Render the safe payment projection as a compact card.
 * 2. Delegate details selection to the report container.
 * Failure cases:
 * - Missing information uses the same labels and unknown markers as the desktop table.
 * Side effects:
 * - Selection callback only; no financial writes.
 */
export function AdminPaymentCard(props: AdminPaymentRowProps) {
  return (
    <article
      data-payment-card
      className="space-y-3 rounded-lg border bg-card p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium">{props.customerLabel}</p>
          {props.customerEmail ? (
            <p className="truncate text-xs text-muted-foreground">
              {props.customerEmail}
            </p>
          ) : null}
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {props.orderLabel}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0"
          aria-label={props.actionLabel}
          onClick={() => props.onSelect(props.item)}
        >
          <EyeIcon className="size-4" aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap justify-between gap-2 text-sm tabular-nums">
        <span className="font-semibold">{props.amountLabel}</span>
        <span className="text-muted-foreground">
          {resolveAppMessage("pages.admin.billing.columns.credits")}:{" "}
          {props.creditsLabel}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <AdminPaymentStatusBadge
          mode="webhook"
          label={props.webhookLabel}
          reconciliationStatus={props.item.reconciliationStatus}
        />
        <AdminPaymentStatusBadge
          mode="order"
          label={props.orderStatusLabel}
          reconciliationStatus={props.item.reconciliationStatus}
          orderStatus={props.item.order?.status}
        />
      </div>
      <time
        dateTime={props.item.receivedAt}
        className="block text-xs tabular-nums text-muted-foreground"
      >
        {formatBillingReceivedAt(props.item.receivedAt)} · UTC
      </time>
    </article>
  );
}
