"use client";
import { useState, useEffect, useRef } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Input } from "@/components/ui/input";
import { ActionButton } from "@/components/molecules/action-button";
import { SaveIcon } from "lucide-react";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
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
import { AI_RUNTIME_PROVIDER } from "@lcsp/contracts/shared";
import {
  normalizeModelPricingScopeKey,
  MODEL_PRICING_SCOPES,
  BILLING_ERROR_CODES,
} from "@lcsp/contracts/billing";
import {
  modelPriceFormDefaults,
  replaceableModelAssignments,
} from "../../utils/admin-model-price-context";
import { formatLocaleDateTimeWithYear } from "@/lib/date-format";
import { getAppLocaleSnapshot } from "@/lib/locale";
import type {
  PricingPriceReview,
  AdminModelPriceFormProps,
} from "../../types/admin-pricing.types";
import { PRICING_ASSIGNMENT_STATUS_LABEL_KEYS } from "../../config/admin-pricing.config";
import { AdminPriceConfirmation } from "../molecules/admin-price-confirmation";
import { modelPriceErrorMessage } from "../../utils/admin-model-price-errors";
import { AdminPriceRateFields } from "../molecules/admin-price-rate-fields";
import type { MessageKey } from "@lcsp/i18n";
/**
 * Business purpose: Let Admin create or replace a model's effective price without a draft workflow.
 * Business rules:
 * - User-visible rates are credits per million tokens; saving never changes existing snapshot values.
 * Execution flow: 1. Select configured model. 2. Enter rates/time and optional assignment. 3. Review captured changes. 4. Explicitly confirm the existing Billing command.
 * Failure cases:
 * - Invalid form or conflicting interval shows an error and preserves input and idempotency identity.
 * Side effects:
 * - Persists a new snapshot/assignment through the BFF; no model calls or wallet debits.
 */
