"use client";
import { useFormContext, useWatch } from "react-hook-form";
import { BILLING_RECONCILIATION_ACTIONS } from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PAYMENT_DECISION_OPTIONS } from "../../config/payment-decision.config";
import type {
  PaymentDecisionForm,
  PaymentDecisionFieldsProps,
} from "../../types/payment-decision.types";

/**
 * Business purpose: Collect bounded bank evidence for the Admin's selected payment decision.
 * Business rules:
 * - Form context owns validation; refund acknowledgement never initiates a bank transfer.
 * Execution flow:
 * 1. Select an explicit canonical action. 2. Show its fields and reviewed target before collecting the final rationale.
 * Failure cases:
 * - Missing required evidence is displayed beside its field and prevents submission.
 * Side effects:
 * - Draft form edits only; no API writes.
 */
export function PaymentDecisionFields({
  disabled,
  refundOnly,
  children,
}: PaymentDecisionFieldsProps) {
  const {
    register,
    control,
    formState: { errors },
  } = useFormContext<PaymentDecisionForm>();
  const action = useWatch({ control, name: "action" });
  const text = (key: string) =>
    resolveAppMessage(`pages.admin.billing.decision.${key}` as MessageKey);
  return (
    <fieldset disabled={disabled} className="space-y-4 disabled:opacity-60">
      {/* Native radio controls preserve keyboard behavior and show every permitted decision at once. */}
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">{text("action")}</legend>
        <div
          className={cn(
            "grid gap-2",
            refundOnly ? "grid-cols-1" : "grid-cols-3",
          )}
        >
          {PAYMENT_DECISION_OPTIONS.filter(
            (option) =>
              !refundOnly ||
              option.value === BILLING_RECONCILIATION_ACTIONS.RECORD_REFUND,
          ).map((option) => (
            <label
              key={option.value}
              className={cn(
                "relative flex min-h-14 cursor-pointer items-center justify-center rounded-lg border px-2 py-3 text-center text-xs font-medium transition-colors focus-within:ring-2 focus-within:ring-ring hover:border-primary/50",
                action === option.value
                  ? "border-primary bg-primary/6 text-primary"
                  : "border-border text-muted-foreground",
              )}
            >
              <input
                // Give the native radio the whole visible choice as its pointer target, retaining keyboard focus.
                className="absolute inset-0 size-full cursor-pointer opacity-0"
                type="radio"
                value={option.value}
                {...register("action")}
              />
              {resolveAppMessage(option.labelKey)}
            </label>
          ))}
        </div>
      </fieldset>
      {action === BILLING_RECONCILIATION_ACTIONS.SETTLE ? (
        <div className="space-y-2">
          <Label htmlFor="decision-code">{text("paymentCode")}</Label>
          <Input
            id="decision-code"
            className="h-10"
            maxLength={200}
            {...register("paymentCode")}
            aria-invalid={Boolean(errors.paymentCode)}
          />
          {errors.paymentCode ? (
            <p role="alert" className="text-sm text-destructive">
              {text("required")}
            </p>
          ) : null}
        </div>
      ) : null}
      {action === BILLING_RECONCILIATION_ACTIONS.RECORD_REFUND ? (
        <>
          <p className="text-sm text-muted-foreground">{text("refundNote")}</p>
          <div className="space-y-2">
            <Label htmlFor="refund-reference">{text("refundReference")}</Label>
            <Input
              id="refund-reference"
              className="h-10"
              maxLength={200}
              {...register("refundReference")}
              aria-invalid={Boolean(errors.refundReference)}
            />
            {errors.refundReference ? (
              <p role="alert" className="text-sm text-destructive">
                {text("required")}
              </p>
            ) : null}
          </div>
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              {...register("refundConfirmed")}
            />
            {text("refundAcknowledgement")}
          </label>
          {errors.refundConfirmed ? (
            <p role="alert" className="text-sm text-destructive">
              {text("required")}
            </p>
          ) : null}
        </>
      ) : null}
      {children}
      <div className="space-y-2">
        <Label htmlFor="decision-rationale">{text("rationale")}</Label>
        <Textarea
          id="decision-rationale"
          maxLength={2000}
          {...register("rationale")}
          aria-invalid={Boolean(errors.rationale)}
        />
        {errors.rationale ? (
          <p role="alert" className="text-sm text-destructive">
            {text("required")}
          </p>
        ) : null}
      </div>
    </fieldset>
  );
}
