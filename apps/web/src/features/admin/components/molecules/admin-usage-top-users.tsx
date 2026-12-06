"use client";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatUsageCount } from "@/features/billing/utils/customer-usage";
import { formatAdminMoneyCredits } from "../../utils/admin-number-format";
import { USAGE_CHART_METRICS } from "../../config/admin-usage.config";
import { usageMetric } from "../../utils/admin-usage-charts";
import type { UsageComparisonChartProps } from "../../types/admin-usage.types";
import { usageMessage } from "./admin-usage-chart";

/**
 * Business purpose: Let administrators identify the five largest consumers without decoding a chart legend.
 * Business rules:
 * - Display supplied ranked aggregates and recorded account labels; never invent names, photos or previous-period ranks.
 * - Exact token and settled credit values follow the shared metric selection; missing charges remain unavailable.
 * Execution flow: 1. Take the top five accounts. 2. Format exact totals. 3. Expose each account as a history drilldown.
 * Failure cases:
 * - Empty periods show the localized empty state; zero values never divide by zero.
 * Side effects:
 * - Explicit account selection invokes the existing owner filter; no requests or report mutation occur here.
 */
export function AdminUsageTopUsers({
  rows,
  metric,
  title,
  onSelect,
}: UsageComparisonChartProps) {
  const locale = getAppLocaleSnapshot();
  const users = rows.slice(0, 5);
  const maximum = users.reduce(
    (max, row) =>
      usageMetric(row, metric) > max ? usageMetric(row, metric) : max,
    BigInt(1),
  );
  const unit = usageMessage(
    metric === USAGE_CHART_METRICS.credits ? "creditsUsed" : "totalTokens",
  );

  return (
    <section
      data-testid="usage-top-users"
      className="min-w-0 rounded-lg border border-border bg-card p-4 sm:p-5"
    >
      <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        <span className="text-xs text-muted-foreground">{unit}</span>
      </header>
      {!users.length ? (
        <p className="flex min-h-48 items-center justify-center text-sm text-muted-foreground">
          {usageMessage("empty")}
        </p>
      ) : (
        <ol className="divide-y divide-border">
          {users.map((row, index) => {
            // Show only the stored account name; never infer a personal name from an email address.
            const label =
              row.displayName?.trim() || usageMessage("userNameUnavailable");
            const value =
              metric === USAGE_CHART_METRICS.credits
                ? row.summary.debitedMicrocredits === undefined
                  ? "—"
                  : formatAdminMoneyCredits(
                      row.summary.debitedMicrocredits,
                      locale,
                    )
                : formatUsageCount(
                    row.summary.tokens.totalTokens.known,
                    locale,
                  );
            // A relative strip supplements exact totals; BigInt preserves ordering for large usage counts.
            const width =
              Number((usageMetric(row, metric) * BigInt(10000)) / maximum) /
              100;
            return (
              <li key={row.key}>
                <button
                  type="button"
                  onClick={() => onSelect(row.key)}
                  // Inset row content so hover backgrounds retain breathing room on both sides.
                  className="group flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-sm px-3 py-4 text-left transition-colors duration-200 hover:bg-muted/50 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={`${label}: ${value} ${unit}`}
                >
                  <span
                    aria-hidden="true"
                    className="w-4 shrink-0 text-sm tabular-nums text-muted-foreground"
                  >
                    {index + 1}
                  </span>
                  <Avatar className="size-9 shrink-0">
                    <AvatarFallback
                      className={
                        index === 0
                          ? "bg-primary/10 text-sm font-semibold text-primary"
                          : "bg-muted text-sm font-medium"
                      }
                    >
                      {label.slice(0, 1).toLocaleUpperCase(locale)}
                    </AvatarFallback>
                  </Avatar>
                  <span className="min-w-0 flex-1">
                    <span className="block break-all text-sm font-medium group-hover:underline">
                      {label}
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {formatUsageCount(row.summary.calls, locale)}{" "}
                      {usageMessage("calls")}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-2">
                    <span className="text-sm font-semibold tabular-nums sm:text-base">
                      {value}
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-1 w-16 overflow-hidden rounded-full bg-muted sm:w-24"
                    >
                      <span
                        className="block h-full rounded-full bg-primary/60 transition-[width,background-color] duration-300 ease-out group-hover:bg-primary motion-reduce:transition-none"
                        style={{ width: `${width}%` }}
                      />
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