export function AdminModelPriceForm({
  initialCoverage,
  onSaved,
}: AdminModelPriceFormProps = {}) {
  const config = useAdminAiConfiguration();
  const overview = useAdminModelPricingOverviewQuery();
  const mutation = useCreateAdminModelPrice();
  const [review, setReview] = useState<PricingPriceReview | null>(null);
  const [failed, setFailed] = useState<MessageKey | null>(null);
  const saving = useRef(false);
  const mounted = useRef(true);
  // A completed request may refresh the shared cache after dismissal, but cannot close or mark a newer dialog as saved.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const lastAttempt = useRef<{ payload: string; key: string } | null>(null);
  const form = useForm<AdminModelPriceFormData>({
    resolver: zodResolver(adminModelPriceFormSchema),
    defaultValues: modelPriceFormDefaults("", initialCoverage),
  });
  const initialized = useRef(false);
  const replacementInitialized = useRef(false);
  const modelId = useWatch({ control: form.control, name: "modelId" });
  const selectedModel = config.data?.models.find(
    (model) => model.id === modelId,
  );
  const selectedConnection = config.data?.connections.find(
    (connection) => connection.id === selectedModel?.connectionId,
  );
  const scopeKey =
    selectedModel && selectedConnection
      ? normalizeModelPricingScopeKey(
          MODEL_PRICING_SCOPES.exactModel,
          AI_RUNTIME_PROVIDER[selectedConnection.protocol],
          selectedModel.model,
        )
      : "";
  const candidates =
    overview.data && scopeKey
      ? replaceableModelAssignments(overview.data, scopeKey)
      : [];
  // Initialize the row context once after configuration loads; later refreshes must not erase edits.
  useEffect(() => {
    if (
      initialized.current ||
      !initialCoverage ||
      !config.data ||
      !overview.data
    )
      return;
    const model = config.data.models.find(
      (item) =>
        item.enabled &&
        item.model === initialCoverage.resolvedModel &&
        config.data?.connections.some(
          (connection) =>
            connection.id === item.connectionId &&
            connection.enabled &&
            AI_RUNTIME_PROVIDER[connection.protocol] ===
              initialCoverage.provider,
        ),
    );
    if (model) form.setValue("modelId", model.id);
    initialized.current = true;
  }, [initialCoverage, config.data, overview.data, form]);
  // Wait until the selected model's options are mounted before assigning an uncontrolled native select value.
  useEffect(() => {
    if (
      replacementInitialized.current ||
      !initialCoverage ||
      !modelId ||
      !scopeKey ||
      !overview.data
    )
      return;
    const active = replaceableModelAssignments(overview.data, scopeKey).filter(
      (item) => item.effectiveFrom <= overview.data!.dbUtcNow,
    );
    if (active.length === 1)
      form.setValue("replacesAssignmentId", active[0].id);
    replacementInitialized.current = true;
  }, [initialCoverage, modelId, scopeKey, overview.data, form]);
  const applyImmediately = useWatch({
    control: form.control,
    name: "applyImmediately",
  });
  const t = (key: string) =>
    resolveAppMessage(`pages.admin.aiConfiguration.${key}` as MessageKey);
  /**
   * Business purpose: Show a validated price change for explicit administrator confirmation before any write.
   * Business rules:
   * - Review captures the canonical request, model identity and selected interval end; opening it never creates a price or changes retry identity.
   * Execution flow: 1. Validate model and replacement. 2. Convert the RHF draft. 3. Capture the request and show the review step.
   * Failure cases:
   * - Stale replacement or invalid rates keep the editable draft and display translated feedback.
   * Side effects:
   * - Local review state only; no network mutation or wallet debit.
   */
  function reviewChanges(data: AdminModelPriceFormData) {
    if (saving.current) return;
    setFailed(null);
    try {
      if (!config.data || !selectedModel) throw new Error();
      if (
        data.replacesAssignmentId &&
        !candidates.some(
          (candidate) => candidate.id === data.replacesAssignmentId,
        )
      )
        throw new Error(BILLING_ERROR_CODES.modelPricingInvalidState);
      const request = toAdminModelPriceRequest(
        data,
        config.data,
        initialCoverage?.rates,
      );
      // Pin the known end in the confirmed request; a stale changed boundary is then rejected by the server.
      const replaced = candidates.find(
        (candidate) => candidate.id === data.replacesAssignmentId,
      );
      if (replaced?.effectiveTo) request.effectiveTo = replaced.effectiveTo;
      setReview({ data: { ...data }, request, modelName: selectedModel.name });
    } catch (error) {
      setFailed(modelPriceErrorMessage(error));
    }
  }

  /**
   * Business purpose: Save only the explicitly confirmed price while preserving retry identity on failure.
   * Business rules:
   * - Identical retries retain their request key; changed requests get a fresh identity and a synchronous guard prevents duplicate in-flight saves.
   * - A dismissed form never applies late save feedback to another dialog; shared cache refresh remains owned by the mutation hook.
   * Execution flow: 1. Lock confirm. 2. Recheck replacement eligibility. 3. Pin retry identity for the reviewed canonical request. 4. Save, reset draft baseline and report acknowledgement.
   * Failure cases:
   * - Errors leave input intact and show translated feedback.
   * Side effects:
   * - One price-creation mutation; refreshes pricing metadata through the query hook.
   */
  async function submit(confirmed: PricingPriceReview) {
    const { data, request } = confirmed;
    if (saving.current) return;
    saving.current = true;
    setFailed(null);
    try {
      if (!config.data) throw new Error();
      if (
        data.replacesAssignmentId &&
        !candidates.some(
          (candidate) => candidate.id === data.replacesAssignmentId,
        )
      )
        throw new Error(BILLING_ERROR_CODES.modelPricingInvalidState);
      // Compare the canonical request rather than UI dirtiness so an exact retry reuses the same server operation.
      const payload = JSON.stringify({ ...request, idempotencyKey: undefined });
      const key =
        lastAttempt.current?.payload === payload
          ? lastAttempt.current.key
          : lastAttempt.current
            ? crypto.randomUUID()
            : request.idempotencyKey;
      lastAttempt.current = { payload, key };
      form.setValue("idempotencyKey", key);
      const result = await mutation.mutateAsync({
        ...request,
        idempotencyKey: key,
      });
      if (!mounted.current) return;
      setReview(null);
      form.reset({ ...data, idempotencyKey: crypto.randomUUID() });
      lastAttempt.current = null;
      onSaved?.(result);
    } catch (error) {
      if (mounted.current) {
        setReview(null);
        setFailed(modelPriceErrorMessage(error));
      }
    } finally {
      saving.current = false;
    }
  }

  return (
    <section className="min-w-0">
      {/* A single control scale aligns selects, token rates and scheduling fields across breakpoints. */}
      {initialCoverage && config.data && !selectedModel ? (
        <p role="alert" className="mb-4 text-sm text-destructive">
          {t("modelUnavailableForPricing")}
        </p>
      ) : null}
      <FormProvider {...form}>
        {review ? (
          <AdminPriceConfirmation
            review={review}
            currentRates={initialCoverage?.rates}
            pending={mutation.isPending}
            onBack={() => setReview(null)}
            onConfirm={() => {
              void submit(review);
            }}
          />
        ) : (
          <form
            noValidate
            onSubmit={(event) => {
              void form.handleSubmit(reviewChanges)(event);
            }}
            className="space-y-5"
            data-testid="model-price-form"
          >
            <fieldset
              disabled={mutation.isPending || form.formState.isSubmitting}
              className="min-w-0 space-y-5"
            >
              <label className="grid min-w-0 gap-1.5 text-sm font-medium sm:col-span-2">
                <span className="text-base font-semibold">
                  {t("modelSection")}
                </span>
                {initialCoverage && selectedModel ? (
                  <div className="rounded-md border border-border bg-muted/30 px-3 py-2">
                    <span className="block font-semibold">
                      {selectedModel.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {initialCoverage.provider} ·{" "}
                      {initialCoverage.resolvedModel}
                    </span>
                  </div>
                ) : (
                  <select
                    className="h-11 w-full min-w-0 cursor-pointer rounded-md border border-muted-foreground bg-background px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-10 sm:text-sm"
                    {...form.register("modelId", {
                      onChange: () => form.setValue("replacesAssignmentId", ""),
                    })}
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
                          {m.name}: {m.model}
                        </option>
                      ))}
                  </select>
                )}
                {form.formState.errors.modelId ? (
                  <span role="alert" className="text-sm text-destructive">
                    {t("requiredError")}
                  </span>
                ) : null}
              </label>
              <AdminPriceRateFields currentRates={initialCoverage?.rates} />
              <fieldset className="grid min-w-0 items-start gap-4 border-t border-border pt-4 sm:grid-cols-2">
                <legend className="px-0 text-base font-semibold">
                  {t("scheduleSection")}
                </legend>
                <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm font-medium sm:col-span-2">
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
                    className="h-11 rounded-md border-muted-foreground bg-background sm:h-10"
                    type="datetime-local"
                    aria-label={t("effectiveFrom")}
                    disabled={!!applyImmediately}
                    aria-invalid={Boolean(form.formState.errors.effectiveFrom)}
                    aria-describedby="pricing-time-help"
                    {...form.register("effectiveFrom")}
                  />
                  <span
                    id="pricing-time-help"
                    data-testid="pricing-local-timezone"
                    className="text-xs font-normal text-muted-foreground"
                  >
                    {formatAppMessage(
                      "pages.admin.aiConfiguration.localTimezone",
                      {
                        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                      },
                    )}
                  </span>
                  {form.formState.errors.effectiveFrom ? (
                    <span role="alert" className="text-sm text-destructive">
                      {t("timeError")}
                    </span>
                  ) : null}
                </label>
                <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                  <span>{t("replaces")}</span>
                  <select
                    className="h-11 w-full min-w-0 cursor-pointer rounded-md border border-muted-foreground bg-background px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-10 sm:text-sm"
                    {...form.register("replacesAssignmentId")}
                  >
                    <option value="">{t("choose")}</option>
                    {candidates.map((a) => (
                      <option key={a.id} value={a.id}>
                        {formatLocaleDateTimeWithYear(
                          a.effectiveFrom,
                          getAppLocaleSnapshot(),
                        )}{" "}
                        —{" "}
                        {resolveAppMessage(
                          PRICING_ASSIGNMENT_STATUS_LABEL_KEYS[a.status],
                        )}
                      </option>
                    ))}
                  </select>
                </label>
              </fieldset>
              <label className="grid min-w-0 gap-1.5 text-sm font-medium sm:col-span-2">
                <span>{t("reason")}</span>
                <Input
                  className="h-11 rounded-md border-muted-foreground bg-background sm:h-10"
                  aria-label={t("reason")}
                  aria-invalid={Boolean(form.formState.errors.auditReason)}
                  aria-describedby={
                    form.formState.errors.auditReason
                      ? "pricing-reason-error"
                      : undefined
                  }
                  {...form.register("auditReason")}
                />
                {form.formState.errors.auditReason ? (
                  <span
                    id="pricing-reason-error"
                    role="alert"
                    className="text-sm text-destructive"
                  >
                    {t("requiredError")}
                  </span>
                ) : null}
              </label>
            </fieldset>
            {Object.keys(form.formState.errors).length ? (
              <p
                role="alert"
                className="text-sm text-destructive sm:col-span-2"
              >
                {t("validation")}
              </p>
            ) : null}
            {failed ? (
              <p
                role="alert"
                className="text-sm text-destructive sm:col-span-2"
              >
                {resolveAppMessage(failed)}
              </p>
            ) : mutation.isSuccess && !form.formState.isDirty ? (
              <p role="status" className="text-sm text-primary sm:col-span-2">
                {t("priceSaved")}
              </p>
            ) : null}
            <ActionButton
              icon={SaveIcon}
              busy={mutation.isPending || form.formState.isSubmitting}
              complete={mutation.isSuccess && !form.formState.isDirty}
              busyLabel={resolveAppMessage("pages.admin.actions.saving")}
              className="h-11 w-full rounded-md sm:col-span-2 sm:h-10 sm:w-auto sm:justify-self-end"
              type="submit"
              disabled={
                mutation.isPending ||
                form.formState.isSubmitting ||
                (mutation.isSuccess && !form.formState.isDirty) ||
                !config.data ||
                Boolean(initialCoverage && !selectedModel)
              }
            >
              {t(applyImmediately ? "applyPrice" : "schedulePrice")}
            </ActionButton>
          </form>
        )}
      </FormProvider>
    </section>
  );
}
