"use client";

import Link from "next/link";
import { AdminModelPriceForm } from "./admin-model-price-form";
import { useMemo, useState, useSyncExternalStore } from "react";
import {
  AlertCircleIcon,
  RefreshCwIcon,
  PlusIcon,
  Settings2Icon,
} from "lucide-react";
import { PRICING_ASSIGNMENT_STATUSES } from "@lcsp/contracts/billing";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
} from "@/components/ui/dialog";
import {
  PRICING_VIEW_IDS,
  PRICING_VIEW_OPTIONS,
} from "../../config/admin-pricing.config";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminModelPricingOverviewQuery } from "@/lib/api/admin-pricing-queries";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot, subscribeToAppLocale } from "@/lib/locale";
import { AdminOverviewMetricCard } from "../atoms/admin-overview-metric-card";
import { AdminPageHeader } from "../molecules/admin-page-header";
import { AdminPricingDetailDialog } from "../molecules/admin-pricing-detail-dialog";
import { AdminPricingFiltersForm } from "../molecules/admin-pricing-filters";
import { AdminPricingPostureBanner } from "../molecules/admin-pricing-posture-banner";
import { AdminPricingAllowlistTable } from "./admin-pricing-allowlist-table";
import { AdminPricingAssignmentsTable } from "./admin-pricing-assignments-table";
import { AdminPricingCoverageTable } from "./admin-pricing-coverage-table";
import { AdminPricingSnapshotsTable } from "./admin-pricing-snapshots-table";
import { DEFAULT_ADMIN_PRICING_FILTERS } from "../../config/admin-pricing.config";
import {
  toAdminPricingQuery,
  type AdminPricingFilters,
} from "../../schemas/admin-pricing.schema";
import {
  PRICING_DETAIL_KINDS,
  type PricingDetailTarget,
} from "../../types/admin-pricing.types";
import { filterAdminPricingOverview } from "../../utils/admin-pricing-format";

/**
 * Business purpose: Let Admin create effective model prices and inspect immutable history without a draft workflow.
 * Business rules:
 * - The creation form uses the existing snapshot API; historical tables stay read-only and legacy drafts remain hidden.
 * Execution flow: 1. Load overview and metrics. 2. Filter and switch the visible table. 3. Inspect history or explicitly open the price form.
 * Failure cases:
 * - Failed reads render an error instead of fabricated rates; empty filters can be reset.
 * Side effects:
 * - Reads through BFF/query cache and updates filters; the composed price form performs explicit Admin writes.
 */
