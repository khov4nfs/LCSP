"use client";
import { useId } from "react";
import { formatUsagePeakCredits } from "../../utils/admin-usage-display";
import { usageGroupLabel } from "../../utils/admin-usage-labels";
import type { AdminUsageAnalytics } from "@lcsp/contracts/billing";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatUsageCount } from "@/features/billing/utils/customer-usage";
import {
  formatAdminCompactMoneyCredits,
  formatAdminCompactStat,
  formatAdminMoneyCredits,
} from "../../utils/admin-number-format";
import {
  usageMetric,
  usageTimeline,
  usageTimeLabel,
  type UsageChartMetric,
  type UsageChartRow,
} from "../../utils/admin-usage-charts";
import { USAGE_CHART_METRICS } from "../../config/admin-usage.config";
import type { MessageKey } from "@lcsp/i18n";
export const usageMessage = (key: string) =>
  resolveAppMessage(`pages.admin.usage.${key}` as MessageKey);
/**
 * Business purpose: Compare ranked users or models using vertical columns with exact accessible values.
 * Business rules:
 * - Geometry is normalized with integer arithmetic; labels and tooltips retain exact counts and missing charges.
 * Execution flow: 1. Find largest magnitude. 2. Render proportional columns. 3. Drill into the selected group.
 * Failure cases:
 * - Empty aggregates show the localized empty state; zero magnitudes never divide by zero.
 * Side effects:
 * - Calls the supplied filter action only after explicit user selection.
 */
