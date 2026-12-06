import { Button } from "@/components/ui/button";
import { TriangleAlertIcon } from "lucide-react";
import { USAGE_ALERT_KINDS } from "@lcsp/contracts/billing";
import { usageWarnings } from "../../utils/admin-usage-alerts";
import {
  formatUsageLatency,
  formatUsageErrorRate,
} from "../../utils/admin-usage-display";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatUsageCount } from "@/features/billing/utils/customer-usage";
import {
  formatAdminMoneyCredits,
  formatAdminPercent,
} from "../../utils/admin-number-format";
import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";
import type { UsageMetricsProps } from "../../types/admin-usage.types";

/**
 * Business purpose: Present four system-wide usage indicators without extending the dashboard with duplicate token tables.
 * Business rules:
 * - Totals cover the full filtered window, use exact localized numbers, and never infer charges from reference costs.
 * - Missing settlements are counted beside recorded credits instead of silently presented as complete billing.
 * - Daily warning state uses the independent server-owned day summary, with a labeled daily rate beside unchanged filtered totals.
 * Execution flow: 1. Format settled credits, calls, failure rate and response time. 2. Render four responsive indicators.
 * Failure cases:
 * - Absent financial aggregates display a dash; invalid integer strings reject through the shared formatter.
 * Side effects:
 * - Pure presentation; does not mutate report data or billing state.
 */
export function AdminUsageMetrics({
  summary,
  alerts,
  onViewErrors,
}: UsageMetricsProps) {
  const locale = getAppLocaleSnapshot();
  const m = (key: string) =>
    resolveAppMessage(`pages.admin.usage.${key}` as MessageKey);
  // Global daily policy must not be evaluated against a filtered week, account or model summary.
  const errorWarning = alerts
    ? usageWarnings(alerts.settings, alerts.today).includes(
        USAGE_ALERT_KINDS.errors,
      )
    : false;
  // Overview indicators share one source with charts; detailed token buckets belong in invocation inspection.
  const cards = [
    {
      key: "creditsUsed",
      value:
        summary.debitedMicrocredits === undefined
          ? "—"
          : formatAdminMoneyCredits(summary.debitedMicrocredits, locale),
    },
    { key: "calls", value: formatUsageCount(summary.calls, locale) },
    {
      key: "errorRate",
      value: formatUsageErrorRate(
        summary.calls,
        summary.failedAttempts,
        locale,
      ),
    },
    {
      key: "averageDurationMs",
      value: formatUsageLatency(summary.averageDurationMs, locale),
    },
  ];
  return (
    <section
      data-component="AdminUsageMetrics"
      aria-label={m("overview")}
      className="grid grid-cols-2 gap-3 lg:grid-cols-4"
    >
      {cards.map((item) => (
        <dl
          data-usage-total
          key={item.key}
          data-error-warning={
            item.key === "errorRate" && errorWarning ? true : undefined
          }
          className={`min-w-0 rounded-lg border p-4 sm:p-5 ${item.key === "errorRate" && errorWarning ? "border-admin-warning-border bg-admin-warning-surface" : "border-border bg-card"}`}
        >
          <dt className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
            {m(item.key)}
            {item.key === "errorRate" && errorWarning ? (
              <TriangleAlertIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-admin-warning-foreground"
              />
            ) : null}
          </dt>
          <dd className="mt-2 break-words text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">
            {item.value}
          </dd>
          {item.key === "errorRate" && errorWarning && alerts ? (
            <dd
              role="status"
              className="mt-2 space-y-1 text-xs text-admin-warning-foreground"
            >
              <p className="font-medium">{m("dailyErrorThresholdReached")}</p>
              <p>
                {m("todayErrorRate")}:{" "}
                {formatUsageErrorRate(
                  alerts.today.calls,
                  alerts.today.failedAttempts,
                  locale,
                )}{" "}
                · {m("thresholdLabel")}:{" "}
                {formatAdminPercent(
                  alerts.settings.errorRateLimit / 100,
                  locale,
                )}
              </p>
            </dd>
          ) : null}
          {item.key === "errorRate" &&
          onViewErrors &&
          (errorWarning || summary.failedAttempts > 0) ? (
            <dd className="mt-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onViewErrors}
              >
                {m("viewFailedCalls")}
              </Button>
            </dd>
          ) : null}
          {item.key === "creditsUsed" &&
          (summary.missingSettlementInvocations ?? 0) > 0 ? (
            <dd className="mt-1 text-xs text-muted-foreground">
              {m("notSettled")}:{" "}
              {formatUsageCount(summary.missingSettlementInvocations!, locale)}
            </dd>
          ) : null}
        </dl>
      ))}
    </section>
  );
}
