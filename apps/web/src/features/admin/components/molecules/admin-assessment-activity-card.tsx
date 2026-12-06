"use client";

import type { MessageKey } from "@lcsp/i18n";
import type { AdminOverviewActivityPoint } from "@lcsp/contracts/auth";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { NextMetricCard } from "@/components/molecules/next-metric-card";
import { NEXT_METRIC_VARIANTS } from "@/components/types/dashboard-primitives.types";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { appLocale } from "@/lib/locale";
import { projectAdminActivityChart } from "../../utils/admin-activity-chart";

type AdminAssessmentActivityCardProps = {
  points?: AdminOverviewActivityPoint[];
  totalCompleted?: number;
  totalStarted?: number;
  totalUsersCount?: number;
  periodDays?: number;
  startDate?: string;
  endDate?: string;
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
  className?: string;
};

/**
 * Business purpose: Show assessment starts and completions across the entire selected interval.
 * Business rules:
 * - Every server bucket stays visible; sparse labels never remove data or manufacture activity.
 * Execution flow:
 * 1. Resolve loading/error states. 2. Project truthful bucket heights. 3. Render focusable interval tooltips and cohort totals.
 * Failure cases:
 * - Empty data renders the existing empty state; query failures expose the retry action.
 * Side effects:
 * - Presentation only, except invoking the supplied retry callback on request.
 */
export function AdminAssessmentActivityCard({
  points = [],
  totalCompleted = 0,
  totalStarted = 0,
  totalUsersCount = 0,
  periodDays = 30,
  endDate,
  isLoading = false,
  isError = false,
  onRetry,
  className,
}: AdminAssessmentActivityCardProps) {
  const title = resolveAppMessage(
    "pages.admin.overview.assessmentActivity.title" as MessageKey,
  );
  const subtitle = formatAppMessage(
    "pages.admin.overview.assessmentActivity.subtitle" as MessageKey,
    { days: periodDays },
  );

  if (isLoading) {
    return (
      <div
        className={cn(
          "flex min-h-95 w-full flex-col justify-between rounded-2xl bg-[#0A2231] p-6 text-white shadow-md",
          className,
        )}
      >
        <div className="space-y-1">
          <Skeleton className="h-6 w-48 bg-white/20" />
          <Skeleton className="h-4 w-72 bg-white/10" />
        </div>
        <div className="flex h-40 items-end justify-between gap-3 px-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-8 rounded-xs bg-white/20" />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 pt-3 border-t border-white/10">
          <Skeleton className="h-16 w-full bg-white/10" />
          <Skeleton className="h-16 w-full bg-white/10" />
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div
        className={cn(
          "flex min-h-95 w-full flex-col items-center justify-center rounded-2xl bg-[#0A2231] p-6 text-center text-white shadow-md",
          className,
        )}
      >
        <p className="text-base font-semibold">
          {resolveAppMessage(
            "pages.admin.overview.assessmentActivity.errorTitle" as MessageKey,
          )}
        </p>
        <p className="mt-1 text-xs text-[#B7D6DA]">
          {resolveAppMessage(
            "pages.admin.overview.assessmentActivity.errorDescription" as MessageKey,
          )}
        </p>
        {onRetry ? (
          <Button
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="mt-4 border-white/20 bg-transparent text-white hover:bg-white/10"
          >
            {resolveAppMessage("pages.admin.overview.retry" as MessageKey)}
          </Button>
        ) : null}
      </div>
    );
  }

  // Keep full-range data; axis labels can be sparse without truncating the actual series.
  const chartPoints = projectAdminActivityChart(points, endDate);
  const dateFormat = new Intl.DateTimeFormat(appLocale, { month: "short", day: "numeric", timeZone: "UTC" });

  return (
    <div
      data-figma-node="1682:1714"
      data-figma-name="Assessment throughput"
      className={cn(
        "flex flex-col justify-between rounded-2xl p-6 text-white shadow-md",
        className,
      )}
      style={{
        background:
          "linear-gradient(90deg, rgba(10, 34, 49, 1) 0%, rgba(22, 76, 80, 1) 100%)",
      }}
    >
      <div>
        {/* Header (#1711:9362) */}
        <div>
          <h3 className="text-xl font-bold tracking-tight text-[#F7FBFC]">
            {title}
          </h3>
          <p className="text-xs text-[#B7D6DA] mt-0.5">{subtitle}</p>
        </div>

        {/* Legend */}
        <div className="mt-4 flex items-center gap-6 text-xs text-[#C6DFE1]">
          <div className="flex items-center gap-2">
            <span className="size-2.5 rounded-xs bg-[#46D5B5]" />
            <span>
              {resolveAppMessage(
                "pages.admin.overview.assessmentActivity.started" as MessageKey,
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="size-2.5 rounded-xs bg-[#A5B4FC]" />
            <span>
              {resolveAppMessage(
                "pages.admin.overview.assessmentActivity.completed" as MessageKey,
              )}
            </span>
          </div>
        </div>

        {/* Chart representation */}
        <div className="mt-6 flex h-40 items-end justify-between gap-1.5 px-2 pb-2 border-b sm:gap-3 border-[#365862]">
          {/* Why: An empty cohort is a real result; sample bars would misstate activity.
              How: Render only the bounded points returned by the Admin API.
              Invariant: Zero totals never create fictional chart data. */}
          {chartPoints.map((item, index) => {
            const barLabel = formatAppMessage(
              "pages.admin.overview.assessmentActivity.barTooltip" as MessageKey,
              { date: item.dateRange, started: item.startedCount, completed: item.completedCount },
            );
            return (
              <div key={item.timestamp ?? item.date} data-activity-bucket={item.date} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2">
                <Tooltip>
                  <TooltipTrigger render={
                    <div tabIndex={0} aria-label={barLabel} className="flex min-h-0 w-full flex-1 items-end justify-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-white/60">
                      <div style={{ height: `${item.startedHeight}%` }} className="w-full max-w-5 rounded-t-xs bg-[#46D5B5] transition-all motion-reduce:transition-none" />
                      <div style={{ height: `${item.completedHeight}%` }} className="w-full max-w-5 rounded-t-xs bg-[#A5B4FC] transition-all motion-reduce:transition-none" />
                    </div>
                  } />
                  <TooltipContent>{barLabel}</TooltipContent>
                </Tooltip>
                <span className={cn("h-4 w-full overflow-visible whitespace-nowrap text-center text-xs text-[#C6DFE1]", !item.showLabel && "invisible", index === 0 && "text-left", index === chartPoints.length - 1 && "text-right")}>
                  {dateFormat.format(new Date(`${item.date}T00:00:00Z`))}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Embedded Analytics KPIs (#1832:13715) */}
      <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[#40616A]">
        <NextMetricCard
          label={resolveAppMessage(
            "pages.admin.overview.assessmentActivity.userAccounts" as MessageKey,
          )}
          value={totalUsersCount}
          context={resolveAppMessage(
            "pages.admin.overview.assessmentActivity.userAccountsContext" as MessageKey,
          )}
          variant={NEXT_METRIC_VARIANTS.embedded}
          href="/admin/users"
        />
        <NextMetricCard
          label={resolveAppMessage(
            "pages.admin.overview.assessmentActivity.assessmentsStarted" as MessageKey,
          )}
          value={totalStarted}
          context={formatAppMessage(
            "pages.admin.overview.assessmentActivity.completedInCohort" as MessageKey,
            { count: totalCompleted },
          )}
          variant={NEXT_METRIC_VARIANTS.embedded}
          href="/admin/overview"
        />
      </div>
    </div>
  );
}
