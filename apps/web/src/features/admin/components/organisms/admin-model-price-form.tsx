"use client";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import {
  useAdminAiConfiguration,
  useCreateAdminModelPrice,
} from "@/lib/api/admin-ai-queries";
import { useAdminModelPricingOverviewQuery } from "@/lib/api/admin-pricing-queries";
import {
  adminModelPriceFormSchema,
  toAdminModelPriceRequest,
  type AdminModelPriceFormData,
} from "../../schemas/admin-model-price-form.schema";
import { AI_PRICE_FIELDS } from "../../config/admin-ai-configuration.config";
import type { MessageKey } from "@lcsp/i18n";
/**
 * Business purpose: Let Admin create or replace a model's effective price without a draft workflow.
 * Business rules:
 * - User-visible rates are credits per million tokens; saving never changes existing snapshot values.
 * Execution flow: 1. Select configured model. 2. Enter rates/time and optional assignment. 3. Convert exactly. 4. Submit existing Billing command.
 * Failure cases:
 * - Invalid form or conflicting interval shows an error and preserves input and idempotency identity.
 * Side effects:
 * - Persists a new snapshot/assignment through the BFF; no model calls or wallet debits.
 */
export function AdminModelPriceForm() {
  const config = useAdminAiConfiguration();
  const overview = useAdminModelPricingOverviewQuery();
  const mutation = useCreateAdminModelPrice();
  const [failed, setFailed] = useState(false);
  const form = useForm<AdminModelPriceFormData>({
    resolver: zodResolver(adminModelPriceFormSchema),
    defaultValues: {
      applyImmediately: true,
      modelId: "",
      input: "",
      output: "",
      cache: "",
      cacheWrite: "",
      reasoning: "",
      effectiveFrom: "",
      replacesAssignmentId: "",
      auditReason: "",
      idempotencyKey: crypto.randomUUID(),
    },
  });
  const applyImmediately = useWatch({
    control: form.control,
    name: "applyImmediately",
  });
  const t = (key: string) =>
    resolveAppMessage(`pages.admin.aiConfiguration.${key}` as MessageKey);
  /**
   * Business purpose: Save one validated price while preserving retry identity on failure.
   * Business rules:
   * - Conversion requires the current safe configuration; a success rotates only the next request key.
   * Execution flow: 1. Resolve selected model. 2. Convert form. 3. Save. 4. Generate the next request identity after acknowledgement.
   * Failure cases:
   * - Errors leave input intact and show translated feedback.
   * Side effects:
   * - One price-creation mutation; refreshes pricing metadata through the query hook.
   */
  async function submit(data: AdminModelPriceFormData) {
    setFailed(false);
    try {
      if (!config.data) throw new Error();
      await mutation.mutateAsync(toAdminModelPriceRequest(data, config.data));
      form.setValue("idempotencyKey", crypto.randomUUID());
    } catch {
      setFailed(true);
    }
  }
  return (
    <section className="min-w-0">
      {/* A single control scale aligns selects, token rates and scheduling fields across breakpoints. */}
      <form
        onSubmit={form.handleSubmit(submit)}
        className="grid items-start gap-x-4 gap-y-4 sm:grid-cols-2 lg:grid-cols-3"
        data-testid="model-price-form"
      >
        <label className="grid min-w-0 gap-1.5 text-sm font-medium sm:col-span-2 lg:col-span-3">
          <span>{t("model")}</span>
          <select
            className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            {...form.register("modelId")}
          >
            <option value="">{t("choose")}</option>
            {config.data?.models
              .filter(
                (m) =>
                  m.enabled &&
                  config.data?.connections.some(
                    (c) => c.id === m.connectionId && c.enabled,
                  ),
              )
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} — {m.model}
                </option>
              ))}
          </select>
        </label>
        {AI_PRICE_FIELDS.map((field) => (
          <label
            className="grid min-w-0 gap-1.5 text-sm font-medium"
            key={field.name}
          >
            <span className="flex min-h-10 items-end leading-5">
              {t(field.label)}
            </span>
            <Input
              className="h-10 bg-background font-mono tabular-nums"
              inputMode="decimal"
              {...form.register(field.name)}
            />
          </label>
        ))}
        <label className="flex h-10 items-center gap-2 rounded-lg border border-input bg-muted/30 px-3 text-sm font-medium sm:col-span-2 lg:col-span-3">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-primary"
            {...form.register("applyImmediately")}
          />{" "}
          {t("applyNow")}
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          <span>{t("effectiveFrom")}</span>
          <Input
            className="h-10 bg-background"
            type="datetime-local"
            disabled={!!applyImmediately}
            {...form.register("effectiveFrom")}
          />
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium lg:col-span-2">
          <span>{t("replaces")}</span>
          <select
            className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            {...form.register("replacesAssignmentId")}
          >
            <option value="">{t("choose")}</option>
            {overview.data?.assignments
              .filter((a) => !a.cancelledAt)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.normalizedScopeKey} — {a.id}
                </option>
              ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm font-medium sm:col-span-2 lg:col-span-3">
          <span>{t("reason")}</span>
          <Input
            className="h-10 bg-background"
            {...form.register("auditReason")}
          />
        </label>
        {Object.keys(form.formState.errors).length ? (
          <p
            role="alert"
            className="text-sm text-destructive sm:col-span-2 lg:col-span-3"
          >
            {t("validation")}
          </p>
        ) : null}
        {failed ? (
          <p
            role="alert"
            className="text-sm text-destructive sm:col-span-2 lg:col-span-3"
          >
            {t("priceError")}
          </p>
        ) : mutation.isSuccess ? (
          <p
            role="status"
            className="text-sm text-primary sm:col-span-2 lg:col-span-3"
          >
            {t("priceSaved")}
          </p>
        ) : null}
        <Button
          className="h-10 w-full sm:col-span-2 sm:justify-self-end lg:col-span-3 sm:w-auto"
          type="submit"
          disabled={mutation.isPending || !config.data}
        >
          {t("savePrice")}
        </Button>
      </form>
    </section>
  );
}
