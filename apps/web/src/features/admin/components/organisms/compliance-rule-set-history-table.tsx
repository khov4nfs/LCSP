"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { EyeIcon, RotateCcwIcon, SearchIcon } from "lucide-react";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import type { MessageKey } from "@lcsp/i18n";
import { StatusBadge } from "@/components/atoms/status-badge";
import {
  DataTable,
  DataTableCell,
  DataTableHead,
  DataTableHeaderRow,
  DataTableRow,
} from "@/components/molecules/data-table";
import { DATA_TABLE_CELL_TONES } from "@/components/types/data-table.types";
import { Button, buttonVariants } from "@/components/ui/button";
import { useAppLocale } from "@/components/providers/locale-provider";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableBody, TableHeader } from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { resolveAppMessage } from "@/lib/i18n";
import { formatLocaleTimestamp } from "@/features/workspace/utils/assessment-runtime-formatter";
import {
  COMPLIANCE_RULE_SETS_FILTER_ALL,
  COMPLIANCE_RULE_SETS_PAGE_SIZE,
  LIFECYCLE_STATUS_TONES,
} from "../../config/rule-set-lifecycle.config";
import type { ComplianceRuleSetHistoryTableProps } from "../../types/compliance-rule-sets.types";
import { buildRuleSetResultHref } from "../../utils/rule-set-diff-state";
import { formatLegalLibraryVersionLabel } from "../../utils/legal-library-version-overview";
import { formatRuleSetVersionLabel } from "../../utils/legal-source-version-label";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Render every prepared compliance rule set version with Figma 52 search, lifecycle/source filtering, pagination, inspection links, and controlled historical reactivation triggers.
 *
 * Business rules:
 * - Preserves server-supplied version ordering and `lifecycleState` labels without altering status values.
 * - Exposes controlled reactivation only for `SUPERSEDED` historical rows when an ACTIVE version exists and a handler is supplied; actual eligibility remains server-enforced.
 *
 * Execution flow:
 * 1. Render empty state when no rule set versions exist.
 * 2. Filter versions by display or stored label, lifecycle status, and legal source version, and paginate inside the shared table.
 * 3. Provide one `View result` link per version for grouped review and any available comparison. Offer `Reactivate` on superseded rows when eligible.
 *
 * Failure cases:
 * - Unactivated rows show em-dash timestamps; mismatched filters display a non-empty filter reset hint.
 *
 * Side effects:
 * - Pure presentation and local filter/page state; reactivation opens caller confirmation modal.
 */
