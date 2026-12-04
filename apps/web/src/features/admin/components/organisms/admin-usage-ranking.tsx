"use client";
import { USAGE_ANALYTICS_DIMENSIONS } from "@lcsp/contracts/billing";
import { USAGE_FEATURE_LABEL_KEYS } from "../../config/admin-usage.config";
import { useState } from "react";
import { getAppLocaleSnapshot } from "@/lib/locale";
import {
  formatUsageCount,
  formatUsageCredits,
} from "@/features/billing/utils/customer-usage";
import { Button } from "@/components/ui/button";
import { AdminPagination } from "../molecules/admin-pagination";
import {
  AdminUsageBarChart,
  usageMessage,
} from "../molecules/admin-usage-chart";
import {
  rankUsage,
  type UsageChartMetric,
  type UsageChartRow,
} from "../../utils/admin-usage-charts";
/**
 * Business purpose: Expose ranked full-period user/model consumption without extending the overview with long tables.
 * Business rules:
 * - Rankings use all matching aggregates; the table paginates twenty groups and chart shows the top ten.
 * Execution flow: 1. Rank exact aggregates. 2. Render top columns. 3. Paginate group details and enable drilldown.
 * Failure cases:
 * - Empty datasets show a localized empty state; missing settlements remain unknown rather than zero.
 * Side effects:
 * - Local pagination only; group selection delegates to the shared history filter.
 */
export function AdminUsageRanking({
  rows,
  dimension,
  metric,
  title,
  onSelect,
}: {
  rows: UsageChartRow[];
  dimension: string;
  metric: UsageChartMetric;
  title: string;
  onSelect: (key: string) => void;
}) {
  const [page, setPage] = useState(1);
  const locale = getAppLocaleSnapshot();
  const ranked = rankUsage(rows, dimension, metric, Number.MAX_SAFE_INTEGER);
  const current = Math.min(page, Math.max(1, Math.ceil(ranked.length / 20)));
  return (
    <div className="space-y-4">
      {dimension === USAGE_ANALYTICS_DIMENSIONS.FEATURE &&
      ranked.some(
        (row) => (row.summary.inferredFeatureInvocations ?? 0) > 0,
      ) ? (
        <p className="text-xs text-muted-foreground">
          {usageMessage("inferredFeatureInvocations")}:{" "}
          {formatUsageCount(
            ranked.reduce(
              (sum, row) => sum + (row.summary.inferredFeatureInvocations ?? 0),
              0,
            ),
            locale,
          )}
        </p>
      ) : null}
      <AdminUsageBarChart
        rows={ranked.slice(0, 10)}
        metric={metric}
        title={title}
        onSelect={onSelect}
      />
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{title}</caption>
          <thead className="bg-muted/30">
            <tr>
              {[
                "group",
                "calls",
                "totalTokens",
                "cachedInputTokens",
                "creditsUsed",
                "failedAttempts",
              ].map((k) => (
                <th className="whitespace-nowrap p-3 font-medium" key={k}>
                  {usageMessage(k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ranked.slice((current - 1) * 20, current * 20).map((row) => (
              <tr key={row.key} className="border-t border-border">
                <td className="max-w-64 break-words p-3">
                  <Button
                    variant="link"
                    className="h-auto max-w-full whitespace-normal p-0 text-left"
                    onClick={() => onSelect(row.key)}
                  >
                    {dimension === USAGE_ANALYTICS_DIMENSIONS.FEATURE &&
                    USAGE_FEATURE_LABEL_KEYS[row.key]
                      ? usageMessage(USAGE_FEATURE_LABEL_KEYS[row.key])
                      : (row.label ??
                        (row.key === "PLATFORM"
                          ? usageMessage("platform")
                          : dimension === USAGE_ANALYTICS_DIMENSIONS.USER
                            ? usageMessage("userUnavailable")
                            : row.key))}
                  </Button>
                </td>
                <td className="p-3 tabular-nums">
                  {formatUsageCount(row.summary.calls, locale)}
                </td>
                <td className="p-3 tabular-nums">
                  {formatUsageCount(
                    row.summary.tokens.totalTokens.known,
                    locale,
                  )}
                </td>
                <td className="p-3 tabular-nums">
                  {formatUsageCount(
                    row.summary.tokens.cachedInputTokens.known,
                    locale,
                  )}
                </td>
                <td className="p-3 tabular-nums">
                  {row.summary.debitedMicrocredits === undefined
                    ? "—"
                    : formatUsageCredits(
                        row.summary.debitedMicrocredits,
                        locale,
                      )}
                </td>
                <td className="p-3 tabular-nums">
                  {formatUsageCount(row.summary.failedAttempts, locale)}
                </td>
              </tr>
            ))}
            {!ranked.length ? (
              <tr>
                <td colSpan={6} className="p-6 text-muted-foreground">
                  {usageMessage("empty")}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <AdminPagination
        page={current}
        totalPages={Math.max(1, Math.ceil(ranked.length / 20))}
        onPageChange={setPage}
      />
    </div>
  );
}
