import type { BillingAdminSummary } from "@lcsp/contracts/billing";

/**
 * Business purpose: Keep longer billing trends readable without discarding received money.
 * Business rules:
 * - Windows up to 31 days retain daily buckets; longer windows use consecutive seven-day groups anchored to the report start.
 * - Partial final groups remain visible and amounts retain exact integer precision.
 * Execution flow:
 * 1. Traverse ordered API daily buckets and combine each display group.
 * 2. Return inclusive date bounds and exact summed VND amounts for plotting and tooltips.
 * Failure cases:
 * - Empty reports return no buckets; malformed amounts are rejected by the API contract.
 * Side effects:
 * - Pure transformation; source data and financial records remain unchanged.
 */
export function groupBillingTrend(
  trend: BillingAdminSummary["settledTopUpTrend"],
) {
  // Group only presentation data; exact bigint sums preserve every day, including the last partial week.
  const size = trend.length > 31 ? 7 : 1;
  return Array.from({ length: Math.ceil(trend.length / size) }, (_, index) => {
    const points = trend.slice(index * size, (index + 1) * size);
    return {
      day: points[0]!.day,
      endDay: points.at(-1)!.day,
      amountVnd: points
        .reduce((sum, point) => sum + BigInt(point.amountVnd), BigInt(0))
        .toString(),
    };
  });
}
