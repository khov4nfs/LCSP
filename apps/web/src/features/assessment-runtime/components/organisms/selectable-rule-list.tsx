import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";

import { Badge } from "@/components/ui/badge";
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
import { TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import { copy } from "../../utils/conversation-copy";
import { EvidenceCountText } from "../molecules/evidence-count-text";

export interface SelectableRuleItem {
  assessmentRuleId: string;
  concept: string;
  legalReference: string;
  progress: string;
  evidenceCount: number;
  decisionId?: string | null;
}

/**
 * Business purpose: Render the `Rule selection table` using Figma `LCSP Data / Selectable rule row` (`1692:4819`) for independent rule selection and prior-result visibility.
 * Business rules:
 * - Already-ready rules display their current status and allow direct `View result` inspection.
 * - Selection never auto-selects rules; only explicit checkbox toggles mutate `selectedIds`.
 * Execution flow:
 * 1. Render table headers (`Select · Legal obligation`, `Legal reference`, `Previous result`, `Evidence`).
 * 2. Render each rule row (48px, Figma `Selectable rule row`) with checkbox, title, legal reference, status badge, and plain evidence-count text.
 * Failure cases:
 * - Empty `rules` renders a clean empty row message.
 * Side effects:
 * - Invokes `onToggleRule(assessmentRuleId)` or `onViewResult(decisionId)`.
 */
export function SelectableRuleList({
  rules,
  selectedIds,
  onToggleRule,
  onViewResult,
}: {
  rules: readonly SelectableRuleItem[];
  selectedIds: readonly string[];
  onToggleRule: (assessmentRuleId: string) => void;
  onViewResult?: (decisionId: string) => void;
}) {
  return (
    <DataTable tableClassName="min-w-160">
      <TableHeader>
        <DataTableHeaderRow>
          <DataTableHead>
            {resolveAppMessage("pages.assessmentWorkspace.selectedAudit.colRule")}
          </DataTableHead>
          <DataTableHead>
            {resolveAppMessage(
              "pages.assessmentWorkspace.selectedAudit.colReference",
            )}
          </DataTableHead>
          <DataTableHead>
            {resolveAppMessage(
              "pages.assessmentWorkspace.selectedAudit.colPreviousResult",
            )}
          </DataTableHead>
          <DataTableHead>
            {resolveAppMessage(
              "pages.assessmentWorkspace.selectedAudit.colEvidence",
            )}
          </DataTableHead>
        </DataTableHeaderRow>
      </TableHeader>

      <TableBody>
        {rules.length === 0 ? (
          <TableRow>
            <TableCell
              colSpan={4}
              className="px-4 py-6 text-center text-sm text-muted-foreground"
            >
              {resolveAppMessage("pages.assessmentWorkspace.findings.emptyBody")}
            </TableCell>
          </TableRow>
        ) : (
          rules.map((rule) => {
            const selected = selectedIds.includes(rule.assessmentRuleId);
            const isReady =
              rule.progress === RULE_AUDIT_PROGRESS_STATES.RESULT_READY;
            const isFailed =
              rule.progress === RULE_AUDIT_PROGRESS_STATES.FAILED ||
              rule.progress === RULE_AUDIT_PROGRESS_STATES.INTERRUPTED;
            const isWaiting =
              rule.progress === RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER;

            return (
              <DataTableRow
                key={rule.assessmentRuleId}
                density={DATA_TABLE_ROW_DENSITIES.default}
                data-selected={selected ? "true" : "false"}
                className={cn(selected && "bg-brand-mint/35")}
              >
                <DataTableCell className="font-medium">
                  <label className="flex cursor-pointer items-center gap-3 text-foreground">
                    <Checkbox
                      aria-label={`${rule.concept} (${rule.assessmentRuleId})`}
                      checked={selected}
                      disabled={isReady}
                      onCheckedChange={() => onToggleRule(rule.assessmentRuleId)}
                    />
                    <span className="truncate">{rule.concept}</span>
                  </label>
                </DataTableCell>
                <DataTableCell tone={DATA_TABLE_CELL_TONES.muted}>
                  <span className="truncate">{rule.legalReference}</span>
                </DataTableCell>
                <DataTableCell>
                  <div className="flex items-center gap-2">
                    <Badge
                      variant="outline"
                      className={cn(
                        isReady
                          ? "border-status-success-border bg-status-success-bg text-status-success"
                          : isFailed
                            ? "border-status-danger-border bg-status-danger-bg text-status-danger"
                            : isWaiting
                              ? "border-status-warning-border bg-status-warning-bg text-status-warning"
                              : "border-border bg-muted text-muted-foreground",
                      )}
                    >
                      {copy(`ruleAudit.progress.${rule.progress}`)}
                    </Badge>
                    {isReady && rule.decisionId && onViewResult ? (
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
                <DataTableCell>
                  <EvidenceCountText evidenceCount={rule.evidenceCount} />
                </DataTableCell>
              </DataTableRow>
            );
          })
        )}
      </TableBody>
    </DataTable>
  );
}
