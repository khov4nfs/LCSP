"use client";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  BILLING_RECONCILIATION_ACTIONS,
  PAYMENT_RECONCILIATION_STATUSES,
  PAYMENT_RECONCILIATION_REASONS,
} from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { usePaymentDecision } from "@/lib/api/admin-payment-decision-queries";
import { paymentDecisionSchema } from "../../schemas/payment-decision.schema";
import type {
  PaymentDecisionForm,
  PaymentDecisionProps,
} from "../../types/payment-decision.types";
import { PaymentDecisionFields } from "../molecules/payment-decision-fields";
import { PAYMENT_DECISION_ERROR_KEYS } from "../../config/payment-decision.config";
import { formatAdminMoneyVnd } from "../../utils/admin-number-format";

/**
 * Business purpose: Let Admins review the exact recipient before crediting or record an external refund.
 * Business rules:
 * - Use the server's current version; preview must match the currently typed code and version before credit confirmation.
 * - Closed payments are read-only; no arbitrary credit editing or automatic bank refunds are offered.
 * Execution flow:
 * 1. Load latest evidence and display explicit action choices beside the read-only receipt.
 * 2. Review the target before rationale, then confirm through persistent footer controls with unchanged financial guards.
 * Failure cases:
 * - Errors retain the draft, clear stale preview and reload receipt evidence; retries cannot bypass server version checks.
 * Side effects:
 * - Read-only preview or one confirmed payment decision; refresh reports and close after success.
 */
