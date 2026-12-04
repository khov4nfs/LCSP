"use client";
import { USAGE_FEATURE_LABEL_KEYS } from "../../config/admin-usage.config";
import { useState } from "react";
import { USAGE_TIME_GRAINS } from "../../config/admin-usage.config";
import { USAGE_ANALYTICS_DIMENSIONS } from "@lcsp/contracts/billing";
import type { AdminUsageAnalytics } from "@lcsp/contracts/billing";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import {
  formatUsageCount,
  formatUsageCredits,
} from "@/features/billing/utils/customer-usage";
import {
  usageMetric,
  usageTimeline,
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
  const compact = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  return (
    <section className="min-w-0 rounded-lg border border-border bg-card p-4">
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      {!rows.length ? (
        <p className="flex h-48 items-center justify-center text-sm text-muted-foreground">
          {usageMessage("empty")}
        </p>
      ) : (
        <div className="flex h-48 gap-2" role="group" aria-label={title}>
          {rows.map((row) => {
            const label =
              row.dimension === USAGE_ANALYTICS_DIMENSIONS.FEATURE &&
              USAGE_FEATURE_LABEL_KEYS[row.key]
                ? usageMessage(USAGE_FEATURE_LABEL_KEYS[row.key])
                : (row.label ??
                  (row.key === "PLATFORM"
                    ? usageMessage("platform")
                    : row.dimension === USAGE_ANALYTICS_DIMENSIONS.USER
                      ? usageMessage("userUnavailable")
                      : row.key));
            const value =
              metric === USAGE_CHART_METRICS.credits
                ? row.summary.debitedMicrocredits === undefined
                  ? "—"
                  : formatUsageCredits(row.summary.debitedMicrocredits, locale)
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
                    {compact.format(
                      metric === USAGE_CHART_METRICS.credits
                        ? Number(usageMetric(row, metric)) / 1e6
                        : Number(usageMetric(row, metric)),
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
  const [grain, setGrain] = useState<string>(USAGE_TIME_GRAINS.auto);
  const points = usageTimeline(report, metric, grain);
  const formatValue = (value: bigint) =>
    metric === USAGE_CHART_METRICS.credits
      ? formatUsageCredits(value.toString(), locale)
      : formatUsageCount(value.toString(), locale);
  const max = points.reduce(
    (n, p) => (p.value !== null && p.value > n ? p.value : n),
    BigInt(1),
  );
  const hourly =
    grain !== USAGE_TIME_GRAINS.month &&
    Date.parse(report.to) - Date.parse(report.from) <= 86400000;
  const date = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    ...(hourly
      ? { hour: "2-digit", minute: "2-digit" }
      : grain === USAGE_TIME_GRAINS.month
        ? { month: "2-digit", year: "numeric" }
        : { day: "2-digit", month: "2-digit" }),
  });
  const segments: string[] = [];
  let segment = "";
  const coords = points.map((p, i) => ({
    x: points.length > 1 ? (i * 1000) / (points.length - 1) : 500,
    y:
      p.value === null
        ? null
        : 180 - Number((p.value * BigInt(16000)) / max) / 100,
  }));
  coords.forEach((p) => {
    if (p.y === null) {
      if (segment) segments.push(segment);
      segment = "";
    } else segment += `${segment ? " L" : "M"}${p.x},${p.y}`;
  });
  if (segment) segments.push(segment);
  return (
    <section
      className="min-w-0 rounded-lg border border-border bg-card p-4"
      data-testid="usage-trend"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          {usageMessage(
            metric === USAGE_CHART_METRICS.credits ? "trendCredits" : "trend",
          )}
        </h2>
        <select
          aria-label={usageMessage("timeGrain")}
          className="min-h-9 rounded-md border border-input bg-background px-2 text-xs"
          value={grain}
          onChange={(event) => setGrain(event.target.value)}
        >
          {Object.values(USAGE_TIME_GRAINS).map((value) => (
            <option key={value} value={value}>
              {usageMessage(
                value === USAGE_TIME_GRAINS.month
                  ? "monthly"
                  : "automaticGrain",
              )}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">
          {formatValue(
            max === BigInt(1) && !points.some((p) => p.value) ? BigInt(0) : max,
          )}{" "}
          {usageMessage(
            metric === USAGE_CHART_METRICS.credits
              ? "creditsUsed"
              : "totalTokens",
          )}{" "}
          · UTC
        </span>
      </div>
      <div className="relative h-40">
        <svg
          className="h-full w-full overflow-visible"
          viewBox="0 0 1000 190"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d="M0 180H1000 M0 100H1000 M0 20H1000"
            className="stroke-border"
            fill="none"
            strokeDasharray="4 4"
          />
          {segments.map((d, i) => (
            <path
              key={i}
              d={d}
              className="stroke-primary"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
              fill="none"
            />
          ))}
        </svg>
        {points.map((p, i) => (
          <Tooltip key={p.key}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full focus-visible:outline-2 focus-visible:outline-ring"
                  style={{
                    left: `${coords[i].x / 10}%`,
                    top: `${((coords[i].y ?? 180) / 190) * 100}%`,
                  }}
                  aria-label={`${date.format(new Date(p.key))}: ${p.value === null ? usageMessage("missingTokens") : formatValue(p.value)}`}
                />
              }
            >
              <span className="mx-auto block size-1.5 rounded-full bg-primary" />
            </TooltipTrigger>
            <TooltipContent>
              <p>{date.format(new Date(p.key))} UTC</p>
              <p>
                {p.value === null
                  ? usageMessage("missingTokens")
                  : `${formatValue(p.value)} ${usageMessage(metric === USAGE_CHART_METRICS.credits ? "creditsUsed" : "totalTokens")}`}
              </p>
              <p>
                {usageMessage("calls")}:{" "}
                {formatUsageCount(p.row?.summary.calls ?? 0, locale)}
              </p>
              <p>
                {usageMessage("creditsUsed")}:{" "}
                {p.row?.summary.debitedMicrocredits === undefined
                  ? "—"
                  : formatUsageCredits(
                      p.row.summary.debitedMicrocredits,
                      locale,
                    )}
              </p>
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-muted-foreground">
        {[points[0], points.at(-1)].map((p, i) => (
          <span key={i}>{p ? date.format(new Date(p.key)) : "—"}</span>
        ))}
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
