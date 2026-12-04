"use client";
import { USAGE_ALERT_KINDS } from "@lcsp/contracts/billing";
import { useUsageAlertOverview } from "@/lib/api/admin-usage-alert-queries";
import { usageWarnings } from "../../utils/admin-usage-alerts";
import { usageMessage as m } from "./admin-usage-chart";
import {
  formatUsageCount,
  formatUsageCredits,
} from "@/features/billing/utils/customer-usage";
import { getAppLocaleSnapshot } from "@/lib/locale";
// Daily warnings stay independent from report filters and never dispatch notifications or block calls.
export function AdminUsageAlerts() {
  const { data, isError } = useUsageAlertOverview();
  const locale = getAppLocaleSnapshot();
  if (isError)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {m("alertsUnavailable")}
      </p>
    );
  if (!data) return null;
  const warnings = usageWarnings(data.settings, data.today);
  if (!warnings.length) return null;
  return (
    <aside
      aria-label={m("alertsTitle")}
      className="rounded-lg border border-border bg-muted/40 p-3 text-sm"
      role="status"
    >
      <p className="font-semibold">{m("alertsTitle")} · UTC</p>
      <ul className="mt-1 space-y-1">
        {warnings.map((key) => (
          <li key={key}>
            {m(`alert${key}`)}{" "}
            {key === USAGE_ALERT_KINDS.tokens
              ? formatUsageCount(data.today.tokens.totalTokens.known, locale)
              : key === USAGE_ALERT_KINDS.credits
                ? formatUsageCredits(
                    data.today.debitedMicrocredits ?? "0",
                    locale,
                  )
                : new Intl.NumberFormat(locale, {
                    style: "percent",
                    maximumFractionDigits: 1,
                  }).format(
                    data.today.calls
                      ? data.today.failedAttempts / data.today.calls
                      : 0,
                  )}
          </li>
        ))}
      </ul>
    </aside>
  );
}
