"use client";

import { resolveMessage } from "@lcsp/i18n";
import { useState } from "react";
import { RefreshCwIcon, WalletIcon } from "lucide-react";

import { LoadingText } from "@/components/atoms/loading-text";
import { useHydrated } from "@/components/hooks/use-hydrated";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { isCustomerUsageForbidden } from "@/lib/api/customer-usage-client";
import { useCustomerUsageQuery } from "@/lib/api/customer-usage-queries";

import type { CustomerUsagePanelProps } from "../../types/customer-usage.types";
import {
  customerUsagePeriod,
  formatUsageDateTime,
} from "../../utils/customer-usage";
import { CustomerUsageBreakdown } from "../molecules/customer-usage-breakdown";
import { CustomerUsageSummary } from "../molecules/customer-usage-summary";
import { CustomerUsageFiltersForm } from "./customer-usage-filters";
import { CustomerUsageHistory } from "./customer-usage-history";

export function CustomerUsageSettingsPanel({
  locale,
  onOpenBilling,
}: CustomerUsagePanelProps) {
  const hydrated = useHydrated();
  const [query, setQuery] = useState(() => customerUsagePeriod());
  const result = useCustomerUsageQuery(query);
  const forbidden = isCustomerUsageForbidden(result.error);
  const report = hydrated && !result.isError ? result.data : undefined;
  const refreshLabel = resolveMessage(
    locale,
    "pages.workspace.settingsHub.usage.refresh",
  );
  return (
    <section
      className="h-full min-h-0 min-w-0 overflow-y-auto"
      data-component="CustomerUsageSettingsPanel"
      aria-labelledby="customer-usage-heading"
      aria-busy={result.isFetching}
    >
      {/* Match the other settings panes and size the data surfaces to the modal's content width. */}
      <div className="@container mx-auto max-w-4xl space-y-5 p-4 sm:p-8">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
          <div className="min-w-0 flex-1 basis-72 space-y-1.5">
            <h2
              id="customer-usage-heading"
              className="text-2xl font-semibold tracking-tight"
            >
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.usage.title",
              )}
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.usage.description",
              )}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="lg"
            onClick={onOpenBilling}
          >
            <WalletIcon aria-hidden="true" className="size-4" />
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.usage.billingLink",
            )}
          </Button>
        </header>
        <div className="space-y-3">
          <CustomerUsageFiltersForm
            locale={locale}
            query={query}
            onApply={setQuery}
          />
          {/* Refresh operates on the applied report, even when the advanced controls contain a draft. */}
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
              {report ? (
                <p>
                  {resolveMessage(
                    locale,
                    "pages.workspace.settingsHub.usage.reportedAt",
                  ).replace(
                    "{time}",
                    formatUsageDateTime(result.dataUpdatedAt, locale),
                  )}
                </p>
              ) : null}
            </div>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="@md:w-auto @md:px-2.5"
              aria-label={refreshLabel}
              disabled={!hydrated || result.isFetching || forbidden}
              onClick={() => void result.refetch()}
            >
              <RefreshCwIcon aria-hidden="true" className="size-4" />
              <span className="hidden @md:inline">{refreshLabel}</span>
            </Button>
          </div>
        </div>
        {!hydrated || result.isPending ? (
          <p role="status">
            <LoadingText
              text={resolveMessage(
                locale,
                "pages.workspace.settingsHub.usage.loading",
              )}
            />
          </p>
        ) : result.isError ? (
          <Alert variant="destructive">
            <AlertDescription className="space-y-2">
              <p>
                {resolveMessage(
                  locale,
                  forbidden
                    ? "pages.workspace.settingsHub.usage.forbidden"
                    : "pages.workspace.settingsHub.usage.loadFailed",
                )}
              </p>
              {!forbidden ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={result.isFetching}
                  onClick={() => void result.refetch()}
                >
                  {resolveMessage(
                    locale,
                    "pages.workspace.settingsHub.usage.retry",
                  )}
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {hydrated && result.isFetching && !result.isPending ? (
          <p role="status">
            <LoadingText
              text={resolveMessage(
                locale,
                "pages.workspace.settingsHub.usage.refreshing",
              )}
            />
          </p>
        ) : null}
        {report ? (
          <>
            {report.totalCount === 0 ? (
              <Empty role="status" className="border">
                <EmptyHeader>
                  <EmptyTitle>
                    {resolveMessage(
                      locale,
                      "pages.workspace.settingsHub.usage.empty",
                    )}
                  </EmptyTitle>
                </EmptyHeader>
              </Empty>
            ) : (
              <>
                <CustomerUsageSummary
                  locale={locale}
                  summary={report.summary}
                />
                {/* Present the aggregated breakdown after the totals so readers can review patterns before individual calls. */}
                <details className="group rounded-xl border p-4">
                  <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
                    {resolveMessage(
                      locale,
                      "pages.workspace.settingsHub.usage.breakdown",
                    )}
                  </summary>
                  <div className="pt-4">
                    <CustomerUsageBreakdown
                      locale={locale}
                      rows={report.breakdowns}
                    />
                  </div>
                </details>
                <CustomerUsageHistory
                  locale={locale}
                  report={report}
                  disabled={result.isFetching}
                  onPageChange={(page) => setQuery({ ...query, page })}
                />
              </>
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}
