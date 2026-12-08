"use client";
import { Controller, useFormContext } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { resolveAppMessage } from "@/lib/i18n";
import {
  BILLING_ADMIN_FILTER_OPTIONS,
  BILLING_ADMIN_GATEWAY_OPTIONS,
} from "../../config/billing-admin.config";
import type { BillingFilters } from "../../types/admin-billing-navigation.types";
import { AdminBillingFilterSelect } from "./admin-billing-filter-select";

/**
 * Business purpose: Bind bounded payment-search and finite status/gateway filters to one validated form.
 * Business rules:
 * - Draft edits stay in form context until Apply; account/order search is server-side and never a long select list.
 * Execution flow:
 * 1. Render search and controlled canonical select fields from the form context.
 * Failure cases:
 * - Form validation prevents unsupported selections or oversized search terms.
 * Side effects:
 * - Changes form draft state only.
 */
export function AdminBillingFilterFields() {
  const { register, control } = useFormContext<BillingFilters>();
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="billing-search">
          {resolveAppMessage("pages.admin.billing.searchLabel")}
        </Label>
        <Input
          className="h-10"
          id="billing-search"
          maxLength={200}
          placeholder={resolveAppMessage(
            "pages.admin.billing.searchPlaceholder",
          )}
          {...register("search")}
        />
      </div>
      {/* Match the primitive size variant so select and search controls stay the same height. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="billing-status">
            {resolveAppMessage("pages.admin.billing.columns.webhook")}
          </Label>
          <Controller
            name="status"
            control={control}
            render={({ field }) => (
              <AdminBillingFilterSelect
                id="billing-status"
                className="data-[size=default]:h-10 w-full"
                ariaLabel={resolveAppMessage("pages.admin.billing.statusAria")}
                value={field.value}
                onValueChange={field.onChange}
                options={BILLING_ADMIN_FILTER_OPTIONS.map((option) => ({
                  value: option.value,
                  label: resolveAppMessage(option.labelKey),
                }))}
              />
            )}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="billing-gateway">
            {resolveAppMessage("pages.admin.billing.columns.gateway")}
          </Label>
          <Controller
            name="gateway"
            control={control}
            render={({ field }) => (
              <AdminBillingFilterSelect
                id="billing-gateway"
                className="data-[size=default]:h-10 w-full"
                ariaLabel={resolveAppMessage("pages.admin.billing.gatewayAria")}
                value={field.value}
                onValueChange={field.onChange}
                options={BILLING_ADMIN_GATEWAY_OPTIONS.map((option) => ({
                  value: option.value,
                  label: resolveAppMessage(option.labelKey),
                }))}
              />
            )}
          />
        </div>
      </div>
    </div>
  );
}
