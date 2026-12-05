"use client";
import { Fragment } from "react";

import { StatusBadge } from "@/components/atoms/status-badge";
import { Badge } from "@/components/ui/badge";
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
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import {
  PREVIOUS_RESULT_LABEL_KEYS,
  PREVIOUS_RESULT_TONES,
} from "../../config/rule-selection.config";
import type {
  SelectableRuleGroup,
  SelectableRuleItem,
} from "../../types/selectable-rule-list.types";
import { EvidenceCountText } from "../molecules/evidence-count-text";

import { RuleLegalReferences } from "../molecules/rule-legal-references";

const SELECTED_AUDIT = "pages.assessmentWorkspace.selectedAudit.";

/**
 * Business purpose: Render the `Rule selection table` using Figma `LCSP Data / Selectable rule row` (`1692:4819`) so the customer can independently pick rules and see each rule's previous result and evidence count on the production selection step.
 * Business rules:
 * - Selection never auto-selects rules; only explicit checkbox or group toggles reach `selectedIds`.
 * - Every row is selectable, including rules that already hold a result, so they can be re-evaluated.
 * - The Evidence column always exists; a rule without a result shows an em dash, never an invented count.
 * - When reviewed groups exist, only rules that belong to a visible group are listed, each under its group band.
 * Execution flow:
 * 1. Render the table header (`Select · Legal obligation`, `Legal reference`, `Previous result`, `Evidence`).
 * 2. Render each group band (when groups are given) followed by its 48px rule rows with checkbox, title, legal reference, previous result badge and evidence count.
 * Failure cases:
 * - Empty `rules` renders nothing; the caller shows the filtered or empty panel state instead.
 * Side effects:
 * - Invokes `onToggleRule(assessmentRuleId)` and the group `onSelect` / `onClear` callbacks; no persistence.
 */
