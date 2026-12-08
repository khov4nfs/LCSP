"use client";

import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";
import type { UseFormReturn } from "react-hook-form";
import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

import type { BillingTopUpFormValues } from "../../schemas/billing-top-up.schema";

type TopUpFormProps = {
  locale: Locale;
  form: UseFormReturn<BillingTopUpFormValues>;
  isSubmitting: boolean;
  isSubmitError: boolean;
  hasPendingOrders: boolean;
  hasPendingHistoryOrder: boolean;
  showAdditionalConfirmation: boolean;
  estimateSlot?: ReactNode;
  onSubmit: (values: BillingTopUpFormValues) => void | Promise<void>;
  onOpenExistingOrder: () => void;
  onConfirmAdditionalOrder: () => void;
  onCancelAdditionalOrder: () => void;
};

/**
 * Business purpose: Collect and validate a prepaid VND top-up amount, display live estimate, and handle confirmation when pending orders already exist.
 * Business rules:
 * - Validates input against billingTopUpSchema via react-hook-form before allowing order creation.
 * - Requires explicit customer confirmation before creating an additional order when a pending order already exists.
 * - Keeps the authoritative quote alongside the amount when the pane is wide enough to read both.
 * Execution flow:
 * 1. Render the VND amount input with canonical Field primitive, min/max hint, and companion estimateSlot.
 * 2. Submit validated values to onSubmit, or display the additional-order confirmation alert when requested.
 * Failure cases:
 * - Displays localized validation or server creation errors without fabricating an order or balance update.
 * Side effects:
 * - Delegates order creation and idempotency tracking to the parent BillingSettingsPanel container.
 */
export function TopUpForm({
  locale,
  form,
  isSubmitting,
  isSubmitError,
  hasPendingOrders,
  hasPendingHistoryOrder,
  showAdditionalConfirmation,
  estimateSlot,
  onSubmit,
  onOpenExistingOrder,
  onConfirmAdditionalOrder,
  onCancelAdditionalOrder,
}: TopUpFormProps) {
  const errorMessage = form.formState.errors.amountVnd
    ? resolveMessage(
        locale,
        "pages.workspace.settingsHub.billing.amountInvalid",
      )
    : undefined;

  return (
    <section
      aria-labelledby="billing-top-up-heading"
      className="space-y-4 rounded-xl border border-border bg-card p-4 @md:p-5"
      data-component="TopUpForm"
    >
      <div>
        <h3
          id="billing-top-up-heading"
          className="text-base font-semibold text-foreground"
        >
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.topUpTitle",
          )}
        </h3>
        {/* An idle wallet needs only a short status under the form heading. */}
        {!hasPendingOrders ? (
          <p className="mt-1 text-sm text-muted-foreground">
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.billing.noActiveOrder",
            )}
          </p>
        ) : null}
      </div>

      <form
        className="space-y-4 border-t border-border pt-4"
        onSubmit={form.handleSubmit(onSubmit)}
        noValidate
      >
        {/* Keep amount validation and the live quote readable in a narrow settings pane. */}
        <div className="grid items-start gap-4 @2xl:grid-cols-2">
          <Field className="min-w-0">
            <FieldLabel
              htmlFor="billing-amount-vnd"
              className="text-xs font-medium text-foreground"
            >
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.amountLabel",
              )}
            </FieldLabel>
            <Input
              id="billing-amount-vnd"
              inputMode="numeric"
              disabled={isSubmitting || showAdditionalConfirmation}
              aria-invalid={
                form.formState.errors.amountVnd ? "true" : undefined
              }
              aria-describedby={
                errorMessage
                  ? "billing-amount-hint billing-amount-error"
                  : "billing-amount-hint"
              }
              placeholder={resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.amountPlaceholder",
              )}
              className="h-8.5"
              {...form.register("amountVnd")}
            />
            {errorMessage ? (
              <FieldError
                id="billing-amount-error"
                errors={[{ message: errorMessage }]}
              />
            ) : null}
            <p
              id="billing-amount-hint"
              className="text-xs text-muted-foreground"
            >
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.amountHint",
              )}
            </p>
          </Field>

          {estimateSlot}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="lg"
            variant={hasPendingOrders ? "outline" : "default"}
            disabled={isSubmitting || showAdditionalConfirmation}
            className="h-auto min-h-9 px-3 py-2 whitespace-normal"
          >
            {isSubmitting
              ? resolveMessage(
                  locale,
                  "pages.workspace.settingsHub.billing.creatingOrder",
                )
              : resolveMessage(
                  locale,
                  hasPendingOrders
                    ? "pages.workspace.settingsHub.billing.createAnotherOrder"
                    : "pages.workspace.settingsHub.billing.createOrder",
                )}
          </Button>
        </div>

        {isSubmitError ? (
          <p role="alert" className="text-xs text-destructive">
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.billing.createOrderError",
            )}
          </p>
        ) : null}

        {showAdditionalConfirmation ? (
          <Alert className="mt-2">
            <AlertTitle>
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.confirmAdditionalOrderTitle",
              )}
            </AlertTitle>
            <AlertDescription>
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.confirmAdditionalOrderDescription",
              )}
            </AlertDescription>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hasPendingHistoryOrder}
                onClick={onOpenExistingOrder}
              >
                {resolveMessage(
                  locale,
                  "pages.workspace.settingsHub.billing.openExistingOrder",
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isSubmitting}
                onClick={onConfirmAdditionalOrder}
              >
                {isSubmitting
                  ? resolveMessage(
                      locale,
                      "pages.workspace.settingsHub.billing.creatingOrder",
                    )
                  : resolveMessage(
                      locale,
                      "pages.workspace.settingsHub.billing.confirmCreateAnotherOrder",
                    )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onCancelAdditionalOrder}
              >
                {resolveMessage(
                  locale,
                  "pages.workspace.settingsHub.billing.cancelAdditionalOrder",
                )}
              </Button>
            </div>
          </Alert>
        ) : null}
      </form>
    </section>
  );
}
