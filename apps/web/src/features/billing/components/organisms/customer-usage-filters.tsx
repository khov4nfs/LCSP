"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { resolveMessage } from "@lcsp/i18n";
import { FormProvider, useForm } from "react-hook-form";
import { ChevronDownIcon, ListFilterIcon } from "lucide-react";
import { useRef } from "react";

import { Button } from "@/components/ui/button";

import { CUSTOMER_USAGE_PERIODS } from "../../config/customer-usage.config";
import {
  customerUsageFiltersSchema,
  toCustomerUsageQuery,
  type CustomerUsageFilters,
} from "../../schemas/customer-usage.schema";
import { customerUsagePeriod } from "../../utils/customer-usage";
import type { CustomerUsageFiltersProps } from "../../types/customer-usage.types";
import { CustomerUsageFilterFields } from "../molecules/customer-usage-filter-fields";

export function CustomerUsageFiltersForm({
  locale,
  query,
  onApply,
}: CustomerUsageFiltersProps) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const disclosureSummary = useRef<HTMLElement>(null);
  const form = useForm<CustomerUsageFilters>({
    resolver: zodResolver(customerUsageFiltersSchema),
    defaultValues: {
      from: query.from!.slice(0, 10),
      to: query.to!.slice(0, 10),
      provider: query.provider ?? "",
      model: query.model ?? "",
      attemptStatus: query.attemptStatus ?? "",
    },
  });

  /**
   * Business purpose: Apply a quick reporting window without discarding the customer's other filters.
   * Business rules:
   * - Quick periods use validated inclusive UTC days and preserve the applied filters, even when hidden drafts are invalid.
   * Execution flow:
   * 1. Set date fields to the validated period and run page one with the currently applied provider, model and status.
   * Failure cases:
   * - Draft provider, model and status fields stay in the form until explicitly submitted.
   * Side effects:
   * - Updates form dates and may replace the active report query at page one.
   */
  function applyPeriod(days: number) {
    const { from, to, page } = customerUsagePeriod(days);
    form.resetField("from", { defaultValue: from!.slice(0, 10) });
    form.resetField("to", { defaultValue: to!.slice(0, 10) });
    onApply({ ...query, from, to, page });
  }

  /**
   * Business purpose: Replace the active usage query only after the filter draft is valid.
   * Business rules:
   * - Date and filter changes restart pagination and never modify billing settings.
   * Execution flow:
   * 1. Map the validated draft to a bounded query, reveal the results and return focus to the disclosure.
   * Failure cases:
   * - The form resolver prevents invalid drafts from reaching this callback.
   * Side effects:
   * - Changes the query subscription through the parent; no persistence.
   */
  function applyFilters(values: CustomerUsageFilters) {
    onApply(toCustomerUsageQuery(values));
    if (disclosure.current) disclosure.current.open = false;
    disclosureSummary.current?.focus();
  }

  const presets = CUSTOMER_USAGE_PERIODS.map((days) => ({
    days,
    period: customerUsagePeriod(days),
  }));
  const appliedPeriod = presets.find(
    ({ period }) => period.from === query.from && period.to === query.to,
  );
  // Preserve the applied date context when detailed fields are folded away.
  const appliedRange = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).formatRange(new Date(query.from!), new Date(query.to!));

  return (
    <FormProvider {...form}>
      <form
        noValidate
        onSubmit={(event) => void form.handleSubmit(applyFilters)(event)}
        className="space-y-3"
        aria-label={resolveMessage(
          locale,
          "pages.workspace.settingsHub.usage.filters",
        )}
      >
        {/* Keep the common presets visible and apply advanced drafts only on explicit submit. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="flex flex-wrap gap-2"
            role="group"
            aria-label={resolveMessage(
              locale,
              "pages.workspace.settingsHub.usage.period",
            )}
          >
            {presets.map(({ days }) => (
              <Button
                key={days}
                type="button"
                variant={appliedPeriod?.days === days ? "default" : "outline"}
                aria-pressed={appliedPeriod?.days === days}
                size="lg"
                onClick={() => applyPeriod(days)}
              >
                {resolveMessage(
                  locale,
                  "pages.workspace.settingsHub.usage.days",
                ).replace("{days}", String(days))}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.usage.periodRange",
            ).replace("{range}", appliedRange)}
          </p>
        </div>
        <details
          ref={disclosure}
          className="group rounded-xl border border-border bg-card"
        >
          <summary
            ref={disclosureSummary}
            className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ListFilterIcon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.usage.advancedFilters",
            )}
            {query.provider ||
            query.model ||
            query.attemptStatus ||
            !appliedPeriod ? (
              <span
                className="size-2 shrink-0 rounded-full bg-primary"
                aria-hidden="true"
              />
            ) : null}
            <ChevronDownIcon
              aria-hidden="true"
              className="ml-auto size-4 shrink-0 text-muted-foreground group-open:rotate-180"
            />
          </summary>
          <div className="space-y-4 border-t border-border p-4">
            <CustomerUsageFilterFields />
            <p className="text-xs leading-relaxed text-muted-foreground">
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.usage.utcNotice",
              )}
            </p>
            <Button type="submit" size="lg">
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.usage.apply",
              )}
            </Button>
          </div>
        </details>
      </form>
    </FormProvider>
  );
}
