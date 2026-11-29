"use client";
import { Fragment } from "react";
import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";

import { StatusBadge } from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DataTable,
  DataTableCell,
  DataTableHead,
  DataTableHeaderRow,
  DataTableRow,
} from "@/components/molecules/data-table";
import {
  DATA_TABLE_CELL_TONES,
  DATA_TABLE_ROW_DENSITIES,
} from "@/components/types/data-table.types";
import {
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import { RULE_PROGRESS_BADGE_TONES } from "../../config/rule-selection.config";
import type {
  SelectableRuleGroup,
  SelectableRuleItem,
} from "../../types/selectable-rule-list.types";
import { copy } from "../../utils/conversation-copy";
import { EvidenceCountText } from "../molecules/evidence-count-text";

/**
 * Business purpose: Render the `Rule selection table` using Figma `LCSP Data / Selectable rule row` (`1692:4819`) for independent rule selection and prior-result visibility on the production selection step.
 * Business rules:
 * - Rules that already have a result (`RESULT_READY`) are locked: their checkbox is disabled and they expose `View result` instead.
 * - Selection never auto-selects rules; only explicit checkbox or group toggles reach `selectedIds`.
 * - The Evidence column only exists when the backend supplies evidence counts, so a count is never invented.
 * - When reviewed groups exist, only rules that belong to a visible group are listed, each under its group band.
 * Execution flow:
 * 1. Render the table header (`Select · Legal obligation`, `Legal reference`, `Previous result`, optional `Evidence`).
 * 2. Render each group band (when groups are given) followed by its 48px rule rows with checkbox, title, legal reference and status badge.
 * Failure cases:
 * - Empty `rules` renders nothing; the caller shows the filtered or empty panel state instead.
 * Side effects:
 * - Invokes `onToggleRule(assessmentRuleId)`, `onViewResult(decisionId)` and the group `onSelect` / `onClear` callbacks; no persistence.
 */
export function SelectableRuleList({
  rules,
  groups,
  selectedIds,
  onToggleRule,
  onViewResult,
  className,
}: {
  rules: readonly SelectableRuleItem[];
  groups?: readonly SelectableRuleGroup[];
  selectedIds: readonly string[];
  onToggleRule: (assessmentRuleId: string) => void;
  onViewResult?: (decisionId: string) => void;
  className?: string;
}) {
  if (rules.length === 0) return null;
  const showEvidence = rules.some((rule) => rule.evidenceCount !== undefined);
  const columnCount = showEvidence ? 4 : 3;
  const byId = new Map(rules.map((rule) => [rule.assessmentRuleId, rule]));
  const sections = groups?.length
    ? groups
        .map((group) => ({
          group,
          members: group.ruleIds.flatMap((ruleId) => byId.get(ruleId) ?? []),
        }))
        .filter((section) => section.members.length > 0)
    : [{ group: null, members: [...rules] }];

  return (
    <DataTable className={className} tableClassName="min-w-0">
      <TableHeader>
        <DataTableHeaderRow>
          <DataTableHead className="px-3 sm:px-4">
            {resolveAppMessage("pages.assessmentWorkspace.selectedAudit.colRule")}
          </DataTableHead>
          <DataTableHead className="hidden sm:table-cell">
            {resolveAppMessage(
              "pages.assessmentWorkspace.selectedAudit.colReference",
            )}
          </DataTableHead>
          <DataTableHead className="px-3 sm:px-4">
            {resolveAppMessage(
              "pages.assessmentWorkspace.selectedAudit.colPreviousResult",
            )}
          </DataTableHead>
          {showEvidence ? (
            <DataTableHead className="px-3 sm:px-4">
              {resolveAppMessage(
                "pages.assessmentWorkspace.selectedAudit.colEvidence",
              )}
            </DataTableHead>
          ) : null}
        </DataTableHeaderRow>
      </TableHeader>

      <TableBody>
        {sections.map(({ group, members }) => (
          <Fragment key={group?.groupId ?? "ungrouped"}>
            {group ? (
              <TableRow
                data-group-id={group.groupId}
                className="bg-muted/40 hover:bg-muted/40"
              >
                <TableCell colSpan={columnCount} className="px-4 py-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-foreground">
                        {group.name} · {group.count}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {group.description}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!group.canSelect}
                      onClick={group.onSelect}
                    >
                      {group.selectLabel}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={!group.canClear}
                      onClick={group.onClear}
                    >
                      {group.clearLabel}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ) : null}
            {members.map((rule) => {
              const selected = selectedIds.includes(rule.assessmentRuleId);
              const locked =
                rule.progress === RULE_AUDIT_PROGRESS_STATES.RESULT_READY;
              return (
                <DataTableRow
                  key={rule.assessmentRuleId}
                  density={DATA_TABLE_ROW_DENSITIES.default}
                  data-rule-id={rule.assessmentRuleId}
                  data-selected={selected ? "true" : "false"}
                  className={cn(selected && "bg-brand-mint/35")}
                >
                  <DataTableCell className="px-3 font-medium sm:px-4">
                    <label
                      title={rule.summary}
                      className={cn(
                        "flex items-center gap-3 text-foreground",
                        locked ? "cursor-default" : "cursor-pointer",
                      )}
                    >
                      <Checkbox
                        aria-label={`${rule.concept} (${rule.assessmentRuleId})`}
                        checked={selected}
                        disabled={locked}
                        onCheckedChange={() =>
                          onToggleRule(rule.assessmentRuleId)
                        }
                      />
                      <span className="min-w-0">
                        <span className="block max-w-36 truncate sm:max-w-none">
                          {rule.concept}
                        </span>
                        {/* Below sm the reference column is folded under the title so the status stays on screen. */}
                        <span
                          title={rule.legalReference}
                          className="block max-w-36 truncate text-xs font-normal text-muted-foreground sm:hidden"
                        >
                          {rule.legalReference}
                        </span>
                      </span>
                      {rule.summary || rule.context ? (
                        <span className="sr-only">
                          {[rule.summary, rule.context]
                            .filter(Boolean)
                            .join(". ")}
                        </span>
                      ) : null}
                    </label>
                  </DataTableCell>
                  <DataTableCell
                    tone={DATA_TABLE_CELL_TONES.muted}
                    className="hidden sm:table-cell"
                  >
                    <span
                      title={rule.legalReference}
                      className="block max-w-72 truncate"
                    >
                      {rule.legalReference}
                    </span>
                  </DataTableCell>
                  <DataTableCell className="px-3 sm:px-4">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <StatusBadge
                        tone={RULE_PROGRESS_BADGE_TONES[rule.progress]}
                        className="h-auto min-h-5.5 py-0.5 whitespace-normal"
                        label={copy(`ruleAudit.progress.${rule.progress}`)}
                      />
                      {locked && rule.decisionId && onViewResult ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => onViewResult(rule.decisionId!)}
                          className="h-auto px-2 py-0.5 text-xs text-brand-deep"
                        >
                          {copy("ruleAudit.viewResult")}
                        </Button>
                      ) : null}
                    </div>
                  </DataTableCell>
                  {showEvidence ? (
                    <DataTableCell>
                      {rule.evidenceCount === undefined ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <EvidenceCountText evidenceCount={rule.evidenceCount} />
                      )}
                    </DataTableCell>
                  ) : null}
                </DataTableRow>
              );
            })}
          </Fragment>
        ))}
      </TableBody>
    </DataTable>
  );
}