export function PaymentDecisionForm({
  payment,
  onClose,
}: PaymentDecisionProps) {
  const { detail, preview, decision } = usePaymentDecision(payment.id);
  // A second distinct bank transfer on a paid order can be refunded, never credited a second time.
  const refundOnly =
    payment.reconciliationStatus === PAYMENT_RECONCILIATION_STATUSES.DUPLICATE;
  const form = useForm<PaymentDecisionForm>({
    resolver: zodResolver(paymentDecisionSchema),
    defaultValues: {
      action: refundOnly
        ? BILLING_RECONCILIATION_ACTIONS.RECORD_REFUND
        : BILLING_RECONCILIATION_ACTIONS.SETTLE,
      paymentCode: payment.order?.paymentCode ?? "",
      rationale: "",
      refundReference: "",
      refundConfirmed: false,
    },
  });
  const action = useWatch({ control: form.control, name: "action" });
  const code = useWatch({ control: form.control, name: "paymentCode" });
  const text = (key: string) =>
    resolveAppMessage(`pages.admin.billing.decision.${key}` as MessageKey);
  const terminal =
    detail.data &&
    [
      PAYMENT_RECONCILIATION_STATUSES.MATCHED,
      PAYMENT_RECONCILIATION_STATUSES.REJECTED,
    ].some((status) => status === detail.data.reconciliationStatus);
  const previewInput = preview.variables as
    { paymentCode: string; expectedVersion: number } | undefined;
  const reviewed =
    preview.data &&
    previewInput?.paymentCode === code.trim() &&
    previewInput.expectedVersion === detail.data?.reconciliationVersion &&
    !preview.isPending;
  const busy = preview.isPending || decision.isPending;
  const failure = decision.error ?? preview.error;
  const errorKey =
    failure instanceof Error
      ? PAYMENT_DECISION_ERROR_KEYS[failure.message]
      : undefined;
  const formatVndAmount = (amount: string | bigint) =>
    formatAdminMoneyVnd(amount, getAppLocaleSnapshot());

  /**
   * Business purpose: Preview a server-owned order selected by its exact human-readable payment code.
   * Business rules:
   * - Require a valid code and current completed receipt version; preview cannot change a wallet.
   * Execution flow:
   * 1. Validate the code field. 2. Request the exact target's safe financial facts.
   * Failure cases:
   * - Invalid or unmatched codes remain visible as localized errors.
   * Side effects:
   * - Read-only request and preview state.
   */
  async function loadPreview() {
    if (!(await form.trigger("paymentCode")) || !detail.data || !code.trim())
      return;
    await preview
      .mutateAsync({
        paymentCode: code.trim(),
        expectedVersion: detail.data.reconciliationVersion,
      })
      .catch(() => undefined);
  }
  /**
   * Business purpose: Confirm an evidence-backed payment decision exactly once.
   * Business rules:
   * - Credit requires a still-matching preview; refunds require full external refund acknowledgement and a reference.
   * Execution flow:
   * 1. Validate form and receipt version. 2. Submit the selected decision. 3. Close after confirmed success.
   * Failure cases:
   * - Failed requests reset the preview and reload the payment, preserving draft evidence for review.
   * Side effects:
   * - May credit an existing order once or close an unresolved payment; never sends a bank transfer.
   */
  async function confirm(values: PaymentDecisionForm) {
    if (!detail.data || terminal || busy) return;
    const credit = values.action === BILLING_RECONCILIATION_ACTIONS.SETTLE;
    if (credit && !reviewed) return;
    try {
      await decision.mutateAsync({
        operation: credit ? "resolve" : "reject",
        body: credit
          ? {
              paymentCode: values.paymentCode,
              expectedVersion: detail.data.reconciliationVersion,
              rationale: values.rationale,
            }
          : {
              expectedVersion: detail.data.reconciliationVersion,
              expectedStatus: detail.data.reconciliationStatus,
              rationale: values.rationale,
              ...(values.action === BILLING_RECONCILIATION_ACTIONS.RECORD_REFUND
                ? { refundReference: values.refundReference }
                : {}),
            },
      });
      onClose();
    } catch {
      preview.reset();
      void detail.refetch();
    }
  }
  return (
    <section
      className="flex min-h-0 flex-col border-t lg:border-t-0"
      aria-label={text("title")}
      data-testid="payment-decision-panel"
    >
      <h3 className="shrink-0 border-b px-5 py-4 font-semibold sm:px-6">
        {text("title")}
      </h3>
      {detail.isPending ? (
        <p role="status" className="p-5 text-muted-foreground">
          {text("loading")}
        </p>
      ) : detail.isError ? (
        <div role="alert" className="space-y-3 p-5">
          <p>{text("error")}</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => void detail.refetch()}
          >
            {text("reload")}
          </Button>
        </div>
      ) : terminal ? (
        <div className="m-5 space-y-2 rounded-lg border bg-muted/30 p-4">
          <p className="font-medium">
            {text(
              detail.data?.decision?.refundReference ? "refunded" : "closed",
            )}
          </p>
          {detail.data?.decision ? (
            <>
              <p className="wrap-break-word">
                {detail.data.decision.rationale}
              </p>
              {detail.data.decision.refundReference ? (
                <p className="wrap-break-word">
                  {text("refundReference")}:{" "}
                  {detail.data.decision.refundReference}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : (
        <FormProvider {...form}>
          <form
            onSubmit={form.handleSubmit(confirm)}
            className="flex min-h-0 flex-col lg:flex-1 lg:overflow-hidden"
          >
            <div className="space-y-4 p-5 sm:p-6 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
              {payment.reconciliationReason ===
              PAYMENT_RECONCILIATION_REASONS.INBOUND_REQUIRED ? (
                <p className="text-sm text-muted-foreground">
                  {text("outgoing")}
                </p>
              ) : null}
              <PaymentDecisionFields disabled={busy} refundOnly={refundOnly}>
                {action === BILLING_RECONCILIATION_ACTIONS.SETTLE ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy || !detail.data || !code.trim()}
                      onClick={() => void loadPreview()}
                    >
                      {preview.isPending ? (
                        <Spinner aria-hidden="true" />
                      ) : null}
                      {text("preview")}
                    </Button>
                    {reviewed && preview.data ? (
                      <div
                        className="space-y-1 rounded-lg border border-primary/25 bg-primary/5 p-4"
                        data-testid="payment-credit-preview"
                      >
                        <p className="font-medium">
                          {preview.data.order.account.displayName ||
                            preview.data.order.account.email}
                        </p>
                        <p className="wrap-break-word text-xs text-muted-foreground">
                          {preview.data.order.account.email}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {preview.data.order.paymentCode}
                        </p>
                        <p className="pt-2 font-semibold tabular-nums">
                          {formatVndAmount(preview.data.amountVnd)} ·{" "}
                          {new Intl.NumberFormat(getAppLocaleSnapshot()).format(
                            BigInt(preview.data.order.creditUnits),
                          )}{" "}
                          {text("credits")}
                        </p>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {text(
                      action === BILLING_RECONCILIATION_ACTIONS.RECORD_REFUND
                        ? "refundSummary"
                        : "rejectSummary",
                    )}
                    : {formatVndAmount(payment.amountVnd)}
                  </p>
                )}
              </PaymentDecisionFields>
              {preview.isError || decision.isError ? (
                <p role="alert" className="text-sm text-destructive">
                  {errorKey ? resolveAppMessage(errorKey) : text("error")}
                </p>
              ) : null}
            </div>
            {/* Footer stays at the decision pane edge so confirmation is reachable while evidence scrolls. */}
            <div
              className="sticky bottom-0 z-10 flex shrink-0 flex-wrap gap-2 border-t bg-card px-5 py-4 sm:px-6"
              data-testid="payment-decision-footer"
            >
              <Button
                className="h-auto min-h-10 min-w-0 flex-1 whitespace-normal"
                type="submit"
                disabled={
                  busy ||
                  !detail.data ||
                  (action === BILLING_RECONCILIATION_ACTIONS.SETTLE &&
                    !reviewed)
                }
              >
                {decision.isPending ? <Spinner aria-hidden="true" /> : null}
                {text(
                  action === BILLING_RECONCILIATION_ACTIONS.SETTLE
                    ? "confirmCredit"
                    : action === BILLING_RECONCILIATION_ACTIONS.RECORD_REFUND
                      ? "confirmRefund"
                      : "confirmReject",
                )}
              </Button>
              <Button
                className="min-h-10"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onClose}
              >
                {text("keepPending")}
              </Button>
            </div>
          </form>
        </FormProvider>
      )}
    </section>
  );
}