export function AdminPricingPage() {
  const locale = useSyncExternalStore(
    subscribeToAppLocale,
    getAppLocaleSnapshot,
    getAppLocaleSnapshot,
  );

  const [filters, setFilters] = useState<AdminPricingFilters>(
    DEFAULT_ADMIN_PRICING_FILTERS,
  );
  const [inspectTarget, setInspectTarget] =
    useState<PricingDetailTarget | null>(null);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  const apiQuery = useMemo(() => toAdminPricingQuery(filters), [filters]);
  const { data, isLoading, isFetching, isError, refetch } =
    useAdminModelPricingOverviewQuery(apiQuery);

  const filtered = useMemo(() => {
    if (!data || isError) return null;
    return filterAdminPricingOverview(data, filters);
  }, [data, filters, isError]);

  const snapshotById = useMemo(() => {
    const map = new Map<
      string,
      NonNullable<typeof data>["snapshots"][number]
    >();
    if (!data) return map;
    for (const snapshot of data.snapshots) {
      map.set(snapshot.id, snapshot);
    }
    return map;
  }, [data]);

  function handleApplyFilters(nextFilters: AdminPricingFilters) {
    setCopiedNotice(null);
    setFilters(nextFilters);
  }

  function handleResetFilters() {
    setCopiedNotice(null);
    setFilters(DEFAULT_ADMIN_PRICING_FILTERS);
  }

  function handleCopyId(id: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(id).catch(() => undefined);
    }
    setCopiedNotice(
      formatAppMessage("pages.admin.pricing.statusAnnouncement.copiedId", {
        id,
      }),
    );
  }

  const coverageGapCount =
    data?.coverage.filter((row) => !row.hasCoverage).length ?? 0;
  const activeOrScheduledCount =
    data?.assignments.filter(
      (item) =>
        item.status === PRICING_ASSIGNMENT_STATUSES.active ||
        item.status === PRICING_ASSIGNMENT_STATUSES.scheduled,
    ).length ?? 0;

  const liveAnnouncement = copiedNotice
    ? copiedNotice
    : filtered
      ? filtered.hasActiveFilters
        ? formatAppMessage("pages.admin.pricing.statusAnnouncement.filtered", {
            coverageCount: filtered.coverage.length,
            assignmentCount: filtered.assignments.length,
          })
        : formatAppMessage("pages.admin.pricing.statusAnnouncement.loaded", {
            coverageCount: filtered.coverage.length,
            assignmentCount: filtered.assignments.length,
            draftCount: filtered.drafts.length,
            snapshotCount: filtered.snapshots.length,
          })
      : "";

  return (
    <div className="min-w-0 space-y-4" data-testid="admin-pricing-page">
      <AdminPageHeader
        title={resolveAppMessage("pages.admin.pricing.title")}
        description={resolveAppMessage("pages.admin.pricing.description")}
        actionSlot={
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href="/admin/ai-configuration" />}
            >
              <Settings2Icon aria-hidden="true" />
              {resolveAppMessage("pages.admin.aiConfiguration.settings")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              <RefreshCwIcon aria-hidden="true" />
              {resolveAppMessage("pages.admin.pricing.refresh")}
            </Button>
            {/* Creation is an explicit, focus-managed dialog so the overview stays visible on arrival. */}
            <Dialog>
              <DialogTrigger
                render={
                  <Button size="sm" data-testid="open-model-price-form" />
                }
              >
                <PlusIcon aria-hidden="true" />
                {resolveAppMessage(
                  "pages.admin.pricing.navigation.createPrice",
                )}
              </DialogTrigger>
              <DialogContent
                className="max-h-[min(90dvh,56rem)] sm:max-w-3xl"
                closeLabel={resolveAppMessage(
                  "pages.admin.pricing.dialog.close",
                )}
              >
                <DialogHeader className="shrink-0">
                  <div className="space-y-1">
                    <DialogTitle className="text-lg">
                      {resolveAppMessage(
                        "pages.admin.aiConfiguration.priceTitle",
                      )}
                    </DialogTitle>
                    <DialogDescription>
                      {resolveAppMessage(
                        "pages.admin.aiConfiguration.priceHint",
                      )}
                    </DialogDescription>
                  </div>
                </DialogHeader>
                <DialogBody className="min-h-0 overflow-y-auto">
                  <AdminModelPriceForm />
                </DialogBody>
              </DialogContent>
            </Dialog>
          </div>
        }
      />

      {/* Single atomic polite live region for filter counts, load confirmation, and copy feedback */}
      <div className="sr-only" aria-live="polite">
        {liveAnnouncement}
      </div>

      {isLoading ? (
        <div
          className="space-y-4"
          role="status"
          aria-label={resolveAppMessage("pages.admin.pricing.loading")}
          data-testid="admin-pricing-loading"
        >
          <Skeleton className="h-20 w-full rounded-md" />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
          </div>
          <Skeleton className="h-64 w-full rounded-lg" />
        </div>
      ) : null}

      {isError ? (
        <Alert variant="destructive" data-testid="admin-pricing-error">
          <AlertCircleIcon aria-hidden="true" />
          <AlertTitle>
            {resolveAppMessage("pages.admin.pricing.errorTitle")}
          </AlertTitle>
          <AlertDescription>
            {resolveAppMessage("pages.admin.pricing.errorDescription")}
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refetch()}
            >
              {resolveAppMessage("pages.admin.pricing.retry")}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {data && filtered && !isError ? (
        <div className="space-y-4">
          <AdminPricingPostureBanner
            debitMode={data.debitMode}
            dbUtcNow={data.dbUtcNow}
            locale={locale}
          />

          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <AdminOverviewMetricCard
              className="min-h-24 gap-1 p-3"
              label={resolveAppMessage(
                "pages.admin.pricing.metrics.allowlistedModels",
              )}
              value={data.allowlistedModels.length}
              subtitle={resolveAppMessage(
                "pages.admin.pricing.metrics.allowlistedSubtitle",
              )}
            />
            <AdminOverviewMetricCard
              className="min-h-24 gap-1 p-3"
              label={resolveAppMessage(
                "pages.admin.pricing.metrics.coverageGaps",
              )}
              value={coverageGapCount}
              subtitle={resolveAppMessage(
                "pages.admin.pricing.metrics.coverageGapsSubtitle",
              )}
            />
            <AdminOverviewMetricCard
              className="min-h-24 gap-1 p-3"
              label={resolveAppMessage(
                "pages.admin.pricing.metrics.activeAssignments",
              )}
              value={activeOrScheduledCount}
              subtitle={resolveAppMessage(
                "pages.admin.pricing.metrics.assignmentsSubtitle",
              )}
            />
            <AdminOverviewMetricCard
              className="min-h-24 gap-1 p-3"
              label={resolveAppMessage("pages.admin.pricing.metrics.snapshots")}
              value={String(data.snapshots.length)}
              subtitle={resolveAppMessage(
                "pages.admin.pricing.metrics.snapshotsSubtitle",
              )}
            />
          </section>

          <AdminPricingFiltersForm
            filters={filters}
            onApply={handleApplyFilters}
            onReset={handleResetFilters}
          />
          {/* One visible table at a time reduces scrolling; mounted panels preserve inspection/filter state. */}
          <Tabs defaultValue={PRICING_VIEW_IDS.coverage}>
            <TabsList
              aria-label={resolveAppMessage("pages.admin.pricing.title")}
            >
              {PRICING_VIEW_OPTIONS.map((view) => (
                <TabsTrigger key={view.value} value={view.value}>
                  {resolveAppMessage(view.label)}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value={PRICING_VIEW_IDS.coverage}>
              <AdminPricingCoverageTable
                rows={filtered.coverage}
                hasActiveFilters={filtered.hasActiveFilters}
                locale={locale}
                onResetFilters={handleResetFilters}
                onInspect={(item) =>
                  setInspectTarget({
                    kind: PRICING_DETAIL_KINDS.coverage,
                    item,
                  })
                }
                onCopyId={handleCopyId}
              />
            </TabsContent>
            <TabsContent value={PRICING_VIEW_IDS.assignments}>
              <AdminPricingAssignmentsTable
                assignments={filtered.assignments}
                hasActiveFilters={filtered.hasActiveFilters}
                locale={locale}
                onResetFilters={handleResetFilters}
                onInspect={(item) =>
                  setInspectTarget({
                    kind: PRICING_DETAIL_KINDS.assignment,
                    item,
                    snapshot: snapshotById.get(item.tariffSnapshotId) ?? null,
                  })
                }
                onCopyId={handleCopyId}
              />
            </TabsContent>
            <TabsContent value={PRICING_VIEW_IDS.snapshots}>
              {/* Pricing now uses immutable snapshots; retired drafts are not an actionable surface. */}
              <AdminPricingSnapshotsTable
                snapshots={filtered.snapshots}
                hasActiveFilters={filtered.hasActiveFilters}
                locale={locale}
                onResetFilters={handleResetFilters}
                onInspect={(item) =>
                  setInspectTarget({
                    kind: PRICING_DETAIL_KINDS.snapshot,
                    item,
                  })
                }
                onCopyId={handleCopyId}
              />
            </TabsContent>
            <TabsContent value={PRICING_VIEW_IDS.models}>
              <AdminPricingAllowlistTable models={data.allowlistedModels} />
            </TabsContent>
          </Tabs>
        </div>
      ) : null}

      <AdminPricingDetailDialog
        target={inspectTarget}
        locale={locale}
        onClose={() => setInspectTarget(null)}
        onCopyId={handleCopyId}
      />
    </div>
  );
}
