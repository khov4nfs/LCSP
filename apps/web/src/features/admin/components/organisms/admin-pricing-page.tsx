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
import {
  PRICING_ASSIGNMENT_STATUSES,
  type ModelPricingCoverageRow,
  type CreateModelTariffSnapshotResponse,
} from "@lcsp/contracts/billing";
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
  PRICING_TABLE_PAGE_SIZE,
  PRICING_SCOPE_LABEL_KEYS,
  PRICING_ASSIGNMENT_STATUS_LABEL_KEYS,
} from "../../config/admin-pricing.config";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminModelPricingOverviewQuery } from "@/lib/api/admin-pricing-queries";
import { formatLocaleDateTimeWithYear } from "@/lib/date-format";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot, subscribeToAppLocale } from "@/lib/locale";
import { AdminPricingOperationalSummary } from "../molecules/admin-pricing-operational-summary";
import { AdminPageHeader } from "../molecules/admin-page-header";
import { AdminPricingDetailDialog } from "../molecules/admin-pricing-detail-dialog";
import { AdminPricingFiltersForm } from "../molecules/admin-pricing-filters";
import { AdminPricingPostureBanner } from "../molecules/admin-pricing-posture-banner";
import { AdminPagination } from "../molecules/admin-pagination";
import { useAdminPricingNavigation } from "../../hooks/use-admin-pricing-navigation";
import { AdminPricingCoverageTable } from "./admin-pricing-coverage-table";
import { AdminCancelPriceDialog } from "./admin-cancel-price-dialog";
import type { PricingHistoryRow } from "../../types/admin-pricing.types";
import { AdminPricingHistoryTable } from "./admin-pricing-history-table";
import { buildPricingHistory } from "../../utils/admin-pricing-history";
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
  const [cancelTarget, setCancelTarget] = useState<PricingHistoryRow | null>(
    null,
  );
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [priceFormOpen, setPriceFormOpen] = useState(false);
  const [priceTarget, setPriceTarget] =
    useState<ModelPricingCoverageRow | null>(null);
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
  const { activeView, setActiveView } = useAdminPricingNavigation();
  const [page, setPage] = useState(1);
  // Keep an unfiltered inventory for choices so a scoped response cannot erase other providers/models.
  const inventory = useAdminModelPricingOverviewQuery();

  const apiQuery = useMemo(() => toAdminPricingQuery(filters), [filters]);
  const { data, isLoading, isFetching, isError, refetch } =
    useAdminModelPricingOverviewQuery(apiQuery);

  const filtered = useMemo(() => {
    if (!data || isError) return null;
    return filterAdminPricingOverview(data, filters);
  }, [data, filters, isError]);

  // Build joined history before pagination so every displayed period retains its pinned rates.
  const history = useMemo(
    () => (data && !isError ? buildPricingHistory(data, filters) : []),
    [data, filters, isError],
  );
  const activeCount =
    activeView === PRICING_VIEW_IDS.snapshots
      ? history.length
      : (filtered?.coverage.length ?? 0);
  const totalPages = Math.max(
    1,
    Math.ceil(activeCount / PRICING_TABLE_PAGE_SIZE),
  );
  const visiblePage = Math.min(page, totalPages);
  const offset = (visiblePage - 1) * PRICING_TABLE_PAGE_SIZE;
  const providerOptions = [
    ...new Set(
      [
        ...(inventory.data?.allowlistedModels.map((item) => item.provider) ??
          []),
        ...(inventory.data?.coverage.map((item) => item.provider) ?? []),
        ...(inventory.data?.snapshots.map((item) => item.provider) ?? []),
        filters.provider,
      ].filter((value): value is string => Boolean(value)),
    ),
  ].sort();
  const modelOptions = [
    ...new Set([
      ...(inventory.data?.allowlistedModels.map((item) => item.resolvedModel) ??
        []),
      ...(inventory.data?.coverage.map((item) => item.resolvedModel) ?? []),
    ]),
  ].sort();

  /**
   * Business purpose: Confirm an acknowledged price save and return Admin to refreshed pricing.
   * Business rules:
   * - Only the server assignment determines whether feedback says scheduled or applied; no optimistic success is shown.
   * Execution flow: 1. Read assignment status/time. 2. Set localized notice. 3. Close the completed draft.
   * Failure cases:
   * - Failed saves never invoke this callback; read reload failures remain visible in the overview query.
   * Side effects:
   * - Updates local dialog/notice state; the mutation hook refreshes the pricing cache.
   */
  function handlePriceSaved(result: CreateModelTariffSnapshotResponse) {
    setSaveNotice(
      result.assignment.status === PRICING_ASSIGNMENT_STATUSES.scheduled
        ? formatAppMessage("pages.admin.aiConfiguration.scheduledPrice", {
            time: formatLocaleDateTimeWithYear(
              result.assignment.effectiveFrom,
              locale,
            ),
          })
        : resolveAppMessage("pages.admin.aiConfiguration.appliedPrice"),
    );
    setPriceFormOpen(false);
  }

  /**
   * Business purpose: Apply validated pricing filters without shifting the workbench layout.
   * Business rules:
   * - A new filter starts at page one and preserves the selected pricing tab.
   * Execution flow: 1. Clear copy feedback. 2. Store validated filters. 3. Reset pagination and close the dialog.
   * Failure cases:
   * - Form validation failures never invoke this handler or replace the active filters.
   * Side effects:
   * - Updates local filters and triggers the existing read query; no pricing mutation.
   */
  function handleApplyFilters(nextFilters: AdminPricingFilters) {
    setCopiedNotice(null);
    setFilters(nextFilters);
    setPage(1);
    setFiltersOpen(false);
  }

  /**
   * Business purpose: Return to the complete pricing inventory after a filtered search.
   * Business rules:
   * - Reset uses canonical empty filters and page one without changing the selected tab.
   * Execution flow: 1. Clear copy feedback. 2. Restore filter defaults. 3. Reset pagination and close the filter dialog.
   * Failure cases:
   * - Read failures remain in the query error state and never fabricate rows.
   * Side effects:
   * - Updates local filters and refreshes read projections only.
   */
  function handleResetFilters() {
    setCopiedNotice(null);
    setFilters(DEFAULT_ADMIN_PRICING_FILTERS);
    setPage(1);
    setFiltersOpen(false);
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
            <Dialog
              open={priceFormOpen}
              onOpenChange={(open) => {
                setPriceFormOpen(open);
                if (open) setSaveNotice(null);
              }}
            >
              <DialogTrigger
                onClick={() => setPriceTarget(null)}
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
                  {priceFormOpen ? (
                    <AdminModelPriceForm
                      initialCoverage={priceTarget}
                      onSaved={handlePriceSaved}
                    />
                  ) : null}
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

      {saveNotice ? (
        <p
          role="status"
          data-testid="pricing-save-notice"
          className="rounded-md border border-border bg-card px-3 py-2 text-sm"
        >
          {saveNotice}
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
            onValueChange={(view) => {
              setActiveView(view);
              setPage(1);
            }}
          >
            <TabsList
              className="grid grid-cols-3 overflow-visible sm:flex sm:overflow-x-auto"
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
            <div className="flex flex-wrap items-center justify-between gap-3 py-2">
              <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}>
                <DialogTrigger
                  render={
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-h-11 sm:min-h-9"
                      data-testid="pricing-toggle-filters"
                    />
                  }
                >
                  <SlidersHorizontalIcon
                    className="size-4"
                    aria-hidden="true"
                  />
                  {resolveAppMessage("pages.admin.pricing.filters.title")}
                </DialogTrigger>
                <DialogContent
                  className="max-h-[min(90dvh,48rem)] sm:max-w-xl"
                  closeLabel={resolveAppMessage(
                    "pages.admin.pricing.dialog.close",
                  )}
                >
                  <DialogHeader>
                    <DialogTitle>
                      {resolveAppMessage("pages.admin.pricing.filters.title")}
                    </DialogTitle>
                  </DialogHeader>
                  <DialogBody className="min-h-0 overflow-y-auto">
                    {filtersOpen ? (
                      <AdminPricingFiltersForm
                        filters={filters}
                        onApply={handleApplyFilters}
                        onReset={handleResetFilters}
                        providers={providerOptions}
                        models={modelOptions}
                      />
                    ) : null}
                  </DialogBody>
                </DialogContent>
              </Dialog>
              {filtered.hasActiveFilters ? (
                <div
                  data-testid="pricing-active-filters"
                  className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground"
                >
                  <span className="break-words">
                    {[
                      filters.provider,
                      filters.resolvedModel,
                      filters.scope
                        ? resolveAppMessage(
                            PRICING_SCOPE_LABEL_KEYS[filters.scope],
                          )
                        : "",
                      filters.status
                        ? resolveAppMessage(
                            PRICING_ASSIGNMENT_STATUS_LABEL_KEYS[
                              filters.status
                            ],
                          )
                        : "",
                      filters.coverageGapOnly
                        ? resolveAppMessage(
                            "pages.admin.pricing.filters.coverageGapOnly",
                          )
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleResetFilters}
                  >
                    {resolveAppMessage("pages.admin.pricing.filters.reset")}
                  </Button>
                </div>
              ) : null}
            </div>
            <TabsContent value={PRICING_VIEW_IDS.coverage}>
              <AdminPricingCoverageTable
                rows={filtered.coverage.slice(
                  offset,
                  offset + PRICING_TABLE_PAGE_SIZE,
                )}
                onChangePrice={(row) => {
                  setPriceTarget(row);
                  setPriceFormOpen(true);
                }}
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
            <TabsContent value={PRICING_VIEW_IDS.snapshots}>
              <AdminPricingHistoryTable
                dbUtcNow={data.dbUtcNow}
                onCancel={setCancelTarget}
                rows={history.slice(offset, offset + PRICING_TABLE_PAGE_SIZE)}
                hasActiveFilters={filtered.hasActiveFilters}
                locale={locale}
                onResetFilters={handleResetFilters}
                onInspect={setInspectTarget}
              />
            </TabsContent>
            <AdminPagination
              page={visiblePage}
              totalPages={totalPages}
              onPageChange={setPage}
              disabled={isFetching}
            />
          </Tabs>
        </div>
      ) : null}

      {/* The confirmation owns its pending lifecycle; cancelled versions remain inspectable in history. */}
      {cancelTarget ? (
        <AdminCancelPriceDialog
          row={cancelTarget}
          locale={locale}
          onClose={() => setCancelTarget(null)}
          onCancelled={() => {
            setCancelTarget(null);
            setSaveNotice(
              resolveAppMessage("pages.admin.pricing.labels.cancelledNotice"),
            );
          }}
        />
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