export function SelectableRuleList({
  rules,
  groups,
  selectedIds,
  selectionDisabled = false,
  onToggleRule,
  className,
}: {
  rules: readonly SelectableRuleItem[];
  groups?: readonly SelectableRuleGroup[];
  selectedIds: readonly string[];
  selectionDisabled?: boolean;
  onToggleRule: (assessmentRuleId: string) => void;
  className?: string;
}) {
  if (rules.length === 0) return null;
  const columnCount = 4;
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
    <DataTable
      className={cn("overflow-x-hidden", className)}
      tableClassName="w-full table-fixed min-w-0"
    >
      <TableHeader>
        <DataTableHeaderRow>
          <DataTableHead className="w-[54%] px-3 whitespace-normal sm:w-[46%] sm:px-4">
            {resolveAppMessage(`${SELECTED_AUDIT}colRule` as MessageKey)}
          </DataTableHead>
          <DataTableHead className="hidden whitespace-normal sm:table-cell sm:w-[28%]">
            {resolveAppMessage(`${SELECTED_AUDIT}colReference` as MessageKey)}
          </DataTableHead>
          <DataTableHead className="w-[24%] px-3 whitespace-normal sm:w-[14%] sm:px-4">
            {resolveAppMessage(
              `${SELECTED_AUDIT}colPreviousResult` as MessageKey,
            )}
          </DataTableHead>
          <DataTableHead className="w-[22%] px-3 whitespace-normal sm:w-[12%] sm:px-4">
            {resolveAppMessage(`${SELECTED_AUDIT}colEvidence` as MessageKey)}
          </DataTableHead>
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
                <TableCell
                  colSpan={columnCount}
                  className="px-4 py-2.5 whitespace-normal"
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <div className="min-w-0 flex-1">
                      {/* Why: Omit trailing group rule count from the group band heading. */}
                      <p className="text-sm font-semibold text-foreground">
                        {group.name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {group.description}
                      </p>
                    </div>
                    {/* Why: Omit inline group-level select/clear buttons from the table band per UI cleanup request. */}
                  </div>
                </TableCell>
              </TableRow>
            ) : null}
            {members.map((rule) => {
              const selected = selectedIds.includes(rule.assessmentRuleId);
              return (
                <DataTableRow
                  key={rule.assessmentRuleId}
                  density={DATA_TABLE_ROW_DENSITIES.default}
                  data-rule-id={rule.assessmentRuleId}
                  data-selected={selected ? "true" : "false"}
                  className={cn(selected && "bg-brand-mint/35")}
                >
                  <DataTableCell className="px-3 py-3 align-top font-medium whitespace-normal wrap-break-word sm:px-4">
                    <label
                      className="flex cursor-pointer items-start gap-3 text-foreground"
                    >
                      <Checkbox
                        aria-label={`${rule.concept} (${rule.assessmentRuleId})`}
                        checked={selected}
                        className="mt-0.5 shrink-0"
                        // A persisted run can be inspected without editing its scope.
                        disabled={selectionDisabled}
                        onCheckedChange={() =>
                          onToggleRule(rule.assessmentRuleId)
                        }
                      />
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="wrap-break-word">
                          {rule.concept}
                        </span>
                        {rule.suggested ? (
                          <Badge variant="secondary" className="shrink-0">
                            {resolveAppMessage(
                              "pages.assessmentConversation.ruleAudit.discovery.suggestedRulesBadgeSuggested",
                            )}
                          </Badge>
                        ) : null}
                      </span>
                      {rule.summary || rule.context ? (
                        <span className="sr-only">
                          {[rule.summary, rule.context]
                            .filter(Boolean)
                            .join(". ")}
                        </span>
                      ) : null}
                    </label>
                    {/* Keep mobile links and rule details outside the checkbox label so interaction stays clean. */}
                    <div className="mt-1 pl-7 text-xs font-normal text-muted-foreground sm:hidden">
                      <RuleLegalReferences references={rule.legalReferences} fallback={rule.legalReference} />
                    </div>
                    {rule.qualifiers?.length || rule.investigationGoals?.length ? (
                      <dl className="mt-2 flex flex-col gap-1.5 pl-7 text-xs font-normal text-muted-foreground">
                        {(["qualifiers", "investigationGoals"] as const).map((key) =>
                          rule[key]?.length ? (
                            <div key={key}>
                              <dt className="font-medium text-foreground/85">
                                {resolveAppMessage(
                                  `${SELECTED_AUDIT}${key}` as MessageKey,
                                )}
                              </dt>
                              <dd className="mt-0.5">
                                <ul className="flex list-disc flex-col gap-0.5 pl-4">
                                  {rule[key].map((value, index) => (
                                    <li key={index}>{value}</li>
                                  ))}
                                </ul>
                              </dd>
                            </div>
                          ) : null,
                        )}
                      </dl>
                    ) : null}
                  </DataTableCell>
                  <DataTableCell
                    tone={DATA_TABLE_CELL_TONES.muted}
                    className="hidden py-3 align-top whitespace-normal wrap-break-word sm:table-cell"
                  >
                    <RuleLegalReferences references={rule.legalReferences} fallback={rule.legalReference} />
                  </DataTableCell>
                  <DataTableCell className="px-3 py-3 align-top whitespace-normal sm:px-4">
                    <StatusBadge
                      tone={PREVIOUS_RESULT_TONES[rule.previousResult]}
                      className="h-auto min-h-5.5 py-0.5 whitespace-normal"
                      label={resolveAppMessage(
                        `${SELECTED_AUDIT}${PREVIOUS_RESULT_LABEL_KEYS[rule.previousResult]}` as MessageKey,
                      )}
                    />
                  </DataTableCell>
                  <DataTableCell className="px-3 py-3 align-top whitespace-normal sm:px-4">
                    {rule.evidenceCount === undefined ||
                    rule.evidenceCount === null ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      // Zero references can accompany a final result without any outstanding customer request.
                      rule.evidenceCount === 0
                        ? resolveAppMessage("pages.assessmentWorkspace.selectedAudit.noRepositoryEvidence")
                        : <EvidenceCountText evidenceCount={rule.evidenceCount} />
                    )}
                  </DataTableCell>
                </DataTableRow>
              );
            })}
          </Fragment>
        ))}
      </TableBody>
    </DataTable>
  );
}
