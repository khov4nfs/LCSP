"use client";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { MailIcon, SaveIcon, CircleCheckIcon } from "lucide-react";
import {
  AI_PROVIDER_MONITORING_DEFAULTS,
  type AiProviderMonitoringSettings,
} from "@lcsp/contracts/shared";
import { ActionButton } from "@/components/molecules/action-button";
import { Input } from "@/components/ui/input";
import {
  useSendAdminAiTestEmail,
  useAdminAiMonitoring,
  useSaveAdminAiMonitoring,
  useCheckAdminAiAccount,
} from "@/lib/api/admin-ai-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import type { MessageKey } from "@lcsp/i18n";
import { adminAiMonitoringSchema } from "../../schemas/admin-ai-monitoring.schema";
import { AI_ALERT_DELIVERY_LABELS } from "../../config/admin-ai-configuration.config";
import { AI_SETTINGS_CONTROL_CLASS } from "../../config/admin-ai-configuration.config";
import {
  formatAdminPercentValue,
  formatAdminProviderQuotaRemaining,
} from "../../utils/admin-number-format";

/**
 * Business purpose: Give Admin visible quota diagnostics and an independent opt-in monitoring policy.
 * Business rules:
 * - Only saved connections may enable polling; no wallet amount is inferred from provider quota.
 * Execution flow:
 * 1. Load saved settings. 2. Edit the validated policy. 3. Explicitly save or check account metadata.
 * Failure cases:
 * - Invalid settings stay editable; failed account checks never replace known quota with zero.
 * Side effects:
 * - Explicit metadata checks and monitoring settings writes; no inference or price changes.
 */
export function AdminAiProviderMonitoring({ id }: { id: string }) {
  const query = useAdminAiMonitoring(id);
  const testEmail = useSendAdminAiTestEmail(id);
  const save = useSaveAdminAiMonitoring(id);
  const check = useCheckAdminAiAccount();
  const form = useForm<AiProviderMonitoringSettings>({
    resolver: zodResolver(adminAiMonitoringSchema),
    defaultValues: { ...AI_PROVIDER_MONITORING_DEFAULTS },
  });
  const t = (key: string) =>
    resolveAppMessage(`pages.admin.aiConfiguration.${key}` as MessageKey);
  useEffect(() => {
    if (query.data && !form.formState.isDirty) form.reset(query.data.settings);
  }, [query.data, form]);
  const account = check.data ?? query.data?.account;
  /**
   * Business purpose: Save only validated monitoring settings without resaving provider keys or models.
   * Business rules:
   * - The independent settings version prevents stale Admin edits from overwriting another policy.
   * Execution flow:
   * 1. Submit validated settings. 2. Reset from acknowledgement. 3. Refresh status.
   * Failure cases:
   * - Rejections retain edits and never report success optimistically.
   * Side effects:
   * - One monitoring update and metadata refresh; no direct email send.
   */
  async function submit(settings: AiProviderMonitoringSettings) {
    if (!query.data) return;
    try {
      const next = await save.mutateAsync({
        version: query.data.version,
        settings,
      });
      form.reset(next.settings);
      await query.refetch();
    } catch {
      /* Mutation state presents the bounded failure. */
    }
  }
  return (
    <section
      className="space-y-4 border-t border-border pt-4"
      aria-label={t("monitoringTitle")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t("monitoringTitle")}</h3>
        <ActionButton
          icon={CircleCheckIcon}
          variant="outline"
          type="button"
          busy={check.isPending}
          disabled={check.isPending}
          onClick={() => {
            void check.mutateAsync(id).catch(() => undefined);
          }}
        >
          {t("checkAccount")}
        </ActionButton>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <ActionButton
          type="button"
          variant="outline"
          icon={MailIcon}
          busy={testEmail.isPending}
          disabled={testEmail.isPending}
          onClick={() => testEmail.mutate()}
        >
          {t("sendTestEmail")}
        </ActionButton>
        {testEmail.isSuccess ? (
          <span role="status" className="text-sm">
            {t("testEmailSent")}
          </span>
        ) : null}
        {testEmail.isError ? (
          <span role="alert" className="text-sm text-destructive">
            {t("testEmailFailed")}
          </span>
        ) : null}
      </div>
      {account ? (
        <dl className="grid grid-cols-2 gap-3 rounded-md bg-muted/40 p-3 text-sm">
          <div>
            <dt className="text-muted-foreground">{t("providerUsed")}</dt>
            <dd className="mt-1 font-semibold tabular-nums">
              {account.quota?.usedPercent != null
                ? `${formatAdminPercentValue(account.quota.usedPercent, getAppLocaleSnapshot())}%`
                : t("providerUnknown")}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("providerRemaining")}</dt>
            <dd className="mt-1 font-semibold tabular-nums">
              {formatAdminProviderQuotaRemaining(
                account.quota,
                getAppLocaleSnapshot(),
              ) ?? t("providerUnknown")}
            </dd>
          </div>
        </dl>
      ) : null}
      {query.data?.lastError && !check.data ? (
        <p role="status" className="text-sm text-destructive">
          {t("monitoringStale")}
        </p>
      ) : null}
      {query.data ? (
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" {...form.register("enabled")} />
            {t("monitoringEnabled")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" {...form.register("emailEnabled")} />
            {t("monitoringEmail")}
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm">
              <span>{t("monitoringThreshold")}</span>
              <Input
                className={AI_SETTINGS_CONTROL_CLASS}
                type="number"
                min={1}
                max={100}
                aria-invalid={!!form.formState.errors.thresholdPercent}
                {...form.register("thresholdPercent", { valueAsNumber: true })}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              <span>{t("monitoringRecipient")}</span>
              <Input
                className={AI_SETTINGS_CONTROL_CLASS}
                type="email"
                aria-invalid={!!form.formState.errors.recipient}
                {...form.register("recipient")}
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <ActionButton
              type="button"
              icon={SaveIcon}
              variant="outline"
              busy={save.isPending}
              disabled={save.isPending}
              onClick={() => void form.handleSubmit(submit)()}
            >
              {t("monitoringSave")}
            </ActionButton>
            {save.isSuccess ? (
              <span role="status" className="text-sm">
                {t("monitoringSaved")}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {t("monitoringLastCheck")}:{" "}
            {query.data.lastCheckedAt
              ? new Date(query.data.lastCheckedAt).toLocaleString()
              : t("providerUnknown")}
          </p>
          {query.data.alertDelivery ? (
            <p role="status" className="text-xs text-muted-foreground">
              {t("monitoringAlertStatus")}:{" "}
              {resolveAppMessage(
                AI_ALERT_DELIVERY_LABELS[query.data.alertDelivery.status],
              )}
            </p>
          ) : null}
          {query.data.alertQueuedAt ? (
            <p className="text-xs text-muted-foreground">
              {t("monitoringQueued")}:{" "}
              {new Date(query.data.alertQueuedAt).toLocaleString()}
            </p>
          ) : null}
        </div>
      ) : null}
      {query.isError ||
      save.isError ||
      check.isError ||
      Object.keys(form.formState.errors).length > 0 ? (
        <p role="alert" className="text-sm text-destructive">
          {t("providerFailed")}
        </p>
      ) : null}
    </section>
  );
}
