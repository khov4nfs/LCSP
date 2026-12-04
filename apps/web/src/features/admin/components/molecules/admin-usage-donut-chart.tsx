"use client";
import { CoverageDonut } from "@/components/molecules/coverage-donut";
import { DASHBOARD_SURFACES } from "@/components/types/dashboard-primitives.types";
import { getAppLocaleSnapshot } from "@/lib/locale";
import {
  formatUsageCount,
  formatUsageCredits,
} from "@/features/billing/utils/customer-usage";
import {
  USAGE_CHART_METRICS,
  USAGE_DONUT_COLORS,
} from "../../config/admin-usage.config";
import { usageMetric } from "../../utils/admin-usage-charts";
import { usageGroupLabel } from "../../utils/admin-usage-labels";
import type { UsageComparisonChartProps } from "../../types/admin-usage.types";
import { usageMessage } from "./admin-usage-chart";

/**
 * Business purpose: Show recorded model, provider, agent and feature shares while keeping every declared category discoverable.
 * Business rules:
 * - Denominators use the complete filtered ranking, independent of table pagination; exact integers remain in the legend.
 * - Zero categories create no slice; unknown values remain unavailable instead of inventing consumption.
 * Execution flow: 1. Sum exact magnitudes. 2. Normalize only drawing geometry. 3. Show full labels and shares. 4. Drill through explicit legend actions.
 * Failure cases:
 * - An all-zero scope renders the shared neutral ring; unavailable active metrics show a dash.
 * Side effects:
 * - Pure chart projection and delegated history selection; no API writes or financial changes.
 */
export function AdminUsageDonutChart({
  rows,
  metric,
  title,
  onSelect,
}: UsageComparisonChartProps) {
  const locale = getAppLocaleSnapshot();
  const unit = usageMessage(
    metric === USAGE_CHART_METRICS.credits ? "creditsUsed" : "totalTokens",
  );
  const total = rows.reduce(
    (sum, row) => sum + usageMetric(row, metric),
    BigInt(0),
  );
  // Stable key ordering keeps category colors unchanged when switching token/credit sorting.
  const colors = new Map(
    [...rows]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((row, index) => [
        row.key,
        USAGE_DONUT_COLORS[index % USAGE_DONUT_COLORS.length],
      ]),
  );
  const segments = rows.map((row) => ({
    key: row.key,
    label: usageGroupLabel(row),
    color: colors.get(row.key)!,
    count:
      total > BigInt(0)
        ? Number((usageMetric(row, metric) * BigInt(1000000000)) / total)
        : 0,
  }));
  const geometryTotal = segments.reduce(
    (sum, segment) => sum + segment.count,
    0,
  );
  const exactTotal =
    metric === USAGE_CHART_METRICS.credits
      ? formatUsageCredits(total.toString(), locale)
      : formatUsageCount(total.toString(), locale);
  const unknownActive = rows.some(
    (row) =>
      row.summary.calls > 0 &&
      (metric === USAGE_CHART_METRICS.credits
        ? row.summary.debitedMicrocredits === undefined
        : row.summary.tokens.totalTokens.unknownInvocations >=
          row.summary.calls),
  );
  const compact = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(
    Number(total) / (metric === USAGE_CHART_METRICS.credits ? 1000000 : 1),
  );
  return (
    <section
      data-testid="usage-donut-chart"
      className="min-w-0 rounded-lg border border-border bg-card p-4 sm:p-5"
    >
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="mt-4 grid items-center gap-6 sm:grid-cols-[auto_minmax(0,1fr)]">
        <div className="flex justify-center py-2">
          <CoverageDonut
            size={208}
            strokeWidth={26}
            segments={segments}
            total={geometryTotal}
            centerValue={
              total === BigInt(0) && unknownActive
                ? "—"
                : exactTotal.length <= 8
                  ? exactTotal
                  : compact
            }
            centerLabel={unit}
            surface={DASHBOARD_SURFACES.light}
            ariaLabel={`${title}: ${total === BigInt(0) && unknownActive ? "—" : exactTotal} ${unit}`}
          />
        </div>
        <div role="group" aria-label={title} className="grid gap-x-4 gap-y-1 lg:grid-cols-2">
          {rows.map((row) => {
            const label = usageGroupLabel(row);
            const magnitude = usageMetric(row, metric);
            const known =
              metric === USAGE_CHART_METRICS.credits
                ? row.summary.debitedMicrocredits !== undefined
                : row.summary.calls === 0 ||
                  row.summary.tokens.totalTokens.unknownInvocations <
                    row.summary.calls;
            const value = !known
              ? "—"
              : metric === USAGE_CHART_METRICS.credits
                ? formatUsageCredits(magnitude.toString(), locale)
                : formatUsageCount(magnitude.toString(), locale);
            const share = !known
              ? "—"
              : new Intl.NumberFormat(locale, {
                  style: "percent",
                  maximumFractionDigits: 1,
                }).format(
                  total
                    ? Number((magnitude * BigInt(10000)) / total) / 10000
                    : 0,
                );
            return (
              <button
                key={row.key}
                type="button"
                onClick={() => onSelect(row.key)}
                aria-label={`${label}: ${value} ${unit}, ${share}`}
                className="grid min-h-11 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span
                  className="size-2.5 rounded-full"
                  style={{ background: colors.get(row.key) }}
                  aria-hidden="true"
                />
                <span className="break-words text-sm">{label}</span>
                <span className="text-right tabular-nums">
                  <span className="block text-sm font-semibold">{value}</span>
                  <span className="block text-xs text-muted-foreground">
                    {share}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
