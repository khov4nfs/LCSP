"use client";
import type { ModelPricingCoverageRow } from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { resolveAppMessage } from "@/lib/i18n";
import {
  PricingModelIdentity,
  PricingRate,
  PricingCoverageState,
} from "../molecules/admin-pricing-model";
import { AdminPricingRecordActions } from "../molecules/admin-pricing-record-actions";
import { PRICING_DETAIL_KINDS } from "../../types/admin-pricing.types";

type Props = {
  rows: readonly ModelPricingCoverageRow[];
  hasActiveFilters: boolean;
  locale: Locale;
  onResetFilters: () => void;
  onInspect: (row: ModelPricingCoverageRow) => void;
  onChangePrice?: (row: ModelPricingCoverageRow) => void;
  onCopyId: (id: string) => void;
  copiedId?: string | null;
};

/**
 * Business purpose: Help Admin compare current model prices and inspect the evidence behind each rate.
 * Business rules: Only server-resolved coverage is shown; mobile records and desktop rows represent the same model and pinned prices without a redundant unit caption above the table.
 * Execution flow: 1. Render section heading. 2. Show a relevant empty state or model rate rows. 3. Delegate inspect/copy icon actions.
 * Failure cases: Coverage gaps stay visibly unavailable; filtered-empty state offers reset without fabricating prices.
 * Side effects: Read-only rendering; explicit actions delegate to the existing inspection and clipboard handlers.
 */
export function AdminPricingCoverageTable({
  rows,
  hasActiveFilters,
  locale,
  onResetFilters,
  onInspect,
  onChangePrice,
  onCopyId,
  copiedId,
}: Props) {
  // The comparison surface emphasizes model plus input/output prices; scope, policy and exact microcredits live in inspection.
  return (
    <section
      className="min-w-0 space-y-4"
      aria-label={resolveAppMessage(
        "pages.admin.pricing.sections.coverageTitle",
      )}
    >
      <header className="px-1">
        <h2 className="text-base font-semibold text-foreground">
          {resolveAppMessage("pages.admin.pricing.sections.coverageTitle")}
        </h2>
      </header>
      {rows.length === 0 ? (
        <Empty
          className="rounded-lg border border-dashed border-border py-12"
          data-testid={
            hasActiveFilters
              ? "admin-pricing-coverage-filter-empty"
              : "admin-pricing-coverage-empty"
          }
        >
          <EmptyHeader>
            <EmptyTitle>
              {resolveAppMessage(
                hasActiveFilters
                  ? "pages.admin.pricing.emptyStates.filterEmptyTitle"
                  : "pages.admin.pricing.emptyStates.noCoverageTitle",
              )}
            </EmptyTitle>
            <EmptyDescription>
              {resolveAppMessage(
                hasActiveFilters
                  ? "pages.admin.pricing.emptyStates.filterEmptyDescription"
                  : "pages.admin.pricing.emptyStates.noCoverageDescription",
              )}
            </EmptyDescription>
          </EmptyHeader>
          {hasActiveFilters ? (
            <Button
              className="min-h-11"
              variant="outline"
              onClick={onResetFilters}
            >
              {resolveAppMessage("pages.admin.pricing.filters.reset")}
            </Button>
          ) : null}
        </Empty>
      ) : (
        <>
          <div
            role="region"
            tabIndex={0}
            aria-label={resolveAppMessage(
              "pages.admin.pricing.sections.coverageTableRegionAria",
            )}
            className="hidden overflow-x-auto rounded-lg border border-border bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring lg:block"
          >
            <Table data-testid="admin-pricing-coverage-table">
              <TableCaption className="sr-only">
                {resolveAppMessage(
                  "pages.admin.pricing.sections.coverageCaption",
                )}
              </TableCaption>
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead className="px-5 py-3" scope="col">
                    {resolveAppMessage("pages.admin.pricing.columns.model")}
                  </TableHead>
                  <TableHead className="px-5 py-3 text-right" scope="col">
                    {resolveAppMessage("pages.admin.pricing.columns.inputRate")}
                  </TableHead>
                  <TableHead className="px-5 py-3 text-right" scope="col">
                    {resolveAppMessage(
                      "pages.admin.pricing.columns.outputRate",
                    )}
                  </TableHead>
                  <TableHead className="px-5 py-3" scope="col">
                    {resolveAppMessage(
                      "pages.admin.pricing.columns.fallbackSource",
                    )}
                  </TableHead>
                  <TableHead className="px-5 py-3 text-right" scope="col">
                    {resolveAppMessage("pages.admin.pricing.columns.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow
                    key={`${row.provider}:${row.resolvedModel}`}
                    className="hover:bg-muted/30"
                  >
                    <TableCell className="max-w-72 px-5 py-5 whitespace-normal">
                      <PricingModelIdentity row={row} />
                    </TableCell>
                    <TableCell className="px-5 py-5 text-right">
                      <PricingRate
                        microcredits={
                          row.rates?.inputMicrocreditsPerMillion ?? null
                        }
                        locale={locale}
                      />
                    </TableCell>
                    <TableCell className="px-5 py-5 text-right">
                      <PricingRate
                        microcredits={
                          row.rates?.outputMicrocreditsPerMillion ?? null
                        }
                        locale={locale}
                      />
                    </TableCell>
                    <TableCell className="px-5 py-5">
                      <PricingCoverageState row={row} />
                    </TableCell>
                    <TableCell className="px-5 py-5">
                      <div className="flex items-center justify-end gap-2">
                        {onChangePrice ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => onChangePrice(row)}
                          >
                            {resolveAppMessage(
                              row.hasCoverage
                                ? "pages.admin.pricing.changePrice"
                                : "pages.admin.pricing.addPrice",
                            )}
                          </Button>
                        ) : null}
                        <AdminPricingRecordActions
                          kind={PRICING_DETAIL_KINDS.coverage}
                          id={row.snapshotId}
                          copiedId={copiedId}
                          onInspect={() => onInspect(row)}
                          onCopyId={onCopyId}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {/* A real mobile record layout keeps model identity, rates and the inspect action in view without horizontal scrolling. */}
          <div
            data-testid="pricing-mobile-models"
            className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card lg:hidden"
          >
            {rows.map((row) => (
              <article
                key={`${row.provider}:${row.resolvedModel}`}
                className="space-y-4 p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <PricingModelIdentity row={row} />
                  <AdminPricingRecordActions
                    kind={PRICING_DETAIL_KINDS.coverage}
                    onInspect={() => onInspect(row)}
                  />
                </div>
                <dl className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <dt className="text-xs text-muted-foreground">
                      {resolveAppMessage(
                        "pages.admin.pricing.columns.inputRate",
                      )}
                    </dt>
                    <dd>
                      <PricingRate
                        microcredits={
                          row.rates?.inputMicrocreditsPerMillion ?? null
                        }
                        locale={locale}
                      />
                    </dd>
                  </div>
                  <div className="space-y-2">
                    <dt className="text-xs text-muted-foreground">
                      {resolveAppMessage(
                        "pages.admin.pricing.columns.outputRate",
                      )}
                    </dt>
                    <dd>
                      <PricingRate
                        microcredits={
                          row.rates?.outputMicrocreditsPerMillion ?? null
                        }
                        locale={locale}
                      />
                    </dd>
                  </div>
                </dl>
                <PricingCoverageState row={row} />
                {onChangePrice ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onChangePrice(row)}
                  >
                    {resolveAppMessage(
                      row.hasCoverage
                        ? "pages.admin.pricing.changePrice"
                        : "pages.admin.pricing.addPrice",
                    )}
                  </Button>
                ) : null}
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
