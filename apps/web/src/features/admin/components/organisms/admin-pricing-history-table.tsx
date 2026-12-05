"use client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { canCancelScheduledPrice } from "../../utils/admin-pricing-history";
import { resolveAppMessage } from "@/lib/i18n";
import { formatUsageCredits } from "@/features/billing/utils/customer-usage";
import { PRICING_SCOPE_LABEL_KEYS } from "../../config/admin-pricing.config";
import type { AdminPricingHistoryTableProps } from "../../types/admin-pricing.types";
import { PricingAssignmentStatusBadge } from "../atoms/pricing-status-badge";
import { AdminPricingRecordActions } from "../molecules/admin-pricing-record-actions";

/**
 * Business purpose: Show historical prices, status and real effective dates together so administrators need only one archive tab.
 * Business rules: Rates come only from each row's pinned price; absent periods/snapshots remain unavailable, dates are UTC and credits preserve integer precision.
 * Execution flow: 1. Show the appropriate empty state. 2. Render bounded desktop columns or mobile cards. 3. Delegate full inspection to the existing dialog.
 * Failure cases: Missing metadata renders translated unavailable values; the view never substitutes live rates or invents historical dates.
 * Side effects: Read-only rendering with delegated inspection and filter-reset callbacks.
 */
export function AdminPricingHistoryTable({
  rows,
  dbUtcNow,
  onCancel,
  hasActiveFilters,
  locale,
  onResetFilters,
  onInspect,
}: AdminPricingHistoryTableProps) {
  const none = resolveAppMessage("pages.admin.pricing.labels.none");
  const utc = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  return (
    <Card className="rounded-lg border border-border bg-card shadow-none">
      <CardHeader>
        <CardTitle className="text-base font-semibold">
          {resolveAppMessage("pages.admin.pricing.navigation.snapshots")}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          {resolveAppMessage("pages.admin.pricing.workbench.creditsPerMillion")}
        </p>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <Empty
            data-testid="admin-pricing-history-empty"
            className="border border-dashed border-border py-8"
          >
            <EmptyHeader>
              <EmptyTitle>
                {resolveAppMessage(
                  hasActiveFilters
                    ? "pages.admin.pricing.emptyStates.filterEmptyTitle"
                    : "pages.admin.pricing.emptyStates.noSnapshotsTitle",
                )}
              </EmptyTitle>
              <EmptyDescription>
                {resolveAppMessage(
                  hasActiveFilters
                    ? "pages.admin.pricing.emptyStates.filterEmptyDescription"
                    : "pages.admin.pricing.emptyStates.noSnapshotsDescription",
                )}
              </EmptyDescription>
            </EmptyHeader>
            {hasActiveFilters ? (
              <Button variant="outline" size="sm" onClick={onResetFilters}>
                {resolveAppMessage("pages.admin.pricing.filters.reset")}
              </Button>
            ) : null}
          </Empty>
        ) : (
          <>
            {/* Prices and periods share a bounded row; opaque IDs and publication metadata stay in Details. */}
            <div
              role="region"
              tabIndex={0}
              aria-label={resolveAppMessage(
                "pages.admin.pricing.sections.snapshotsTableRegionAria",
              )}
              className="hidden rounded-md border border-border focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none xl:block"
            >
              <Table
                className="table-fixed"
                data-testid="admin-pricing-history-table"
              >
                <TableCaption className="sr-only">
                  {resolveAppMessage(
                    "pages.admin.pricing.navigation.snapshots",
                  )}
                </TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" className="whitespace-normal">
                      {resolveAppMessage("pages.admin.pricing.columns.model")}
                    </TableHead>
                    <TableHead
                      scope="col"
                      className="w-28 whitespace-normal text-right"
                    >
                      {resolveAppMessage(
                        "pages.admin.pricing.columns.inputRate",
                      )}
                    </TableHead>
                    <TableHead
                      scope="col"
                      className="w-28 whitespace-normal text-right"
                    >
                      {resolveAppMessage(
                        "pages.admin.pricing.columns.outputRate",
                      )}
                    </TableHead>
                    <TableHead scope="col" className="w-36 whitespace-normal">
                      {resolveAppMessage("pages.admin.pricing.columns.status")}
                    </TableHead>
                    <TableHead scope="col" className="w-56 whitespace-normal">
                      {resolveAppMessage(
                        "pages.admin.pricing.columns.effectiveInterval",
                      )}
                    </TableHead>
                    <TableHead scope="col" className="w-28 whitespace-normal">
                      {resolveAppMessage("pages.admin.pricing.columns.actions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map(({ id, snapshot, assignment, target }) => (
                    <TableRow key={id}>
                      <TableCell className="overflow-hidden">
                        <div className="truncate font-medium">
                          {snapshot?.resolvedModel ??
                            (snapshot
                              ? resolveAppMessage(
                                  PRICING_SCOPE_LABEL_KEYS[snapshot.scope],
                                )
                              : none)}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {snapshot?.provider ?? none}
                          {snapshot ? ` · v${snapshot.version}` : ""}
                        </div>
                      </TableCell>
                      <TableCell className="truncate text-right tabular-nums">
                        {snapshot
                          ? formatUsageCredits(
                              snapshot.inputMicrocreditsPerMillion,
                              locale,
                            )
                          : none}
                      </TableCell>
                      <TableCell className="truncate text-right tabular-nums">
                        {snapshot
                          ? formatUsageCredits(
                              snapshot.outputMicrocreditsPerMillion,
                              locale,
                            )
                          : none}
                      </TableCell>
                      <TableCell>
                        {assignment ? (
                          <PricingAssignmentStatusBadge
                            status={assignment.status}
                          />
                        ) : (
                          <span className="text-xs whitespace-normal text-muted-foreground">
                            {resolveAppMessage(
                              "pages.admin.pricing.labels.notAssigned",
                            )}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {assignment ? (
                          <>
                            <div>
                              {utc.format(new Date(assignment.effectiveFrom))}
                            </div>
                            <div className="text-muted-foreground">
                              {assignment.effectiveTo
                                ? utc.format(new Date(assignment.effectiveTo))
                                : resolveAppMessage(
                                    "pages.admin.pricing.labels.openEnded",
                                  )}
                            </div>
                          </>
                        ) : (
                          none
                        )}
                      </TableCell>
                      <TableCell>
                        <AdminPricingRecordActions
                          kind={target.kind}
                          onInspect={() => onInspect(target)}
                          onCancel={
                            canCancelScheduledPrice(
                              { id, snapshot, assignment, target },
                              dbUtcNow,
                            )
                              ? () =>
                                  onCancel({ id, snapshot, assignment, target })
                              : undefined
                          }
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {/* A record layout preserves meaningful dates and rates when six desktop columns cannot fit. */}
            <div
              data-testid="pricing-mobile-history"
              className="divide-y rounded-md border border-border xl:hidden"
            >
              {rows.map(({ id, snapshot, assignment, target }) => (
                <article key={id} className="min-w-0 space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {snapshot?.resolvedModel ??
                          (snapshot
                            ? resolveAppMessage(
                                PRICING_SCOPE_LABEL_KEYS[snapshot.scope],
                              )
                            : none)}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {snapshot?.provider ?? none}
                        {snapshot ? ` · v${snapshot.version}` : ""}
                      </div>
                    </div>
                    <AdminPricingRecordActions
                      kind={target.kind}
                      onInspect={() => onInspect(target)}
                      onCancel={
                        canCancelScheduledPrice(
                          { id, snapshot, assignment, target },
                          dbUtcNow,
                        )
                          ? () => onCancel({ id, snapshot, assignment, target })
                          : undefined
                      }
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div>
                      {resolveAppMessage(
                        "pages.admin.pricing.columns.inputRate",
                      )}
                      <div className="break-all font-medium tabular-nums">
                        {snapshot
                          ? formatUsageCredits(
                              snapshot.inputMicrocreditsPerMillion,
                              locale,
                            )
                          : none}
                      </div>
                    </div>
                    <div>
                      {resolveAppMessage(
                        "pages.admin.pricing.columns.outputRate",
                      )}
                      <div className="break-all font-medium tabular-nums">
                        {snapshot
                          ? formatUsageCredits(
                              snapshot.outputMicrocreditsPerMillion,
                              locale,
                            )
                          : none}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    {assignment ? (
                      <PricingAssignmentStatusBadge
                        status={assignment.status}
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {resolveAppMessage(
                          "pages.admin.pricing.labels.notAssigned",
                        )}
                      </span>
                    )}
                    <div className="text-xs tabular-nums">
                      {assignment ? (
                        <>
                          <div>
                            {utc.format(new Date(assignment.effectiveFrom))}
                          </div>
                          <div className="text-muted-foreground">
                            {assignment.effectiveTo
                              ? utc.format(new Date(assignment.effectiveTo))
                              : resolveAppMessage(
                                  "pages.admin.pricing.labels.openEnded",
                                )}
                          </div>
                        </>
                      ) : (
                        none
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
