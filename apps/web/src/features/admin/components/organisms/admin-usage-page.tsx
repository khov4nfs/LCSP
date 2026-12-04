"use client";
import { useState } from "react";
import { RefreshCwIcon, SlidersHorizontalIcon } from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import {
  adminUsageQuerySchema,
  USAGE_ANALYTICS_DIMENSIONS,
  type AdminUsageQuery,
} from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { useAdminUsageQuery } from "@/lib/api/admin-usage-queries";
import { Button } from "@/components/ui/button";
import { AdminUsageFiltersForm } from "../molecules/admin-usage-filters";
import { AdminUsageMetrics } from "../molecules/admin-usage-metrics";
import { AdminUsageInvocations } from "./admin-usage-invocations";
import { AdminPagination } from "../molecules/admin-pagination";
import { USAGE_BREAKDOWN_COLUMNS } from "../../config/admin-usage.config";
import { toUsageQuery } from "../../schemas/admin-usage.schema";
export function AdminUsagePage() {
  const [query, setQuery] = useState<AdminUsageQuery>(() =>
    adminUsageQuerySchema.parse({}),
  );
  const [dimension, setDimension] = useState<string>(
    USAGE_ANALYTICS_DIMENSIONS.PROVIDER,
  );
  const { data, isLoading, isFetching, isError, refetch } =
    useAdminUsageQuery(query);
  const m = (key: string) =>
    resolveAppMessage(`pages.admin.usage.${key}` as MessageKey);
  return (
    <div className="space-y-6" data-testid="admin-usage-page">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="text-3xl font-semibold">{m("title")}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {m("description")}
          </p>
        </div>
        <ActionButton
          icon={RefreshCwIcon}
          variant="outline"
          busy={isFetching}
          busyLabel={resolveAppMessage("pages.admin.actions.refreshing")}
          onClick={() => void refetch()}
        >
          {resolveAppMessage("pages.admin.aiConfiguration.reload")}
        </ActionButton>
      </header>
      {/* Keep the filter form mounted so collapsing it never discards unsubmitted values. */}
      <details className="rounded-lg border border-border bg-card">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-4 py-3 text-sm font-medium hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring">
          <SlidersHorizontalIcon className="size-4" aria-hidden="true" />
          {resolveAppMessage("pages.admin.actions.usageFilters")}
        </summary>
        <div className="border-t border-border p-4">
          <AdminUsageFiltersForm
            onApply={(filters) =>
              setQuery(adminUsageQuerySchema.parse(toUsageQuery(filters)))
            }
          />
        </div>
      </details>
      {isLoading ? <p role="status">{m("loading")}</p> : null}
      {isError ? (
        <div role="alert">
          <p>{m("error")}</p>
          <Button onClick={() => void refetch()}>{m("retry")}</Button>
        </div>
      ) : null}
      {data && !isError ? (
        <>
          <AdminUsageMetrics summary={data.summary} />
          <section className="space-y-3">
            <label className="flex items-center gap-3">
              <span>{m("breakdown")}</span>
              <select
                aria-label={m("breakdown")}
                value={dimension}
                onChange={(e) => setDimension(e.target.value)}
                className="min-h-11 rounded-md border bg-background px-3 text-sm sm:min-h-10"
              >
                {Object.values(USAGE_ANALYTICS_DIMENSIONS).map((k) => (
                  <option key={k} value={k}>
                    {m(k)}
                  </option>
                ))}
              </select>
            </label>
            <div className="max-h-80 overflow-auto rounded-xl border">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">{m("breakdown")}</caption>
                <thead>
                  <tr>
                    {USAGE_BREAKDOWN_COLUMNS.map((k) => (
                      <th className="p-3" key={k}>
                        {m(k)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.breakdowns
                    .filter((x) => x.dimension === dimension)
                    .map((x) => (
                      <tr key={x.key} className="border-t">
                        <td className="break-all p-3">
                          {dimension === USAGE_ANALYTICS_DIMENSIONS.STATUS
                            ? m(x.key)
                            : x.key}
                        </td>
                        <td className="p-3">{x.summary.calls}</td>
                        <td className="p-3">
                          {x.summary.tokens.totalTokens.known} (
                          {m("unknownInvocations")}:{" "}
                          {x.summary.tokens.totalTokens.unknownInvocations})
                        </td>
                        <td className="p-3">
                          ${x.summary.knownEstimatedCostUsd}
                        </td>
                        <td className="p-3">
                          {x.summary.incompleteCostInvocations}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </section>
          <AdminUsageInvocations items={data.items} />
          <AdminPagination
            page={data.page}
            totalPages={Math.max(1, Math.ceil(data.totalCount / data.pageSize))}
            onPageChange={(page) => setQuery({ ...query, page })}
            disabled={isLoading}
          />
        </>
      ) : null}
    </div>
  );
}
