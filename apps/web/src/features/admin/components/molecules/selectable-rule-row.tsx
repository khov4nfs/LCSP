"use client";

import { AGENT_EXECUTION_STATES } from "@lcsp/contracts/assessment";
import {
  LEGAL_RULE_PREPARATION_STATES as STATES,
  type LegalRuleListItem,
  preparationRuleBatchSchema,
} from "@lcsp/contracts/legal-rule-catalog";
import { StatusBadge } from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { EXECUTION_STATUS_TONES, LEGAL_RULE_PREPARATION_TONES } from "../../config/rule-set-lifecycle.config";
import { canonicalExecutionLabel } from "@/features/workspace/utils/assessment-runtime-formatter";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { LegalRuleReferencePreview } from "./legal-rule-reference-preview";
import {
  formatLegalProvisions,
  formatCatalogProvisionTitle,
} from "../../utils/legal-rule-formatter";

/**
 * Business purpose: Render one selectable catalog Legal Rule row aligned to Figma master 1692:4819 and Screens 94/97.
 *
 * Business rules:
 * - Normal catalog view offers selection for Preparation (unless ineligible); Activation filter view restricts selection to current PREPARED rules with >0 persisted Assessment Rules.
 * - Active preparation badges use the last server-reported execution state, not the aggregate catalog filter state.
 * - Checkbox and Label share an identical `htmlFor` identifier across both modes for keyboard and assistive accessibility.
 * - Per LCSP-424 (`DEVELOPMENT_ONLY` canonical business scope), routine standalone Scope Review action buttons are not exposed on rule rows.
 * - In a document tab, the generated title keeps its provision locator and omits the repeated instrument name.
 * - While every document is selected, selectable rows show as checked and locked; the whole-catalog selection is the only control, so a row can never disagree with what will be submitted.
 *
 * Execution flow:
 * 1. Render the mode-appropriate selection checkbox or omit when ineligible for activation.
 * 2. Display human-readable rule title, preparation state `StatusBadge`, description, and row actions (`Edit`, `View result`).
 *
 * Failure cases:
 * - Ineligible rules stay disabled for Preparation selection and display their localized `ineligibleReason`.
 *
 * Side effects:
 * - Delegates selection toggles and dialog triggers to parent handlers.
 */
export function SelectableRuleRow({
  rule,
  batchResult,
  selectingForActivation,
  selected,
  allDocumentsSelected,
  busy,
  sourceDocumentTitle,
  onToggle,
  onInspect,
}: {
  rule: LegalRuleListItem;
  batchResult?: ReturnType<typeof preparationRuleBatchSchema.parse>["items"][number];
  selectingForActivation: boolean;
  selected: boolean;
  // True while the whole-catalog selection covers this row, so it is displayed checked and locked.
  allDocumentsSelected: boolean;
  busy: boolean;
  sourceDocumentTitle?: string;
  onToggle: (rule: LegalRuleListItem) => void;
  onInspect: (ruleId: string, resultId?: string) => void;
}) {
  const checkboxId = selectingForActivation
    ? `activate-${rule.id}`
    : `select-${rule.id}`;
  // One displayed title keeps the row heading and checkbox label in sync.
  const displayTitle = formatCatalogProvisionTitle(
    rule.title,
    rule.legalRuleId,
    sourceDocumentTitle,
  );
  const canSelectForActivation =
    rule.state === STATES.PREPARED && rule.assessmentRuleCount > 0;
  // The catalog groups unresolved executions under RUNNING for filtering. Use
  // the actual run outcome for the row badge, without changing selection policy.
  // For batch members both lists display the exact same execution, even for historical batches.
  const executionOutcome = batchResult?.executionState ??
    (rule.state === STATES.RUNNING || rule.state === STATES.FAILED ? rule.lastOutcome : null);

  return (
    <li
      className="flex min-w-0 items-start gap-3 px-2 py-4 sm:px-3"
      data-component="SelectableRuleRow"
      data-figma-node="1692:4819"
    >
      <div className="flex shrink-0 flex-col gap-3 pt-0.5">
        {selectingForActivation ? (
          canSelectForActivation ? (
            <Checkbox
              id={checkboxId}
              aria-label={`${t("selectForActivation")} ${displayTitle}`}
              checked={allDocumentsSelected || selected}
              disabled={allDocumentsSelected || busy}
              onCheckedChange={() => onToggle(rule)}
            />
          ) : null
        ) : (
          <Checkbox
            id={checkboxId}
            aria-label={`${t("selectRule")} ${displayTitle}`}
            checked={selected || (allDocumentsSelected && !rule.ineligibleReason)}
            disabled={Boolean(rule.ineligibleReason) || allDocumentsSelected || busy}
            onCheckedChange={() => onToggle(rule)}
          />
        )}
      </div>

      <div className="min-w-0 flex-1 space-y-2">
        <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-start md:gap-4">
          <div className="min-w-0 space-y-1">
            <Label
              htmlFor={checkboxId}
              className="block font-semibold text-foreground wrap-break-word"
            >
              {displayTitle}
            </Label>
            <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground/90 wrap-break-word">
              {formatLegalProvisions(rule.description)}
            </p>
            {rule.referenceContext?.length ? (
              <LegalRuleReferencePreview
                defaultOpen
                provision={{
                  referenceContext: rule.referenceContext,
                  documentTitle: displayTitle,
                  description: rule.description,
                }}
              />
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 md:justify-end">
            {/* Even when a batch run finished with SUCCEEDED, 0 qualified rules must still display NO_ASSESSMENT_RULE. */}
            <StatusBadge
              tone={
                rule.state === STATES.PREPARED && rule.assessmentRuleCount === 0 && (!executionOutcome || executionOutcome === AGENT_EXECUTION_STATES.SUCCEEDED)
                  ? LEGAL_RULE_PREPARATION_TONES[rule.state]
                  : executionOutcome
                    ? EXECUTION_STATUS_TONES[executionOutcome]
                    : LEGAL_RULE_PREPARATION_TONES[rule.state]
              }
              label={
                rule.state === STATES.PREPARED && rule.assessmentRuleCount === 0 && (!executionOutcome || executionOutcome === AGENT_EXECUTION_STATES.SUCCEEDED)
                  ? t("state_NO_ASSESSMENT_RULE")
                  : executionOutcome
                    ? canonicalExecutionLabel(executionOutcome)
                    : t(`state_${rule.state}`)
              }
            />
          </div>
        </div>

        {rule.ineligibleReason ? (
          <p className="text-sm text-destructive wrap-break-word">
            {t(`reason_${rule.ineligibleReason}`)}
          </p>
        ) : null}

        {batchResult || rule.lastResultId ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              size="sm"
              variant="outline"
              onClick={() => onInspect(rule.id, batchResult?.resultId ?? rule.lastResultId ?? undefined)}
            >
              {t("viewResult")}
            </Button>
          </div>
        ) : null}
      </div>
    </li>
  );
}