export function ComplianceRuleSetHistoryTable({
  ruleSets,
  activeRuleSetId,
  hasUnresolvedPreparation = false,
  onReactivate,
}: ComplianceRuleSetHistoryTableProps) {
  const locale = useAppLocale();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>(
    COMPLIANCE_RULE_SETS_FILTER_ALL,
  );
  const [sourceFilter, setSourceFilter] = useState<string>(
    COMPLIANCE_RULE_SETS_FILTER_ALL,
  );
  const [page, setPage] = useState(1);

  const sourceVersions = useMemo(
    () => [...new Set(ruleSets.map((item) => item.legalSourceVersion))].sort(),
    [ruleSets],
  );

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return ruleSets.filter((item) => {
      if (
        statusFilter !== COMPLIANCE_RULE_SETS_FILTER_ALL &&
        item.lifecycleState !== statusFilter
      ) {
        return false;
      }
      if (
        sourceFilter !== COMPLIANCE_RULE_SETS_FILTER_ALL &&
        item.legalSourceVersion !== sourceFilter
      ) {
        return false;
      }
      if (!query) return true;
      return (
        item.version.toLowerCase().includes(query) ||
        item.legalSourceVersion.toLowerCase().includes(query) ||
        formatRuleSetVersionLabel(item.version, item.versionNumber)
          .toLowerCase()
          .includes(query) ||
        formatLegalLibraryVersionLabel(item.legalSourceVersion)
          .toLowerCase()
          .includes(query)
      );
    });
  }, [ruleSets, search, statusFilter, sourceFilter, locale]);

  if (ruleSets.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("pages.complianceRuleSets.emptyHistory")}
      </p>
    );
  }

  const totalPages = Math.max(
    1,
    Math.ceil(filtered.length / COMPLIANCE_RULE_SETS_PAGE_SIZE),
  );
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice(
    (safePage - 1) * COMPLIANCE_RULE_SETS_PAGE_SIZE,
    safePage * COMPLIANCE_RULE_SETS_PAGE_SIZE,
  );

  return (
    <div
      className="flex min-w-0 max-w-full flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs sm:p-5"
      data-component="ComplianceRuleSetHistoryTable"
    >
      <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
          <div className="relative min-w-0 flex-1 basis-52 sm:max-w-xs">
            <SearchIcon
              className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label={t(
                "pages.complianceRuleSets.versionFilters.searchPlaceholder",
              )}
              placeholder={t(
                "pages.complianceRuleSets.versionFilters.searchPlaceholder",
              )}
              className="pl-9"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
          </div>
          <Select
            value={statusFilter}
            onValueChange={(value) => {
              setStatusFilter(value ?? COMPLIANCE_RULE_SETS_FILTER_ALL);
              setPage(1);
            }}
          >
            <SelectTrigger
              aria-label={t("pages.complianceRuleSets.state")}
              className="w-full sm:w-44"
            >
              <SelectValue>
                {statusFilter === COMPLIANCE_RULE_SETS_FILTER_ALL
                  ? t("pages.complianceRuleSets.versionFilters.allStatuses")
                  : t(`pages.complianceRuleSets.states.${statusFilter}`)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={COMPLIANCE_RULE_SETS_FILTER_ALL}>
                {t("pages.complianceRuleSets.versionFilters.allStatuses")}
              </SelectItem>
              {Object.values(ARTIFACT_LIFECYCLE_STATES).map((state) => (
                <SelectItem key={state} value={state}>
                  {t(`pages.complianceRuleSets.states.${state}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={sourceFilter}
            onValueChange={(value) => {
              setSourceFilter(value ?? COMPLIANCE_RULE_SETS_FILTER_ALL);
              setPage(1);
            }}
          >
            <SelectTrigger
              aria-label={t("pages.complianceRuleSets.sourceVersion")}
              className="w-full sm:w-48"
            >
              <SelectValue>
                {sourceFilter === COMPLIANCE_RULE_SETS_FILTER_ALL
                  ? t("pages.complianceRuleSets.versionFilters.allSources")
                  : formatLegalLibraryVersionLabel(sourceFilter)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={COMPLIANCE_RULE_SETS_FILTER_ALL}>
                {t("pages.complianceRuleSets.versionFilters.allSources")}
              </SelectItem>
              {sourceVersions.map((source) => (
                <SelectItem key={source} value={source}>
                  {formatLegalLibraryVersionLabel(source)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("pages.complianceRuleSets.versionFilters.showingCount")
            .replace("{shown}", String(pageItems.length))
            .replace("{total}", String(filtered.length))}
        </p>
      </div>

      {pageItems.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {t("pages.complianceRuleSets.versionFilters.noMatchingVersions")}
        </p>
      ) : (
        <DataTable>
          <TableHeader>
            <DataTableHeaderRow>
              <DataTableHead>
                {t("pages.complianceRuleSets.version")}
              </DataTableHead>
              <DataTableHead>
                {t("pages.complianceRuleSets.sourceVersion")}
              </DataTableHead>
              <DataTableHead className="text-right">
                {t("pages.complianceRuleSets.requirements")}
              </DataTableHead>
              <DataTableHead className="text-right">
                {t("pages.complianceRuleSets.assessmentRules")}
              </DataTableHead>
              <DataTableHead>
                {t("pages.complianceRuleSets.state")}
              </DataTableHead>
              <DataTableHead>
                {t("pages.complianceRuleSets.activatedAt")}
              </DataTableHead>
              <DataTableHead>
                {t("pages.complianceRuleSets.versionFilters.actionColumn")}
              </DataTableHead>
            </DataTableHeaderRow>
          </TableHeader>
          <TableBody>
            {pageItems.map((ruleSet) => (
              <DataTableRow
                key={ruleSet.ruleSetVersionId}
                data-rule-set-state={ruleSet.lifecycleState}
              >
                <DataTableCell tone={DATA_TABLE_CELL_TONES.primary}>
                  {/* Match the version labels used in details and keep persisted IDs for navigation. */}
                  {formatRuleSetVersionLabel(
                    ruleSet.version,
                    ruleSet.versionNumber,
                  )}
                </DataTableCell>
                <DataTableCell tone={DATA_TABLE_CELL_TONES.muted}>
                  {formatLegalLibraryVersionLabel(ruleSet.legalSourceVersion)}
                </DataTableCell>
                <DataTableCell className="text-right tabular-nums">
                  {ruleSet.legalRequirementCount}
                </DataTableCell>
                <DataTableCell className="text-right tabular-nums">
                  {ruleSet.assessmentRuleCount}
                </DataTableCell>
                <DataTableCell>
                  <StatusBadge
                    tone={LIFECYCLE_STATUS_TONES[ruleSet.lifecycleState]}
                    label={t(
                      `pages.complianceRuleSets.states.${ruleSet.lifecycleState}`,
                    )}
                  />
                </DataTableCell>
                <DataTableCell tone={DATA_TABLE_CELL_TONES.muted}>
                  {ruleSet.activatedAt
                    ? formatLocaleTimestamp(ruleSet.activatedAt)
                    : "—"}
                </DataTableCell>
                <DataTableCell>
                  {/* Icon-only actions retain localized names and show them in tooltips. */}
                  <div className="flex w-max flex-col gap-2 lg:flex-row lg:items-center">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Link
                            aria-label={t(
                              "pages.complianceRuleSets.viewResult",
                            )}
                            className={buttonVariants({ size: "icon" })}
                            href={buildRuleSetResultHref(
                              ruleSet.ruleSetVersionId,
                            )}
                          />
                        }
                      >
                        <EyeIcon aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent>
                        {t("pages.complianceRuleSets.viewResult")}
                      </TooltipContent>
                    </Tooltip>
                    {onReactivate &&
                    ruleSet.lifecycleState ===
                      ARTIFACT_LIFECYCLE_STATES.SUPERSEDED &&
                    activeRuleSetId ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              type="button"
                              size="icon"
                              variant="outline"
                              aria-label={t(
                                "pages.complianceRuleSets.reactivation.action",
                              )}
                              disabled={hasUnresolvedPreparation}
                              data-testid={`reactivate-rule-set-${ruleSet.ruleSetVersionId}`}
                              onClick={() => onReactivate(ruleSet)}
                            />
                          }
                        >
                          <RotateCcwIcon aria-hidden="true" />
                        </TooltipTrigger>
                        <TooltipContent>
                          {t("pages.complianceRuleSets.reactivation.action")}
                        </TooltipContent>
                      </Tooltip>
                    ) : null}
                  </div>
                </DataTableCell>
              </DataTableRow>
            ))}
          </TableBody>
        </DataTable>
      )}

      {totalPages > 1 ? (
        <div className="flex items-center justify-between pt-1">
          <span className="text-xs text-muted-foreground">
            {t("pages.complianceRuleSets.versionFilters.pageOf")
              .replace("{page}", String(safePage))
              .replace("{pages}", String(totalPages))}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={safePage <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              {t("pages.complianceRuleSets.versionFilters.previous")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={safePage >= totalPages}
              onClick={() =>
                setPage((current) => Math.min(totalPages, current + 1))
              }
            >
              {t("pages.complianceRuleSets.versionFilters.next")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
