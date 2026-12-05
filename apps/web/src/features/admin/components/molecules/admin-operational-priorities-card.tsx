"use client";

import React from "react";
import Link from "next/link";
import type { MessageKey } from "@lcsp/i18n";
import { AlertCircle } from "lucide-react";
import { NextMetricCard } from "@/components/molecules/next-metric-card";
import { NEXT_METRIC_VARIANTS } from "@/components/types/dashboard-primitives.types";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { AdminSectionCardHeader } from "./admin-overview-primitives";
import { cn } from "@/lib/utils";

export type AdminPriorityQueueItem = {
  id: string;
  title: string;
  category: string;
  count: number;
  href: string;
  tone: "warning" | "danger" | "info";
};

export function AdminOperationalPrioritiesCard({
  items,
  totalExceptions,
  totalLegalSources,
  className,
}: {
  items?: AdminPriorityQueueItem[];
  totalExceptions?: number;
  totalLegalSources?: number;
  className?: string;
}) {
  const defaultItems: AdminPriorityQueueItem[] = items ?? [
    {
      id: "awaiting-input",
      title: formatAppMessage(
        "pages.admin.overview.operationalPriorities.awaitingInputTitle" as MessageKey,
        { count: 12 },
      ),
      category: resolveAppMessage(
        "pages.admin.overview.operationalPriorities.awaitingInputCategory" as MessageKey,
      ),
      count: 12,
      href: "/admin/overview",
      tone: "warning",
    },
    {
      id: "failed-assessments",
      title: formatAppMessage(
        "pages.admin.overview.operationalPriorities.failedAssessmentsTitle" as MessageKey,
        { count: 6 },
      ),
      category: resolveAppMessage(
        "pages.admin.overview.operationalPriorities.failedAssessmentsCategory" as MessageKey,
      ),
      count: 6,
      href: "/admin/overview",
      tone: "danger",
    },
    {
      id: "legal-reviews",
      title: formatAppMessage(
        "pages.admin.overview.operationalPriorities.legalReviewsTitle" as MessageKey,
        { count: 4 },
      ),
      category: resolveAppMessage(
        "pages.admin.overview.operationalPriorities.legalReviewsCategory" as MessageKey,
      ),
      count: 4,
      href: "/admin/legal-source-versions",
      tone: "warning",
    },
  ];
  const totalOutstanding = defaultItems.reduce((sum, item) => sum + item.count, 0);

  return (
    <div
      data-figma-node="1682:1743"
      data-figma-name="Operational priorities"
      className={cn(
        "flex flex-col justify-between rounded-2xl border border-[#DDE5EB] bg-white p-5 shadow-xs",
        className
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
              { count: totalOutstanding },
            )}
            titleClassName="text-lg font-bold text-[#101C29]"
            descriptionClassName="text-xs text-[#48586A]"
          />
        </div>

        {/* Priority items list */}
        <div className="mt-4 divide-y divide-[#D6DFE7]">
          {defaultItems.map((item) => (
            <div key={item.id} className="flex items-center justify-between py-3">
              <div className="flex items-center gap-3">
                <div
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-lg",
                    item.tone === "danger"
                      ? "bg-red-50 text-red-600"
                      : "bg-amber-50 text-amber-600"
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
                <span>
                  {resolveAppMessage(
                    "pages.admin.overview.operationalPriorities.viewAction" as MessageKey,
                  )}
                </span>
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
          value={totalExceptions ?? 18}
          context={formatAppMessage(
            "pages.admin.overview.operationalPriorities.assessmentExceptionsContext" as MessageKey,
            { awaiting: 12, failed: 6 },
          )}
          variant={NEXT_METRIC_VARIANTS.attention}
          href="/admin/overview"
        />
        <NextMetricCard
          label={resolveAppMessage(
            "pages.admin.overview.operationalPriorities.legalSourcesLabel" as MessageKey,
          )}
          value={totalLegalSources ?? 184}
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
