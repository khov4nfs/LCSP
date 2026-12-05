"use client";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { SaveIcon } from "lucide-react";
import type { UsageAlertSettings } from "@lcsp/contracts/billing";
import { ActionButton } from "@/components/molecules/action-button";
import { LoadingText } from "@/components/atoms/loading-text";
import { Input } from "@/components/ui/input";
import {
  useSaveUsageAlerts,
  useUsageAlertOverview,
} from "@/lib/api/admin-usage-alert-queries";
import { adminUsageAlertsFormSchema } from "../../schemas/admin-usage-alerts.schema";
import { usageMessage as m } from "../molecules/admin-usage-chart";
import { USAGE_ALERT_FIELDS } from "../../config/admin-usage.config";
/**
 * Business purpose: Edit shared daily dashboard warning thresholds separately from usage charts.
 * Business rules:
 * - Only explicit submit persists changes; zero budget disables that threshold and all defaults remain non-enforcing.
 * Execution flow: 1. Initialize validated policy. 2. Validate edited form. 3. Save expected version. 4. Reset to confirmed values.
 * Failure cases:
 * - Invalid fields remain editable; stale version or network failure leaves the draft intact.
 * Side effects:
 * - Delegates one versioned settings write; never changes runtime budgets or model selection.
 */
function UsageAlertForm({
  initial,
  save,
  pending,
  saved,
  failed,
}: {
  initial: UsageAlertSettings;
  save: (value: UsageAlertSettings) => Promise<UsageAlertSettings>;
  pending: boolean;
  saved: boolean;
  failed: boolean;
}) {
  const form = useForm<UsageAlertSettings>({
    resolver: zodResolver(adminUsageAlertsFormSchema),
    defaultValues: initial,
  });
  return (
    <form
      className="max-w-3xl space-y-5"
      onSubmit={form.handleSubmit(async (value) => {
        try {
          form.reset(await save(value));
        } catch {
          /* The mutation owns the translated failure; preserve the draft. */
        }
      })}
    >
      <label className="flex items-center gap-3 rounded-lg border border-border bg-card p-4">
        <input
          type="checkbox"
          {...form.register("enabled")}
          className="size-4"
        />
        <span className="text-sm font-medium">{m("alertsEnabled")}</span>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        {USAGE_ALERT_FIELDS.map((key) => (
          <label key={key} className="space-y-2 text-sm">
            <span>{m(key)}</span>
            <Input
              type={
                key === "dailyTokenLimit" || key === "dailyCreditLimit"
                  ? "text"
                  : "number"
              }
              inputMode="decimal"
              {...form.register(key, {
                valueAsNumber:
                  key !== "dailyTokenLimit" && key !== "dailyCreditLimit",
              })}
              aria-invalid={!!form.formState.errors[key]}
            />
          </label>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">{m("alertPolicyHint")}</p>
      {Object.keys(form.formState.errors).length ? (
        <p role="alert" className="text-sm text-destructive">
          {m("invalidAlertSettings")}
        </p>
      ) : null}
      <ActionButton
        type="submit"
        icon={SaveIcon}
        busy={pending}
        complete={saved && !form.formState.isDirty}
      >
        {m("saveAlerts")}
      </ActionButton>
      {saved && !form.formState.isDirty ? (
        <p role="status">{m("alertsSaved")}</p>
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          {m("alertsSaveFailed")}
        </p>
      ) : null}
    </form>
  );
}
export function AdminUsageAlertSettingsPage() {
  const query = useUsageAlertOverview();
  const save = useSaveUsageAlerts();
  return (
    <div className="space-y-6">
      <header className="space-y-2 border-b border-border pb-5">
        <Link href="/admin/usage" className="text-sm text-primary underline">
          {m("backToUsage")}
        </Link>
        <h1 className="text-2xl font-semibold">{m("alertSettings")}</h1>
      </header>
      {query.isPending ? (
        <p role="status">
          <LoadingText text={m("loading")} />
        </p>
      ) : query.isError ? (
        <p role="alert">{m("error")}</p>
      ) : (
        <UsageAlertForm
          key={query.data.settings.version}
          initial={query.data.settings}
          save={save.mutateAsync}
          pending={save.isPending}
          saved={save.isSuccess}
          failed={save.isError}
        />
      )}
    </div>
  );
}
