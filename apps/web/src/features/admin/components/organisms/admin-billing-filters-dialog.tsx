"use client";
import { useEffect } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  BILLING_ADMIN_PAYMENT_FILTERS,
  BILLING_ADMIN_GATEWAYS,
} from "@lcsp/contracts/billing";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import { billingFiltersSchema } from "../../schemas/admin-billing.schema";
import type {
  BillingFilters,
  BillingFiltersDialogProps,
} from "../../types/admin-billing-navigation.types";
import { AdminBillingFilterFields } from "../molecules/admin-billing-filter-fields";

/**
 * Business purpose: Stage transaction filters in a compact modal without moving the report layout.
 * Business rules:
 * - Cancel preserves the applied report; Reset edits the draft and Apply commits validated filters.
 * Execution flow:
 * 1. Restore the applied values whenever the dialog opens.
 * 2. Validate the form and delegate Apply to the read-only report container.
 * Failure cases:
 * - Invalid drafts stay open with a localized validation message; no financial requests occur.
 * Side effects:
 * - Form draft state only until the parent applies a validated selection.
 */
export function AdminBillingFiltersDialog({
  open,
  values,
  onClose,
  onApply,
}: BillingFiltersDialogProps) {
  const form = useForm<BillingFilters>({
    resolver: zodResolver(billingFiltersSchema),
    defaultValues: values,
  });
  const { reset } = form;
  useEffect(() => {
    if (open)
      reset({
        status: values.status,
        gateway: values.gateway,
        search: values.search,
      });
  }, [open, values.status, values.gateway, values.search, reset]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)]"
        closeLabel={resolveAppMessage("pages.admin.billing.actions.close")}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {resolveAppMessage("pages.admin.billing.filtersTitle")}
          </DialogTitle>
        </DialogHeader>
        <FormProvider {...form}>
          <form
            onSubmit={form.handleSubmit(onApply)}
            className="min-h-0 overflow-y-auto"
          >
            <DialogBody>
              <AdminBillingFilterFields />
              {Object.keys(form.formState.errors).length ? (
                <p role="alert" className="text-sm text-destructive">
                  {resolveAppMessage("pages.admin.billing.invalidFilters")}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter className="flex-row flex-wrap justify-between">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  reset({
                    status: BILLING_ADMIN_PAYMENT_FILTERS.all,
                    gateway: BILLING_ADMIN_GATEWAYS.all,
                    search: "",
                  })
                }
              >
                {resolveAppMessage("pages.admin.billing.resetFilters")}
              </Button>
              <Button type="submit">
                {resolveAppMessage("pages.admin.billing.applyFilters")}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
}
