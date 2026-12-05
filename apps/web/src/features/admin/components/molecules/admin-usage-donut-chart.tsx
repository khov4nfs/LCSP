"use client";
import { CoverageDonut } from "@/components/molecules/coverage-donut";
import { useState } from "react";
import { AdminPagination } from "./admin-pagination";
import { formatUsageErrorRate } from "../../utils/admin-usage-display";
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
 * - The legend pages six categories at a time; the ring and shares always use the full filtered dataset.
 * Execution flow: 1. Sum exact magnitudes. 2. Normalize only drawing geometry. 3. Show labels, shares and operational detail. 4. Coordinate legend focus and delegate history selection.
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
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  // Bound the legend instead of introducing an internal scroll area or hiding categories from the denominator.
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / 6)));
  const visibleRows = rows.slice((currentPage - 1) * 6, currentPage * 6);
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
      className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5"
    >
      <h2 className="text-sm font-semibold">{title}</h2>
      {/* A bounded ring balances sparse categories; the adjacent rows carry the operational detail without a duplicate table. */}
      <div className="mt-4 grid items-center gap-5 md:grid-cols-[auto_minmax(0,1fr)] lg:gap-8">
        <div className="flex justify-center px-2 py-2">
          <CoverageDonut
            size={216}
            className="max-w-full"
            strokeWidth={24}
            segmentGap={5}
            activeSegmentKey={activeKey}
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
        <div role="group" aria-label={title} className={`grid min-w-0 gap-x-5 ${visibleRows.length > 3 ? "lg:grid-cols-2" : ""}`}>
          {visibleRows.map((row) => {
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
                onMouseEnter={() => setActiveKey(row.key)}
                onMouseLeave={() => setActiveKey(null)}
                onFocus={() => setActiveKey(row.key)}
                onBlur={() => setActiveKey(null)}
                aria-label={`${label}: ${value} ${unit}, ${share}`}
                className="group grid min-h-11 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 rounded-md px-3 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
              >
                <span
                  className="mt-1.5 size-2.5 rounded-sm"
                  style={{ background: colors.get(row.key) }}
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className="block break-words text-sm font-semibold">{label}</span>
                  <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>{formatUsageCount(row.summary.calls, locale)} {usageMessage("calls")}</span>
                    <span>{usageMessage("errorRate")}: {formatUsageErrorRate(row.summary.calls, row.summary.failedAttempts, locale)}</span>
                    <span>{usageMessage("creditsUsed")}: {row.summary.debitedMicrocredits === undefined ? "—" : formatUsageCredits(row.summary.debitedMicrocredits, locale)}</span>
                  </span>
                </span>
                <span className="text-right tabular-nums">
                  <span className="block text-lg font-semibold tracking-tight">{value}</span>
                  <span className="block text-xs text-muted-foreground">
                    {share}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {!rows.length ? <p className="mt-4 text-sm text-muted-foreground">{usageMessage("empty")}</p> : null}
      <AdminPagination page={currentPage} totalPages={Math.max(1, Math.ceil(rows.length / 6))} onPageChange={setPage} />
    </section>
  );
}
