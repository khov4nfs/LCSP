import { BILLING_ADMIN_GATEWAYS } from "@lcsp/contracts/billing";
import { resolveAppMessage } from "@/lib/i18n";
import {
  PAYMENT_DETAIL_KEYS,
  PAYMENT_REASON_LABELS,
} from "../../config/payment-investigation.config";
import {
  formatBillingReceivedAt,
  formatBillingCredits,
} from "../../utils/admin-billing-presentation";
import type {
  PaymentEvidenceProps,
  PaymentDetailProps,
} from "../../types/payment-investigation.types";

/**
 * Business purpose: Keep authoritative receipt, owner and order facts beside the Admin decision.
 * Business rules:
 * - Received and expected order money remain separate; unknown owners and entitlements are never inferred.
 * - Technical identifiers remain available in a disclosure without exposing webhook secrets.
 * Execution flow:
 * 1. Show received money, customer and compact order comparison.
 * 2. Show the recorded reason and optional receipt metadata.
 * Failure cases:
 * - Missing account/order data retain translated unknown labels or a dash.
 * Side effects:
 * - Pure read-only presentation of existing receipt facts.
 */
export function PaymentEvidenceSummary(props: PaymentEvidenceProps) {
  const { payment, labels, unknownAccountLabel, sepayNameLabel, formatVnd } =
    props;
  const text = (key: keyof typeof PAYMENT_DETAIL_KEYS) =>
    resolveAppMessage(PAYMENT_DETAIL_KEYS[key]);
  return (
    <section
      className="space-y-5 p-5 sm:p-6"
      data-testid="payment-review-evidence"
    >
      {/* Received money is the focal fact; order expectations are deliberately secondary. */}
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">
          {text("receivedAmount")}
        </p>
        <p className="text-3xl font-semibold tracking-tight tabular-nums">
          {formatVnd(payment.amountVnd)}
        </p>
        <time dateTime={payment.receivedAt} className="text-xs text-muted-foreground">
          {text("receivedAt")}: {formatBillingReceivedAt(payment.receivedAt)}
        </time>
      </div>
      <section
        className="space-y-2 border-t pt-4"
        aria-label={text("customer")}
      >
        <h3 className="text-xs font-medium text-muted-foreground">
          {text("customer")}
        </h3>
        <p className="wrap-break-word font-semibold">
          {payment.account?.displayName?.trim() ||
            payment.account?.email ||
            unknownAccountLabel}
        </p>
        {payment.account?.displayName?.trim() ? (
          <p className="wrap-break-word text-sm text-muted-foreground">
            {payment.account.email}
          </p>
        ) : null}
      </section>
      {/* Same read-only facts, always open on desktop and disclosed on mobile; neither surface owns form state. */}
      <div className="hidden lg:block">
        <OrderEvidence {...props} />
      </div>
      <details className="border-t pt-4 lg:hidden" data-mobile-order>
        <summary className="cursor-pointer rounded-sm text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {text("order")}
        </summary>
        <div className="pt-3">
          <OrderEvidence {...props} />
        </div>
      </details>
      <div className="space-y-1 rounded-lg border bg-muted/30 p-3">
        <p className="text-xs text-muted-foreground">{text("reason")}</p>
        <p className="text-sm font-medium">
          {payment.reconciliationReason
            ? resolveAppMessage(
                PAYMENT_REASON_LABELS[payment.reconciliationReason],
              )
            : text("noReason")}
        </p>
      </div>
      <details className="border-t pt-4">
        <summary className="cursor-pointer rounded-sm text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {text("technical")}
        </summary>
        <div className="mt-4 grid gap-4">
          <EvidenceFact
            label={text("providerReference")}
            value={payment.providerTransactionId}
          />
          <EvidenceFact
            label={labels.gateway}
            value={
              payment.provider === BILLING_ADMIN_GATEWAYS.sepay
                ? sepayNameLabel
                : payment.provider
            }
          />
          <EvidenceFact
            label={text("reconciledAt")}
            value={
              payment.reconciledAt
                ? formatBillingReceivedAt(payment.reconciledAt)
                : "—"
            }
          />
          <EvidenceFact label={text("paymentId")} value={payment.id} />
          <EvidenceFact
            label={text("orderId")}
            value={payment.order?.id ?? "—"}
          />
        </div>
      </details>
    </section>
  );
}

/**
 * Business purpose: Compare an existing order with received money at the selected disclosure level.
 * Business rules:
 * - This is read-only evidence; responsive copies never duplicate interactive controls or financial writes.
 * Execution flow:
 * 1. Render the recorded order code, status, amount and entitlement with exact formatting.
 * Failure cases:
 * - Missing orders keep unknown placeholders; no recipient is inferred.
 * Side effects:
 * - Pure presentation only.
 */
function OrderEvidence({
  payment,
  labels,
  formatVnd,
  getOrderStatusLabel,
}: PaymentEvidenceProps) {
  const text = (key: keyof typeof PAYMENT_DETAIL_KEYS) =>
    resolveAppMessage(PAYMENT_DETAIL_KEYS[key]);
  return (
    <section
      className="space-y-3 lg:border-t lg:pt-4"
      aria-label={text("order")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{text("order")}</h3>
        <span className="text-xs text-muted-foreground">
          {getOrderStatusLabel(payment)}
        </span>
      </div>
      <EvidenceFact
        label={text("paymentCode")}
        value={payment.order?.paymentCode ?? "—"}
      />
      <div className="grid grid-cols-2 gap-4">
        <EvidenceFact
          label={text("orderAmount")}
          value={formatVnd(payment.order?.amountVnd ?? undefined)}
        />
        <EvidenceFact
          label={labels.credits}
          value={formatBillingCredits(payment.order?.creditUnits)}
        />
      </div>
    </section>
  );
}

/**
 * Business purpose: Render a compact labeled payment fact without truncating evidence.
 * Business rules:
 * - Preserve exact values and wrap long identifiers inside the column.
 * Execution flow:
 * 1. Render the translated label followed by its safe text value.
 * Failure cases:
 * - Missing evidence is represented by the caller, never invented here.
 * Side effects:
 * - Pure display with no mutations.
 */
function EvidenceFact({ label, value }: PaymentDetailProps) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="wrap-break-word text-sm font-medium tabular-nums">
        {value}
      </p>
    </div>
  );
}