export function AdminUsageBarChart({
  rows,
  metric,
  onSelect,
  title,
}: {
  rows: UsageChartRow[];
  metric: UsageChartMetric;
  onSelect: (key: string) => void;
  title: string;
}) {
  const locale = getAppLocaleSnapshot();
  const max = rows.reduce(
    (n, row) => (usageMetric(row, metric) > n ? usageMetric(row, metric) : n),
    BigInt(1),
  );
  return (
    <section
      data-testid="usage-column-chart"
      className="min-w-0 rounded-lg border border-border bg-card p-4"
    >
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      {!rows.length ? (
        <p className="flex h-48 items-center justify-center text-sm text-muted-foreground">
          {usageMessage("empty")}
        </p>
      ) : (
        <div className="flex h-48 gap-2" role="group" aria-label={title}>
          {rows.map((row) => {
            const label = usageGroupLabel(row);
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
            return (
              <Tooltip key={row.key}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      onClick={() => onSelect(row.key)}
                      className="group flex min-w-0 flex-1 flex-col items-center gap-2 rounded-sm px-1 focus-visible:outline-2 focus-visible:outline-ring"
                      aria-label={`${label}: ${value}`}
                    />
                  }
                >
                  <span className="text-xs font-medium tabular-nums">
                    {metric === USAGE_CHART_METRICS.credits
                      ? formatAdminCompactMoneyCredits(
                          usageMetric(row, metric),
                          locale,
                        )
                      : formatAdminCompactStat(
                          usageMetric(row, metric),
                          locale,
                        )}
                  </span>
                  <span className="flex w-full flex-1 items-end border-b border-border">
                    <span
                      className="mx-auto block w-3/4 rounded-t-sm bg-primary/80 transition-colors group-hover:bg-primary"
                      style={{
                        height: `${Number((usageMetric(row, metric) * BigInt(10000)) / max) / 100}%`,
                        minHeight: usageMetric(row, metric) > BigInt(0) ? 2 : 0,
                      }}
                    />
                  </span>
                  <span className="block w-full truncate text-xs text-muted-foreground">
                    {label}
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{label}</p>
                  <p className="font-semibold tabular-nums">
                    {value}{" "}
                    {usageMessage(
                      metric === USAGE_CHART_METRICS.credits
                        ? "creditsUsed"
                        : "totalTokens",
                    )}
                  </p>
                  {row.summary.tokens.totalTokens.unknownInvocations > 0 ? (
                    <p>
                      {usageMessage("usageUnknownInvocations")}:{" "}
                      {formatUsageCount(
                        row.summary.tokens.totalTokens.unknownInvocations,
                        locale,
                      )}
                    </p>
                  ) : null}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      )}
    </section>
  );
}
/**
 * Business purpose: Show system token consumption over the selected UTC period as a line chart.
 * Business rules:
 * - Missing token evidence breaks the line; quiet buckets are zero. Keyboard users can inspect every bucket.
 * Execution flow: 1. Build time buckets. 2. Normalize geometry. 3. Render line segments and accessible tooltips.
 * Failure cases:
 * - Empty windows show an empty chart; missing evidence is never interpolated as confirmed usage.
 * Side effects:
 * - Pure visual projection; no provider calls or billing mutations.
 */
export function AdminUsageTrend({
  report,
  metric = USAGE_CHART_METRICS.tokens,
}: {
  report: AdminUsageAnalytics;
  metric?: UsageChartMetric;
}) {
  const locale = getAppLocaleSnapshot();
  const points = usageTimeline(report, metric);
  const fillId = `usage-area-${useId().replace(/:/g, "")}`;
  const formatValue = (value: bigint) =>
    metric === USAGE_CHART_METRICS.credits
      ? formatAdminMoneyCredits(value, locale)
      : formatUsageCount(value.toString(), locale);
  const max = points.reduce(
    (n, p) => (p.value !== null && p.value > n ? p.value : n),
    BigInt(1),
  );
  const duration = Date.parse(report.to) - Date.parse(report.from);
  const peak =
    max === BigInt(1) && !points.some((point) => point.value) ? BigInt(0) : max;
  const peakInterval =
    duration <= 86400000
      ? "peakHour"
      : duration <= 8 * 86400000
        ? "peakDay"
        : duration <= 62 * 86400000
          ? "peakWeek"
          : "peakMonth";
  const total =
    metric === USAGE_CHART_METRICS.credits
      ? report.summary.debitedMicrocredits === undefined
        ? null
        : BigInt(report.summary.debitedMicrocredits)
      : BigInt(report.summary.tokens.totalTokens.known);
  const unit = usageMessage(
    metric === USAGE_CHART_METRICS.credits ? "creditsUsed" : "totalTokens",
  );
  const axisPoints = points
    .map((point, index) => ({ ...point, index }))
    .filter(
      (point, index) =>
        duration > 86400000 || index % 6 === 0 || index === points.length - 1,
    );
  const segments: { d: string; start: number; end: number }[] = [];
  let segment = "";
  let segmentStart = 0;
  let segmentEnd = 0;
  const coords = points.map((p, i) => ({
    x: points.length > 1 ? (i * 1000) / (points.length - 1) : 500,
    y:
      p.value === null
        ? null
        : 180 - Number((p.value * BigInt(16000)) / max) / 100,
  }));
  coords.forEach((p) => {
    if (p.y === null) {
      if (segment)
        segments.push({ d: segment, start: segmentStart, end: segmentEnd });
      segment = "";
    } else {
      if (!segment) segmentStart = p.x;
      segmentEnd = p.x;
      segment += `${segment ? " L" : "M"}${p.x},${p.y}`;
    }
  });
  if (segment)
    segments.push({ d: segment, start: segmentStart, end: segmentEnd });
  return (
    <section
      className="flex min-w-0 flex-col rounded-lg border border-border bg-card p-4 sm:p-5"
      data-testid="usage-trend"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-muted-foreground">
            {usageMessage(
              metric === USAGE_CHART_METRICS.credits ? "trendCredits" : "trend",
            )}
          </h2>
          <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">
            {total === null ? "—" : formatValue(total)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{unit}</p>
        </div>
        <span className="pt-1 text-xs text-muted-foreground">
          {usageMessage("peakUsage")}:{" "}
          {metric === USAGE_CHART_METRICS.credits
            ? formatUsagePeakCredits(peak, locale)
            : formatValue(peak)}{" "}
          {usageMessage(
            metric === USAGE_CHART_METRICS.credits ? "creditUnit" : "tokenUnit",
          )}
          /{usageMessage(peakInterval)}
        </span>
      </header>
      {/* Stable geometry avoids layout jumps; reduced-motion users get the same data without fades. */}
      <div
        key={`${report.from}-${report.to}-${metric}`}
        className="mt-6 flex-1"
      >
        <div className="grid grid-cols-[3rem_1fr] gap-2">
          <div
            aria-hidden="true"
            className="relative h-64 text-right text-xs tabular-nums text-muted-foreground"
          >
            {[max, max / BigInt(2), BigInt(0)].map((value, index) => (
              <span
                key={index}
                className="absolute right-0 -translate-y-1/2"
                style={{ top: `${((20 + index * 80) / 190) * 100}%` }}
              >
                {metric === USAGE_CHART_METRICS.credits
                  ? formatAdminCompactMoneyCredits(value, locale)
                  : formatAdminCompactStat(value, locale)}
              </span>
            ))}
          </div>
          <div>
            <div className="relative h-64">
              <svg
                className="h-full w-full overflow-visible"
                viewBox="0 0 1000 190"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <path
                  d="M0 180H1000 M0 100H1000 M0 20H1000"
                  className="stroke-border/60"
                  fill="none"
                />
                <defs>
                  <linearGradient
                    id={fillId}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                    className="text-primary"
                  >
                    <stop
                      offset="0%"
                      stopColor="currentColor"
                      stopOpacity="0.14"
                    />
                    <stop
                      offset="100%"
                      stopColor="currentColor"
                      stopOpacity="0.01"
                    />
                  </linearGradient>
                </defs>
                {/* The faint fill follows each evidence segment independently, preserving unknown gaps. */}
                {/* A shared mask sweeps all segments together without bridging unknown-data gaps. */}
                <g className="usage-line-reveal">
                  {segments.map(({ d, start, end }, i) => (
                    <g key={i}>
                      <path
                        data-testid="usage-trend-area"
                        d={`${d} L${end},180 L${start},180 Z`}
                        fill={`url(#${fillId})`}
                        className="stroke-none"
                      />
                      <path
                        d={d}
                        className="stroke-primary"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                        fill="none"
                      />
                    </g>
                  ))}
                </g>
              </svg>
              {points.map((point, index) => {
                // Full-height inspection strips cover the plot without changing the measured line geometry.
                const x = coords[index].x / 10;
                const left =
                  index === 0 ? 0 : (x + coords[index - 1].x / 10) / 2;
                const right =
                  index === points.length - 1
                    ? 100
                    : (x + coords[index + 1].x / 10) / 2;
                const offset =
                  right > left ? ((x - left) / (right - left)) * 100 : 50;
                const value =
                  point.value === null
                    ? usageMessage("missingTokens")
                    : formatValue(point.value);
                return (
                  <Tooltip key={point.key}>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          className="group absolute inset-y-0 cursor-crosshair rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
                          style={{
                            left: `${left}%`,
                            width: `${right - left}%`,
                          }}
                          aria-label={`${usageTimeLabel(report, point.key, locale, true)}: ${value}`}
                        />
                      }
                    >
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-0 border-l border-primary/30 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none"
                        style={{ left: `${offset}%` }}
                      />
                      {/* Confirmed measurements remain visible at rest; unknown buckets have no marker. */}
                      {point.value !== null ? (
                        <span
                          data-testid="usage-trend-point"
                          aria-hidden="true"
                          className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-card transition-[transform,background-color] duration-150 group-hover:bg-primary group-focus-visible:bg-primary motion-safe:group-hover:scale-125 motion-safe:group-focus-visible:scale-125 motion-reduce:transition-none"
                          style={{
                            left: `${offset}%`,
                            top: `${((coords[index].y ?? 180) / 190) * 100}%`,
                          }}
                        />
                      ) : null}
                    </TooltipTrigger>
                    <TooltipContent>
                      {/* The axis already names the interval; keep the visual tooltip focused on its measurements. */}
                      <div className="space-y-1">
                        <p className="font-medium tabular-nums">
                          {value} {unit}
                        </p>
                        <p className="mt-1 text-xs">
                          {usageMessage("calls")}:{" "}
                          {formatUsageCount(
                            point.row?.summary.calls ?? 0,
                            locale,
                          )}
                        </p>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
            <div className="mt-3 flex justify-between gap-1 text-xs text-muted-foreground">
              {axisPoints.map((point, index) => (
                <span
                  key={point.key}
                  className={
                    points.length > 8 &&
                    index % 2 === 1 &&
                    index !== axisPoints.length - 1
                      ? "hidden sm:inline"
                      : ""
                  }
                >
                  {usageTimeLabel(report, point.key, locale)}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function AdminUsageMetricSwitch({
  metric,
  onChange,
}: {
  metric: UsageChartMetric;
  onChange: (metric: UsageChartMetric) => void;
}) {
  return (
    <div className="flex gap-1">
      {Object.values(USAGE_CHART_METRICS).map((value) => (
        <Button
          type="button"
          key={value}
          variant={metric === value ? "secondary" : "ghost"}
          aria-pressed={metric === value}
          size="sm"
          onClick={() => onChange(value)}
        >
          {usageMessage(
            value === USAGE_CHART_METRICS.credits
              ? "creditsUsed"
              : "totalTokens",
          )}
        </Button>
      ))}
    </div>
  );
}
