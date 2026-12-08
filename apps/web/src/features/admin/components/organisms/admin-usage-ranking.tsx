"use client";
import { usageGroupsWithInventory } from "../../utils/admin-usage-groups";
import { formatUsageErrorRate } from "../../utils/admin-usage-display";
import { USAGE_ANALYTICS_DIMENSIONS } from "@lcsp/contracts/billing";
import { usageGroupLabel } from "../../utils/admin-usage-labels";
import { useState } from "react";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatUsageCount } from "@/features/billing/utils/customer-usage";
import { formatAdminMoneyCredits } from "../../utils/admin-number-format";
import { Button } from "@/components/ui/button";
import { AdminUsageDonutChart } from "../molecules/admin-usage-donut-chart";
import { AdminUsageBarChart } from "../molecules/admin-usage-chart";
import { AdminPagination } from "../molecules/admin-pagination";
import { usageMessage } from "../molecules/admin-usage-chart";
import {
  rankUsage,
  type UsageChartMetric,
  type UsageChartRow,
} from "../../utils/admin-usage-charts";
/**
 * Business purpose: Expose ranked full-period user/model consumption without extending the overview with long tables.
 * Business rules:
 * - Rankings use all matching aggregates; user columns follow the table page, while other dimensions expose operational details directly in their full-scope donut legend.
 * Execution flow: 1. Rank exact aggregates. 2. Render user columns or category composition. 3. Paginate user details and enable group drilldown.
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
  const ranked = rankUsage(
    usageGroupsWithInventory(rows, dimension),
    dimension,
    metric,
    Number.MAX_SAFE_INTEGER,
  );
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
      {/* Give the chart and table the full content width; neither needs an internal scroll region. */}
      <div className="grid gap-4">
        <div className="min-w-0">
          {dimension === USAGE_ANALYTICS_DIMENSIONS.USER ? (
            <AdminUsageBarChart
              rows={ranked.slice((current - 1) * 20, (current - 1) * 20 + 10)}
              metric={metric}
              title={title}
              onSelect={onSelect}
            />
          ) : (
            <AdminUsageDonutChart
              rows={ranked}
              metric={metric}
              title={title}
              onSelect={onSelect}
            />
          )}
        </div>
        {/* Non-user legends now include call, debit and failure detail; retain the comparison table only for user rankings. */}
        {dimension === USAGE_ANALYTICS_DIMENSIONS.USER ? <div className="min-w-0 space-y-3">
          {/* Wrap table content and stack mobile records instead of forcing horizontal scrolling. */}
          <div
            role="region"
            aria-label={title}
            tabIndex={0}
            className="rounded-lg border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <table className="block w-full table-fixed text-left text-sm md:table">
              <caption className="sr-only">{title}</caption>
              <thead className="hidden bg-muted/30 md:table-header-group">
                <tr>
                  {[
                    "group",
                    "creditsUsed",
                    "calls",
                    "errorRate",
                    "totalTokens",
                  ].map((k) => (
                    <th className="break-words p-3 font-medium" key={k}>
                      {usageMessage(
                        k === "group" &&
                          dimension === USAGE_ANALYTICS_DIMENSIONS.USER
                          ? "USER"
                          : k,
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="block md:table-row-group">
                {ranked.slice((current - 1) * 20, current * 20).map((row) => (
                  <tr
                    key={row.key}
                    className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border p-3 md:table-row md:p-0"
                  >
                    <td className="col-span-2 block break-words pb-2 md:table-cell md:p-3">
                      <Button
                        variant="link"
                        className="h-auto max-w-full whitespace-normal p-0 text-left"
                        onClick={() => onSelect(row.key)}
                      >
                        {usageGroupLabel(row)}
                      </Button>
                    </td>
                    <td className="block font-semibold tabular-nums md:table-cell md:p-3">
                      <span className="block text-xs font-normal text-muted-foreground md:hidden">
                        {usageMessage("creditsUsed")}
                      </span>
                      {row.summary.debitedMicrocredits === undefined
                        ? "—"
                        : formatAdminMoneyCredits(
                            row.summary.debitedMicrocredits,
                            locale,
                          )}
                    </td>
                    <td className="block tabular-nums md:table-cell md:p-3">
                      <span className="block text-xs text-muted-foreground md:hidden">
                        {usageMessage("calls")}
                      </span>
                      {formatUsageCount(row.summary.calls, locale)}
                    </td>
                    <td className="block tabular-nums md:table-cell md:p-3">
                      <span className="block text-xs text-muted-foreground md:hidden">
                        {usageMessage("errorRate")}
                      </span>
                      {formatUsageErrorRate(
                        row.summary.calls,
                        row.summary.failedAttempts,
                        locale,
                      )}
                    </td>
                    <td className="block tabular-nums text-muted-foreground md:table-cell md:p-3">
                      <span className="block text-xs md:hidden">
                        {usageMessage("totalTokens")}
                      </span>
                      {formatUsageCount(
                        row.summary.tokens.totalTokens.known,
                        locale,
                      )}
                    </td>
                  </tr>
                ))}
                {!ranked.length ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-muted-foreground">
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
        </div> : null}
      </div>
    </div>
  );
}
