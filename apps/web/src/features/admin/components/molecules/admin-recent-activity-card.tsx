"use client";

import * as React from "react";
import type { MessageKey } from "@lcsp/i18n";
import {
  ADMIN_OVERVIEW_ACTION_KEYS,
  type AdminRecentActivityItem,
} from "@lcsp/contracts/auth";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatLocaleActivityTime } from "@/lib/date-format";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import Link from "next/link";
import {
  AdminEventsTableRow,
  AdminSectionCardHeader,
  AdminStatusBadge,
} from "./admin-overview-primitives";

type AdminRecentActivityCardProps = {
  items?: AdminRecentActivityItem[];
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
  className?: string;
};

export function AdminRecentActivityCard({
  items = [],
  isLoading = false,
  isError = false,
  onRetry,
  className,
}: AdminRecentActivityCardProps) {
  const title = resolveAppMessage(
    "pages.admin.overview.recentActivity.title" as MessageKey,
  );
  const subtitle = resolveAppMessage(
    "pages.admin.overview.recentActivity.subtitle" as MessageKey,
  );

  const resolveActionLabel = (item: AdminRecentActivityItem): string => {
    switch (item.actionKey) {
      case ADMIN_OVERVIEW_ACTION_KEYS.suspendedAccount:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.actions.suspendedAccount" as MessageKey,
        );
      case ADMIN_OVERVIEW_ACTION_KEYS.restoredAccount:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.actions.restoredAccount" as MessageKey,
        );
      case ADMIN_OVERVIEW_ACTION_KEYS.invitedUser:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.actions.invitedUser" as MessageKey,
        );
      case ADMIN_OVERVIEW_ACTION_KEYS.activatedLegalSource:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.actions.activatedLegalSource" as MessageKey,
        );
      default:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.targets.system" as MessageKey,
        );
    }
  };

  // Why: Raw eventType strings ("event.legal-source.activated.v1") and prefixed UUIDs ("legal-source-version:<uuid>")
  // are internal audit identifiers that end users cannot understand.
  // How: Combine the localized action label with the human-readable target when available, stripping opaque prefixes.
  // Invariant: Never expose raw "event.*" or "legal-source-version:<uuid>" strings in the Event column.
  const formatEventTitle = (item: AdminRecentActivityItem): string => {
    const actionLabel = resolveActionLabel(item);
    const rawTarget = item.target?.trim();
    const isOpaqueTarget =
      !rawTarget ||
      /^legal-source-version:[0-9a-f-]+$/i.test(rawTarget) ||
      /^event\.[a-z0-9.-]+$/i.test(rawTarget);

    return isOpaqueTarget ? actionLabel : `${actionLabel} · ${rawTarget}`;
  };

  const resolveAreaLabel = (item: AdminRecentActivityItem): string => {
    switch (item.actionKey) {
      case ADMIN_OVERVIEW_ACTION_KEYS.suspendedAccount:
      case ADMIN_OVERVIEW_ACTION_KEYS.restoredAccount:
      case ADMIN_OVERVIEW_ACTION_KEYS.invitedUser:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.areas.users" as MessageKey,
        );
      case ADMIN_OVERVIEW_ACTION_KEYS.activatedLegalSource:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.areas.legalSources" as MessageKey,
        );
      default:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.areas.operations" as MessageKey,
        );
    }
  };

  const resolveStatusVariant = (
    item: AdminRecentActivityItem,
  ): "success" | "warning" | "danger" | "info" => {
    switch (item.actionKey) {
      case ADMIN_OVERVIEW_ACTION_KEYS.suspendedAccount:
        return "danger";
      case ADMIN_OVERVIEW_ACTION_KEYS.restoredAccount:
      case ADMIN_OVERVIEW_ACTION_KEYS.activatedLegalSource:
        return "success";
      case ADMIN_OVERVIEW_ACTION_KEYS.invitedUser:
        return "info";
      default:
        return "info";
    }
  };

  const resolveStatusLabel = (item: AdminRecentActivityItem): string => {
    switch (item.actionKey) {
      case ADMIN_OVERVIEW_ACTION_KEYS.suspendedAccount:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.statuses.suspended" as MessageKey,
        );
      case ADMIN_OVERVIEW_ACTION_KEYS.restoredAccount:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.statuses.restored" as MessageKey,
        );
      case ADMIN_OVERVIEW_ACTION_KEYS.invitedUser:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.statuses.invited" as MessageKey,
        );
      case ADMIN_OVERVIEW_ACTION_KEYS.activatedLegalSource:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.statuses.published" as MessageKey,
        );
      default:
        return resolveAppMessage(
          "pages.admin.overview.recentActivity.statuses.completed" as MessageKey,
        );
    }
  };

  const resolveNextAction = (
    item: AdminRecentActivityItem,
  ): { label: string; href: string } => {
    switch (item.actionKey) {
      case ADMIN_OVERVIEW_ACTION_KEYS.suspendedAccount:
      case ADMIN_OVERVIEW_ACTION_KEYS.restoredAccount:
      case ADMIN_OVERVIEW_ACTION_KEYS.invitedUser:
        return {
          label: resolveAppMessage(
            "pages.admin.overview.recentActivity.nextActions.viewUser" as MessageKey,
          ),
          href: "/admin/users",
        };
      case ADMIN_OVERVIEW_ACTION_KEYS.activatedLegalSource:
        return {
          label: resolveAppMessage(
            "pages.admin.overview.recentActivity.nextActions.viewSource" as MessageKey,
          ),
          href: "/admin/legal-source-versions",
        };
      default:
        return {
          label: resolveAppMessage(
            "pages.admin.overview.recentActivity.nextActions.viewEvent" as MessageKey,
          ),
          href: "/admin/overview",
        };
    }
  };

  if (isLoading) {
    return (
      <div
        className={cn(
          "flex min-h-72 w-full flex-col justify-between rounded-xl border border-border bg-card p-5 shadow-xs",
          className,
        )}
      >
        <div className="space-y-1">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-3.5 w-60" />
        </div>
        <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div
        className={cn(
          "flex min-h-72 w-full flex-col items-center justify-center rounded-xl border border-border bg-card p-5 text-center shadow-xs",
          className,
        )}
      >
        <p className="text-sm font-semibold text-foreground">
          {resolveAppMessage(
            "pages.admin.overview.recentActivity.errorTitle" as MessageKey,
          )}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {resolveAppMessage(
            "pages.admin.overview.recentActivity.errorDescription" as MessageKey,
          )}
        </p>
        {onRetry ? (
          <Button
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="mt-4"
          >
            {resolveAppMessage("pages.admin.overview.retry" as MessageKey)}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-figma-node="1682:1761"
      data-figma-name="Data table / events"
      className={cn(
        "flex min-h-72 w-full flex-col justify-between rounded-xl border border-[#D6DFE7] bg-white p-5 shadow-xs",
        className,
      )}
    >
      {/* Section CardHeader */}
      <AdminSectionCardHeader
        title={title}
        description={subtitle}
        className="mb-3"
      />

      {/* Table Container */}
      <div className="mt-2 flex-1 overflow-x-auto rounded-lg border border-[#D6DFE7] bg-white">
        {items.length === 0 ? (
          <div className="flex h-40 flex-col items-center justify-center p-6 text-center">
            <p className="text-xs font-medium text-[#101C29]">
              {resolveAppMessage(
                "pages.admin.overview.recentActivity.emptyTitle" as MessageKey,
              )}
            </p>
            <p className="text-xs text-[#48586A] mt-0.5">
              {resolveAppMessage(
                "pages.admin.overview.recentActivity.emptyDescription" as MessageKey,
              )}
            </p>
          </div>
        ) : (
          <div>
            {/* Table Header (#1711:9049) */}
            <div className="flex min-h-9.5 items-center bg-[#E8EEF3] px-4 text-xs font-semibold text-[#435367]">
              {/* Resolve column headers from @lcsp/i18n while keeping the LCSP-436 humanized event titles below. */}
              <div className="w-70 shrink-0">
                {resolveAppMessage(
                  "pages.admin.overview.recentActivity.tableColumns.event" as MessageKey,
                )}
              </div>
              <div className="w-45 shrink-0">
                {resolveAppMessage(
                  "pages.admin.overview.recentActivity.tableColumns.area" as MessageKey,
                )}
              </div>
              <div className="w-40 shrink-0">
                {resolveAppMessage(
                  "pages.admin.overview.recentActivity.tableColumns.status" as MessageKey,
                )}
              </div>
              <div className="w-42.5 shrink-0">
                {resolveAppMessage(
                  "pages.admin.overview.recentActivity.tableColumns.updated" as MessageKey,
                )}
              </div>
              <div className="flex-1 text-right">
                {resolveAppMessage(
                  "pages.admin.overview.recentActivity.tableColumns.nextAction" as MessageKey,
                )}
              </div>
            </div>

            {/* Table Rows (#1682:1255) */}
            <div className="divide-y divide-[#D6DFE7]">
              {items.slice(0, 6).map((item) => {
                const action = resolveNextAction(item);
                return (
                  <AdminEventsTableRow
                    key={item.id}
                    event={formatEventTitle(item)}
                    area={resolveAreaLabel(item)}
                    statusBadge={
                      <AdminStatusBadge
                        label={resolveStatusLabel(item)}
                        variant={resolveStatusVariant(item)}
                      />
                    }
                    updated={formatLocaleActivityTime(item.occurredAt)}
                    nextActionLabel={action.label}
                    nextActionHref={action.href}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Table Footer / Pagination summary (#1711:9050) */}
      <div className="mt-3 flex items-center justify-between text-xs text-[#48586A]">
        <span>
          {formatAppMessage(
            "pages.admin.overview.recentActivity.showingCount" as MessageKey,
            { count: Math.min(items.length, 6) },
          )}
        </span>
        <Link
          href="/admin/overview"
          className="inline-flex items-center gap-1 text-xs font-semibold text-[#11545B] hover:text-[#0b383d] transition-colors"
        >
          <span>
            {resolveAppMessage(
              "pages.admin.overview.recentActivity.viewHistory" as MessageKey,
            )}
          </span>
          <span aria-hidden="true">›</span>
        </Link>
      </div>
    </div>
  );
}
