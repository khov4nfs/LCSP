"use client";

import { useEffect } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ActionButton } from "@/components/molecules/action-button";
import { FilterIcon, RotateCcwIcon } from "lucide-react";
import { AI_SETTINGS_CONTROL_CLASS } from "../../config/admin-ai-configuration.config";
import type { AdminPricingFiltersFormProps } from "../../types/admin-pricing.types";
import { Input } from "@/components/ui/input";
import { resolveAppMessage } from "@/lib/i18n";
import {
  DEFAULT_ADMIN_PRICING_FILTERS,
  PRICING_ASSIGNMENT_STATUS_OPTIONS,
  PRICING_SCOPE_LABEL_KEYS,
  PRICING_SCOPE_OPTIONS,
  PRICING_ASSIGNMENT_STATUS_LABEL_KEYS,
} from "../../config/admin-pricing.config";
import {
  adminPricingFiltersSchema,
  type AdminPricingFilters,
} from "../../schemas/admin-pricing.schema";

/**
 * Read-only filter bar built with React Hook Form + Zod schema (`schemas/admin-pricing.schema.ts`).
 */
export function AdminPricingFiltersForm({
  filters,
  onApply,
  onReset,
  providers,
  models,
}: AdminPricingFiltersFormProps) {
  const form = useForm<AdminPricingFilters>({
    resolver: zodResolver(adminPricingFiltersSchema),
    defaultValues: filters,
  });

  useEffect(() => {
    form.reset(filters);
  }, [filters, form]);

  function handleReset() {
    form.reset(DEFAULT_ADMIN_PRICING_FILTERS);
    onReset();
  }

  return (
    // Dialog owns layout; this form binds only validated filters and explicit apply/reset actions.
    <FormProvider {...form}>
      <form
        onSubmit={form.handleSubmit(onApply)}
        className="grid items-start gap-3 sm:grid-cols-2"
        data-testid="admin-pricing-filters-form"
      >
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-foreground">
          <span>
            {resolveAppMessage("pages.admin.pricing.filters.provider")}
          </span>
          <select
            aria-label={resolveAppMessage(
              "pages.admin.pricing.filters.provider",
            )}
            className={AI_SETTINGS_CONTROL_CLASS}
            {...form.register("provider")}
          >
            <option value="">
              {resolveAppMessage("pages.admin.pricing.filters.allProviders")}
            </option>
            {providers.map((provider) => (
              <option key={provider} value={provider}>
                {provider}
              </option>
            ))}
          </select>
        </label>

        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-foreground">
          <span>
            {resolveAppMessage("pages.admin.pricing.filters.resolvedModel")}
          </span>
          <Input
            className="h-11 rounded-md border-muted-foreground bg-background sm:h-10"
            type="search"
            list="pricing-model-options"
            placeholder={resolveAppMessage(
              "pages.admin.pricing.filters.resolvedModelPlaceholder",
            )}
            {...form.register("resolvedModel")}
          />
          <datalist id="pricing-model-options">
            {models.map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
        </label>

        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-foreground">
          <span>{resolveAppMessage("pages.admin.pricing.filters.scope")}</span>
          <select
            aria-label={resolveAppMessage("pages.admin.pricing.filters.scope")}
            className={AI_SETTINGS_CONTROL_CLASS}
            {...form.register("scope")}
          >
            <option value="">
              {resolveAppMessage("pages.admin.pricing.filters.allScopes")}
            </option>
            {PRICING_SCOPE_OPTIONS.map((scope) => (
              <option key={scope} value={scope}>
                {resolveAppMessage(PRICING_SCOPE_LABEL_KEYS[scope])}
              </option>
            ))}
          </select>
        </label>

        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-foreground">
          <span>{resolveAppMessage("pages.admin.pricing.filters.status")}</span>
          <select
            aria-label={resolveAppMessage("pages.admin.pricing.filters.status")}
            className={AI_SETTINGS_CONTROL_CLASS}
            {...form.register("status")}
          >
            <option value="">
              {resolveAppMessage("pages.admin.pricing.filters.allStatuses")}
            </option>
            {PRICING_ASSIGNMENT_STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>
                {resolveAppMessage(
                  PRICING_ASSIGNMENT_STATUS_LABEL_KEYS[status],
                )}
              </option>
            ))}
          </select>
        </label>

        <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
          <label className="inline-flex min-h-6 items-center gap-2 text-sm font-medium text-foreground">
            <input
              type="checkbox"
              className="size-4 rounded-sm border border-input accent-brand"
              {...form.register("coverageGapOnly")}
            />
            <span>
              {resolveAppMessage("pages.admin.pricing.filters.coverageGapOnly")}
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              icon={FilterIcon}
              className="min-h-11 rounded-md sm:min-h-9"
              type="submit"
              size="sm"
            >
              {resolveAppMessage("pages.admin.pricing.filters.apply")}
            </ActionButton>
            <ActionButton
              icon={RotateCcwIcon}
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 rounded-md sm:min-h-9"
              onClick={handleReset}
            >
              {resolveAppMessage("pages.admin.pricing.filters.reset")}
            </ActionButton>
          </div>
        </div>

        {Object.keys(form.formState.errors).length > 0 ? (
          <p role="alert" className="text-xs text-destructive sm:col-span-2">
            {resolveAppMessage("pages.admin.pricing.filters.invalidFilters")}
          </p>
        ) : null}
      </form>
    </FormProvider>
  );
}
