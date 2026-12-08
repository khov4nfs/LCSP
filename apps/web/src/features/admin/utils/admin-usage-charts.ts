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
 * - Up to one day uses hours, up to one week uses days, monthly windows use seven-day buckets and longer windows use calendar months.
 * - Quiet buckets are zero; missing evidence remains a gap, including inside a weekly bucket.
 * Execution flow: 1. Choose granularity. 2. Walk bounded buckets. 3. Match full-period aggregates.
 * Failure cases:
 * - Invalid or inverted windows return no points; the API bounds reporting windows to one year.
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
  const monthly =
    grain === USAGE_TIME_GRAINS.month || end - start > 62 * 86400000;
  const weekly = !monthly && end - start > 8 * 86400000;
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
      row.summary.calls > 0 &&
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
  if (!weekly) return points;
  // Sum daily evidence into non-overlapping weeks anchored at the selected start.
  // Any unknown day keeps that weekly value unknown instead of implying a complete total.
  return Array.from({ length: Math.ceil(points.length / 7) }, (_, index) => {
    const days = points.slice(index * 7, index * 7 + 7);
    const recorded = days.flatMap((day) => (day.row ? [day.row] : []));
    const first = recorded[0];
    return {
      key: days[0].key,
      value: days.some((day) => day.value === null)
        ? null
        : days.reduce((sum, day) => sum + (day.value ?? BigInt(0)), BigInt(0)),
      row: first
        ? {
            ...first,
            summary: {
              ...first.summary,
              calls: recorded.reduce((sum, row) => sum + row.summary.calls, 0),
              debitedMicrocredits: recorded.some(
                (row) => row.summary.debitedMicrocredits === undefined,
              )
                ? undefined
                : recorded
                    .reduce(
                      (sum, row) =>
                        sum + BigInt(row.summary.debitedMicrocredits ?? 0),
                      BigInt(0),
                    )
                    .toString(),
            },
          }
        : undefined,
    };
  });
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

/**
 * Business purpose: Name usage time buckets in a familiar calendar format without losing precise tooltip dates.
 * Business rules:
 * - Axis labels use UTC weekdays for daily buckets, bounded day ranges for weeks and month names for annual views.
 * - Detailed labels retain the year and full bucket interval; the final week never extends past the report end.
 * Execution flow: 1. Resolve bucket granularity. 2. Bound weekly intervals. 3. Format in the selected locale.
 * Failure cases:
 * - Invalid timestamps display an unavailable marker rather than an invented date.
 * Side effects:
 * - Pure display formatting; does not regroup or change measured usage.
 */
export function usageTimeLabel(
  report: Pick<AdminUsageAnalytics, "from" | "to">,
  key: string,
  locale: string,
  detailed = false,
): string {
  const at = new Date(key);
  const duration = Date.parse(report.to) - Date.parse(report.from);
  if (!Number.isFinite(at.getTime()) || !Number.isFinite(duration)) return "—";
  const monthly = duration > 62 * 86400000;
  const hourly = duration <= 86400000;
  const weekly = !monthly && duration > 8 * 86400000;
  const format = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    ...(detailed
      ? {
          year: "numeric",
          month: "short",
          ...(monthly ? {} : { day: "2-digit" }),
          ...(hourly
            ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const }
            : {}),
        }
      : monthly
        ? { month: "short" }
        : hourly
          ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const }
          : { weekday: "short" }),
  });
  if (!weekly) return format.format(at);
  // Inclusive day ranges match seven-day aggregation, including a shorter final bucket.
  const end = new Date(
    Math.min(at.getTime() + 6 * 86400000, Date.parse(report.to)),
  );
  if (detailed) return format.formatRange(at, end);
  const day = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    day: "2-digit",
  });
  return `${day.format(at)}–${day.format(end)}`;
}
