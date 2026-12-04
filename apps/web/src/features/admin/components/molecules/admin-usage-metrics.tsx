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
 * Execution flow: 1. Format tokens, calls, settled credits and failures. 2. Render four responsive indicators.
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
    {
      key: "totalTokens",
      value: formatUsageCount(summary.tokens.totalTokens.known, locale),
    },
    { key: "calls", value: formatUsageCount(summary.calls, locale) },
    {
      key: "creditsUsed",
      value:
        summary.debitedMicrocredits === undefined
          ? "—"
          : formatUsageCredits(summary.debitedMicrocredits, locale),
    },
    {
      key: "errorRate",
      value: new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 1,
      }).format(summary.calls ? summary.failedAttempts / summary.calls : 0),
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
          className="min-w-0 rounded-lg border border-border bg-card p-4"
        >
          <dt className="text-sm text-muted-foreground">{m(item.key)}</dt>
          <dd className="mt-2 break-words text-2xl font-semibold tabular-nums">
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
      {(summary.recoveredLatencyInvocations ?? 0) > 0 ? (
        <p className="col-span-2 text-xs text-muted-foreground lg:col-span-4">
          {m("recoveredLatencyInvocations")}:{" "}
          {formatUsageCount(summary.recoveredLatencyInvocations!, locale)}
        </p>
      ) : null}
      <dl className="col-span-2 flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground lg:col-span-4">
        {(
          [
            "inputTokensIncludingCache",
            "outputTokens",
            "cachedInputTokens",
          ] as const
        ).map((key) => (
          <div key={key} className="flex gap-1">
            <dt>{m(key)}:</dt>
            <dd className="tabular-nums">
              {formatUsageCount(summary.tokens[key].known, locale)}
            </dd>
          </div>
        ))}
        {(["averageDurationMs", "p95DurationMs"] as const).map((key) => (
          <div key={key} className="flex gap-1">
            <dt>{m(key)}:</dt>
            <dd>
              {summary[key] == null
                ? "—"
                : new Intl.NumberFormat(locale, {
                    style: "unit",
                    unit: "millisecond",
                    maximumFractionDigits: 0,
                  }).format(summary[key])}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
