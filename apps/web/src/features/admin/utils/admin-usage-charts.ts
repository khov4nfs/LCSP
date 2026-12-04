import {
  USAGE_ANALYTICS_DIMENSIONS,
  type AdminUsageAnalytics,
  type AdminUsageQuery,
} from "@lcsp/contracts/billing";
import {
  USAGE_TIME_GRAINS,
  USAGE_CHART_METRICS,
} from "../config/admin-usage.config";
import type {
  UsageChartMetric,
  UsageChartRow,
} from "../types/admin-usage.types";
export type {
  UsageChartMetric,
  UsageChartRow,
} from "../types/admin-usage.types";
/**
 * Business purpose: Rank full-period user/model aggregates without rounding large token or credit totals.
 * Business rules:
 * - Rank only the requested dimension; ties have deterministic key order and missing data never creates charges.
 * Execution flow: 1. Select dimension. 2. Sort exact integer metric descending. 3. Return top rows.
 * Failure cases:
 * - Invalid stored integers reject; the API contract validates successful payloads.
 * Side effects:
 * - Pure projection; never sorts or mutates the source report.
 */
export function rankUsage(
  rows: UsageChartRow[],
  dimension: string,
  metric: UsageChartMetric,
  limit = 10,
) {
  return rows
    .filter(
      (row) =>
        row.dimension === dimension &&
        (dimension !== USAGE_ANALYTICS_DIMENSIONS.USER ||
          row.key !== "PLATFORM"),
    )
    .sort((a, b) => {
      const av = usageMetric(a, metric),
        bv = usageMetric(b, metric);
      return av === bv ? a.key.localeCompare(b.key) : av > bv ? -1 : 1;
    })
    .slice(0, limit);
}
/**
 * Business purpose: Select exact chart magnitude from settled credits or provider-reported total tokens.
 * Business rules:
 * - Missing credit data cannot be inferred from reference estimates; zero is used only for chart geometry, not displayed as a known charge.
 * Execution flow: 1. Select metric. 2. Convert validated integer to BigInt.
 * Failure cases:
 * - Invalid integer strings reject conversion.
 * Side effects:
 * - Pure integer conversion.
 */
export function usageMetric(
  row: UsageChartRow,
  metric: UsageChartMetric,
): bigint {
  return BigInt(
    metric === USAGE_CHART_METRICS.credits
      ? (row.summary.debitedMicrocredits ?? "0")
      : row.summary.tokens.totalTokens.known,
  );
}
/**
 * Business purpose: Plot complete UTC time buckets and preserve gaps for calls missing token evidence.
 * Business rules:
 * - Short periods use hours; longer periods use days. No calls means zero, all token evidence missing means a gap.
 * Execution flow: 1. Choose granularity. 2. Walk bounded buckets. 3. Match full-period aggregates.
 * Failure cases:
 * - Invalid or inverted windows return no points; maximum 90-day window is enforced by API.
 * Side effects:
 * - Pure projection; never fabricates provider usage.
 */
export function usageTimeline(
  report: AdminUsageAnalytics,
  metric: UsageChartMetric = USAGE_CHART_METRICS.tokens,
  grain: string = USAGE_TIME_GRAINS.auto,
) {
  const start = Date.parse(report.from),
    end = Date.parse(report.to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
    return [];
  const monthly = grain === USAGE_TIME_GRAINS.month;
  const hourly = !monthly && end - start <= 86400000;
  const step = hourly ? 3600000 : 86400000;
  const dimension = monthly
    ? USAGE_ANALYTICS_DIMENSIONS.MONTH
    : hourly
      ? USAGE_ANALYTICS_DIMENSIONS.HOUR
      : USAGE_ANALYTICS_DIMENSIONS.DAY;
  const rows = new Map(
    report.breakdowns
      .filter((r) => r.dimension === dimension)
      .map((r) => [r.key, r]),
  );
  const points: { key: string; row?: UsageChartRow; value: bigint | null }[] =
    [];
  const initial = new Date(start);
  for (
    let at = monthly
      ? Date.UTC(initial.getUTCFullYear(), initial.getUTCMonth(), 1)
      : Math.floor(start / step) * step;
    at <= end && points.length < 2161;
  ) {
    const iso = new Date(at).toISOString();
    const key = monthly
      ? iso.slice(0, 7)
      : hourly
        ? iso.slice(0, 13) + ":00:00Z"
        : iso.slice(0, 10);
    const row = rows.get(key);
    const missing =
      row &&
      (metric === USAGE_CHART_METRICS.credits
        ? row.summary.debitedMicrocredits === undefined ||
          (row.summary.missingSettlementInvocations ?? 0) >= row.summary.calls
        : row.summary.tokens.totalTokens.unknownInvocations >=
          row.summary.calls);
    points.push({
      key,
      row,
      value: missing ? null : row ? usageMetric(row, metric) : BigInt(0),
    });
    const date = new Date(at);
    at = monthly
      ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
      : at + step;
  }
  return points;
}

/**
 * Business purpose: Apply a relative reporting window while retaining other Admin filters.
 * Business rules:
 * - Reset pagination when changing period; timestamps remain UTC and the interval is bounded.
 * Execution flow: 1. Compute start. 2. Replace dates and reset page.
 * Failure cases:
 * - Unsupported windows must be blocked by shared query validation at the caller.
 * Side effects:
 * - Returns a new query without persistence.
 */
export function usagePeriod(
  query: AdminUsageQuery,
  days: number,
  now = new Date(),
): AdminUsageQuery {
  return {
    ...query,
    from: new Date(now.getTime() - days * 86400000).toISOString(),
    to: now.toISOString(),
    page: 1,
  };
}
