"use client";

import Link from "next/link";
import type { MessageKey } from "@lcsp/i18n";
import type { AdminOperationalPriorities } from "@lcsp/contracts/auth";
import { AlertCircle } from "lucide-react";
import { NextMetricCard } from "@/components/molecules/next-metric-card";
import { NEXT_METRIC_VARIANTS } from "@/components/types/dashboard-primitives.types";
import { Skeleton } from "@/components/ui/skeleton";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AdminSectionCardHeader } from "./admin-overview-primitives";

export type AdminPriorityQueueItem = {
  id: string;
  title: string;
  category: string;
  count: number;
  href: string;
  tone: "warning" | "danger" | "info";
};

export function AdminOperationalPrioritiesCard({
  priorities,
  items,
  isLoading = false,
  className,
}: {
  priorities?: AdminOperationalPriorities;
  items?: AdminPriorityQueueItem[];
  isLoading?: boolean;
  className?: string;
}) {
  const awaitingInputCount = priorities?.awaitingInputCount ?? 0;
  const failedAssessmentsCount = priorities?.failedAssessmentsCount ?? 0;
  const pendingLegalReviewsCount = priorities?.pendingLegalReviewsCount ?? 0;
  const totalExceptionsCount = priorities?.totalExceptionsCount ?? 0;
  const totalOutstandingCount = priorities?.totalOutstandingCount ?? 0;
  const totalLegalSourcesCount = priorities?.totalLegalSourcesCount ?? 0;

  // Why: All queue counts and labels must come from real backend metrics and @lcsp/i18n.
  // How: Build the priority list from AdminOperationalPriorities without hardcoded fallback numbers.
  // Invariant: Zero counts render as 0 instead of synthetic placeholder figures.
  const queueItems: AdminPriorityQueueItem[] = items ?? [
    {
      id: "awaiting-input",
      title: formatAppMessage(
        "pages.admin.overview.operationalPriorities.awaitingInputTitle" as MessageKey,
        { count: awaitingInputCount },
      ),
      category: resolveAppMessage(
        "pages.admin.overview.operationalPriorities.awaitingInputCategory" as MessageKey,
      ),
      count: awaitingInputCount,
      href: "/admin/overview",
      tone: "warning",
    },
    {
      id: "failed-assessments",
      title: formatAppMessage(
        "pages.admin.overview.operationalPriorities.failedAssessmentsTitle" as MessageKey,
        { count: failedAssessmentsCount },
      ),
      category: resolveAppMessage(
        "pages.admin.overview.operationalPriorities.failedAssessmentsCategory" as MessageKey,
      ),
      count: failedAssessmentsCount,
      href: "/admin/overview",
      tone: "danger",
    },
    {
      id: "legal-reviews",
      title: formatAppMessage(
        "pages.admin.overview.operationalPriorities.pendingLegalReviewsTitle" as MessageKey,
        { count: pendingLegalReviewsCount },
      ),
      category: resolveAppMessage(
        "pages.admin.overview.operationalPriorities.pendingLegalReviewsCategory" as MessageKey,
      ),
      count: pendingLegalReviewsCount,
      href: "/admin/legal-source-versions",
      tone: "warning",
    },
  ];

  const viewLabel = resolveAppMessage(
    "pages.admin.overview.operationalPriorities.viewAction" as MessageKey,
  );

  if (isLoading) {
    return (
      <div
        className={cn(
          "flex flex-col justify-between rounded-2xl border border-[#DDE5EB] bg-white p-5 shadow-xs",
          className,
        )}
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-3.5 w-56" />
          </div>
          <div className="space-y-3 pt-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        </div>
        <div className="mt-4 space-y-2 border-t border-[#D6DFE7] pt-3">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      </div>
    );
  }

  return (
    <div
      data-figma-node="1682:1743"
      data-figma-name="Operational priorities"
      className={cn(
        "flex flex-col justify-between rounded-2xl border border-[#DDE5EB] bg-white p-5 shadow-xs",
        className,
      )}
    >
      <div>
        <div className="relative pl-3">
          <div className="absolute left-0 top-1 bottom-1 w-1 rounded-full bg-[#D97706]" />
          <AdminSectionCardHeader
            title={resolveAppMessage(
              "pages.admin.overview.operationalPriorities.title" as MessageKey,
            )}
            description={formatAppMessage(
              "pages.admin.overview.operationalPriorities.description" as MessageKey,
              { count: totalOutstandingCount },
            )}
            titleClassName="text-lg font-bold text-[#101C29]"
            descriptionClassName="text-xs text-[#48586A]"
          />
        </div>

        {/* Priority items list */}
        <div className="mt-4 divide-y divide-[#D6DFE7]">
          {queueItems.map((item) => (
            <div key={item.id} className="flex items-center justify-between py-3">
              <div className="flex items-center gap-3">
                <div
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-lg",
                    item.tone === "danger"
                      ? "bg-red-50 text-red-600"
                      : "bg-amber-50 text-amber-600",
                  )}
                >
                  <AlertCircle className="size-4" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-[#101C29]">{item.title}</p>
                  <p className="text-xs text-[#48586A]">{item.category}</p>
                </div>
              </div>
              <Link
                href={item.href}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#11545B] hover:text-[#0b383d] transition-colors"
              >
                <span>{viewLabel}</span>
                <span aria-hidden="true">›</span>
              </Link>
            </div>
          ))}
        </div>
      </div>

      {/* KPI Cards at bottom */}
      <div className="mt-4 space-y-2 pt-2 border-t border-[#D6DFE7]">
        <NextMetricCard
          label={resolveAppMessage(
            "pages.admin.overview.operationalPriorities.assessmentExceptionsLabel" as MessageKey,
          )}
          value={totalExceptionsCount}
          context={formatAppMessage(
            "pages.admin.overview.operationalPriorities.assessmentExceptionsContext" as MessageKey,
            {
              awaiting: awaitingInputCount,
              failed: failedAssessmentsCount,
            },
          )}
          variant={NEXT_METRIC_VARIANTS.attention}
          href="/admin/overview"
        />
        <NextMetricCard
          label={resolveAppMessage(
            "pages.admin.overview.operationalPriorities.legalSourcesLabel" as MessageKey,
          )}
          value={totalLegalSourcesCount}
          context={resolveAppMessage(
            "pages.admin.overview.operationalPriorities.legalSourcesContext" as MessageKey,
          )}
          variant={NEXT_METRIC_VARIANTS.ready}
          href="/admin/legal-source-versions"
        />
      </div>
    </div>
  );
}
