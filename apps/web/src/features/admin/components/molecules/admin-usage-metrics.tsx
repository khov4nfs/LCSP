import { formatUsageLatency, formatUsageErrorRate } from "../../utils/admin-usage-display";
import { getAppLocaleSnapshot } from "@/lib/locale";
import {
  formatUsageCount,
  formatUsageCredits,
} from "@/features/billing/utils/customer-usage";
import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";
import type { UsageMetricsProps } from "../../types/admin-usage.types";

/**
 * Business purpose: Present four system-wide usage indicators without extending the dashboard with duplicate token tables.
 * Business rules:
 * - Totals cover the full filtered window, use exact localized numbers, and never infer charges from reference costs.
 * - Missing settlements are counted beside recorded credits instead of silently presented as complete billing.
 * Execution flow: 1. Format settled credits, calls, failure rate and response time. 2. Render four responsive indicators.
 * Failure cases:
 * - Absent financial aggregates display a dash; invalid integer strings reject through the shared formatter.
 * Side effects:
 * - Pure presentation; does not mutate report data or billing state.
 */
export function AdminUsageMetrics({ summary }: UsageMetricsProps) {
  const locale = getAppLocaleSnapshot();
  const m = (key: string) =>
    resolveAppMessage(`pages.admin.usage.${key}` as MessageKey);
  // Overview indicators share one source with charts; detailed token buckets belong in invocation inspection.
  const cards = [
    { key: "creditsUsed", value: summary.debitedMicrocredits === undefined ? "—" : formatUsageCredits(summary.debitedMicrocredits, locale) },
    { key: "calls", value: formatUsageCount(summary.calls, locale) },
    { key: "errorRate", value: formatUsageErrorRate(summary.calls, summary.failedAttempts, locale) },
    { key: "averageDurationMs", value: formatUsageLatency(summary.averageDurationMs, locale) },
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
          className="min-w-0 rounded-lg border border-border bg-card p-4 sm:p-5"
        >
          <dt className="text-sm text-muted-foreground">{m(item.key)}</dt>
          <dd className="mt-2 break-words text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">
            {item.value}
          </dd>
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
