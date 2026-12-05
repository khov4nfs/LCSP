"use client";

import Link from "next/link";
import { AdminModelPriceForm } from "./admin-model-price-form";
import { useMemo, useState, useSyncExternalStore } from "react";
import {
  AlertCircleIcon,
  RefreshCwIcon,
  PlusIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { PRICING_ASSIGNMENT_STATUSES } from "@lcsp/contracts/billing";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ActionButton } from "@/components/molecules/action-button";
import { LoadingText } from "@/components/atoms/loading-text";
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
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsiblePanel,
} from "@/components/ui/collapsible";
import { AdminPricingOperationalSummary } from "../molecules/admin-pricing-operational-summary";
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
import {
  filterAdminPricingOverview,
  findExpiringAssignmentsWithoutSuccessor,
} from "../../utils/admin-pricing-format";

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
  // Subscribe to locale changes so snapshot tables and detail dialogs re-render formatted timestamps.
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
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  // Filter requests briefly replace the data subtree; retain the user's workbench location across that reload.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [activeView, setActiveView] = useState<string>(
    PRICING_VIEW_IDS.coverage,
  );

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

  /**
   * Business purpose: Confirm that a pricing reference actually reached the clipboard.
   * Business rules: Success appears only after the browser resolves the write; unavailable/denied clipboard access is an explicit failure.
   * Execution flow: 1. Clear old feedback. 2. Await the clipboard write. 3. Announce completion or failure.
   * Failure cases: Denied/missing Clipboard API shows translated error without claiming a successful copy.
   * Side effects: Writes one public reference to the local clipboard; no network or pricing mutations.
   */
  async function handleCopyId(id: string) {
    setCopiedId(null);
    setCopiedNotice(null);
    setCopyFailed(false);
    try {
      if (!navigator.clipboard?.writeText)
        throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      setCopiedNotice(
        formatAppMessage("pages.admin.pricing.statusAnnouncement.copiedId", {
          id,
        }),
      );
    } catch {
      setCopyFailed(true);
    }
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
    <div className="min-w-0 space-y-6" data-testid="admin-pricing-page">
      <AdminPageHeader
        className="items-start gap-4 [&>div]:max-w-full [&_h1]:text-2xl [&_h1]:tracking-tight [&_p]:max-w-2xl"
        title={resolveAppMessage("pages.admin.pricing.title")}
        description={resolveAppMessage("pages.admin.pricing.description")}
        actionSlot={
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            <ActionButton
              icon={Settings2Icon}
              variant="outline"
              size="sm"
              className="min-h-11 max-w-full whitespace-normal rounded-md sm:min-h-9"
              nativeButton={false}
              render={<Link href="/admin/ai-configuration" />}
            >
              {resolveAppMessage("pages.admin.aiConfiguration.settings")}
            </ActionButton>
            <ActionButton
              icon={RefreshCwIcon}
              busy={isFetching}
              busyLabel={resolveAppMessage("pages.admin.actions.refreshing")}
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 max-w-full whitespace-normal rounded-md sm:min-h-9"
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              {resolveAppMessage("pages.admin.pricing.refresh")}
            </ActionButton>
            {/* Creation is an explicit, focus-managed dialog so the overview stays visible on arrival. */}
            <Dialog>
              <DialogTrigger
                render={
                  <Button
                    className="min-h-11 max-w-full whitespace-normal rounded-md sm:min-h-9"
                    size="sm"
                    data-testid="open-model-price-form"
                  />
                }
              >
                <PlusIcon aria-hidden="true" />
                {resolveAppMessage(
                  "pages.admin.pricing.navigation.createPrice",
                )}
              </DialogTrigger>
              <DialogContent
                className="max-h-[min(90dvh,56rem)] rounded-xl motion-reduce:transition-none sm:max-w-3xl"
                closeLabel={resolveAppMessage(
                  "pages.admin.pricing.dialog.close",
                )}
              >
                <DialogHeader className="shrink-0 bg-card">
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
      {!inspectTarget && copyFailed ? (
        <p role="alert" className="text-sm text-destructive">
          {resolveAppMessage("pages.admin.actions.copyFailed")}
        </p>
      ) : null}
      {!inspectTarget && copiedNotice ? (
        <p className="break-all rounded-md border border-border bg-card px-3 py-2 text-sm">
          {copiedNotice}
        </p>
      ) : null}

      {isLoading ? (
        <div
          className="space-y-4"
          role="status"
          aria-label={resolveAppMessage("pages.admin.pricing.loading")}
          data-testid="admin-pricing-loading"
        >
          <p className="text-sm text-muted-foreground">
            <LoadingText
              text={resolveAppMessage("pages.admin.pricing.loading")}
            />
          </p>
          <Skeleton className="h-20 w-full rounded-md" />
          <Skeleton className="h-12 w-full rounded-md" />
          <Skeleton className="h-80 w-full rounded-lg" />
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
        <div className="space-y-5">
          {/* Omit dbUtcNow from the posture banner per UI cleanup; server UTC remains in snapshot/assignment timestamps. */}
          <AdminPricingPostureBanner debitMode={data.debitMode} />

          {(() => {
            // Why: Warn admins early before an active tariff's effectiveTo lapses without a scheduled successor.
            const expiringAssignments = findExpiringAssignmentsWithoutSuccessor(
              data.assignments,
            );
            if (expiringAssignments.length === 0) {
              return null;
            }
            const scopes = expiringAssignments
              .map((item) => {
                // How: Show human-readable model name and expiration timestamp instead of raw scope key alone.
                const modelLabel = item.normalizedScopeKey.replace(
                  /^EXACT_MODEL:[^:]+:/,
                  "",
                );
                const expiryLabel = item.effectiveTo
                  ? new Date(item.effectiveTo).toLocaleString(
                      locale === "vi" ? "vi-VN" : "en-US",
                      { dateStyle: "short", timeStyle: "short" },
                    )
                  : "";
                return expiryLabel
                  ? `${modelLabel} (${expiryLabel})`
                  : modelLabel;
              })
              .join(", ");
            return (
              <Alert
                variant="destructive"
                data-testid="admin-pricing-expiring-alert"
              >
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>
                  {formatAppMessage("pages.admin.pricing.expiringAlertTitle", {
                    count: expiringAssignments.length,
                  })}
                </AlertTitle>
                <AlertDescription>
                  {formatAppMessage(
                    "pages.admin.pricing.expiringAlertDescription",
                    { scopes },
                  )}
                </AlertDescription>
              </Alert>
            );
          })()}

          <AdminPricingOperationalSummary
            models={data.allowlistedModels.length}
            gaps={coverageGapCount}
            assignments={activeOrScheduledCount}
            snapshots={data.snapshots.length}
          />
          {/* One visible table at a time reduces scrolling; mounted panels preserve inspection/filter state. */}
          <Tabs
            className="min-w-0"
            value={activeView}
            onValueChange={setActiveView}
          >
            <TabsList
              className="grid grid-cols-2 overflow-visible sm:flex sm:overflow-x-auto"
              aria-label={resolveAppMessage("pages.admin.pricing.title")}
            >
              {PRICING_VIEW_OPTIONS.map((view) => (
                <TabsTrigger
                  className="min-h-11 justify-center whitespace-normal sm:whitespace-nowrap"
                  key={view.value}
                  value={view.value}
                >
                  <view.icon
                    className="mr-2 size-4 shrink-0"
                    aria-hidden="true"
                  />
                  {resolveAppMessage(view.label)}
                </TabsTrigger>
              ))}
            </TabsList>
            {/* Filters are an optional task; opening them never clears applied filters or price inputs. */}
            <Collapsible
              open={filtersOpen}
              onOpenChange={setFiltersOpen}
              className="border-b border-border py-3"
            >
              <CollapsibleTrigger
                data-testid="pricing-toggle-filters"
                className="min-h-11 gap-2 rounded-md px-2 text-sm text-foreground hover:bg-muted sm:min-h-9"
              >
                <SlidersHorizontalIcon className="size-4" aria-hidden="true" />
                {resolveAppMessage("pages.admin.pricing.filters.title")}
                {filtered.hasActiveFilters ? (
                  <span className="text-primary">
                    {resolveAppMessage(
                      "pages.admin.pricing.workbench.filtersApplied",
                    )}
                  </span>
                ) : null}
              </CollapsibleTrigger>
              <CollapsiblePanel keepMounted>
                <div className="pt-3">
                  <AdminPricingFiltersForm
                    filters={filters}
                    onApply={handleApplyFilters}
                    onReset={handleResetFilters}
                  />
                </div>
              </CollapsiblePanel>
            </Collapsible>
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
                copiedId={copiedId}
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
                copiedId={copiedId}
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
                copiedId={copiedId}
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
        copiedId={copiedId}
        copyFailed={copyFailed}
        copyNotice={copiedNotice}
      />
    </div>
  );
}
