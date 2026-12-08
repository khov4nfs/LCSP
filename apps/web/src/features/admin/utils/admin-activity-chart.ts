import type { AdminOverviewActivityPoint } from "@lcsp/contracts/auth";

/**
 * Business purpose: Project every selected activity bucket with truthful bar proportions and time coverage.
 * Business rules:
 * - Zero activity has zero height; the largest observed count sets the scale without a fabricated minimum.
 * - Each tooltip covers its half-open bucket, including the final bucket's supplied end time.
 * Execution flow:
 * 1. Find the observed peak. 2. Project all buckets without slicing. 3. Derive inclusive display dates and sparse axis labels.
 * Failure cases:
 * - An empty series remains empty; missing or invalid interval metadata falls back to the bucket's recorded date.
 * Side effects:
 * - Pure chart projection; no counts, dates or stored activity are mutated.
 */
export function projectAdminActivityChart(points: AdminOverviewActivityPoint[], endDate?: string) {
  const peak = Math.max(1, ...points.flatMap(point => [point.startedCount, point.completedCount]));
  const labelEvery = Math.max(1, Math.ceil((points.length - 1) / 3));
  return points.map((point, index) => {
    const end = points[index + 1]?.timestamp ?? endDate;
    const endTime = end ? Date.parse(end) - 1 : NaN;
    const lastDate = Number.isFinite(endTime) ? new Date(endTime).toISOString().slice(0, 10) : point.date;
    return {
      ...point,
      startedHeight: point.startedCount / peak * 100,
      completedHeight: point.completedCount / peak * 100,
      dateRange: lastDate > point.date ? `${point.date} – ${lastDate}` : point.date,
      showLabel: index === 0 || index === points.length - 1 || index % labelEvery === 0,
    };
  });
}
