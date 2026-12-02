"use client";

import {
  LEGAL_RULE_PREPARATION_STATES as STATES,
  type LegalRuleListItem,
} from "@lcsp/contracts/legal-rule-catalog";
import { StatusBadge } from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { LEGAL_RULE_PREPARATION_TONES } from "../../config/rule-set-lifecycle.config";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import {
  formatLegalProvisions,
  getRuleDisplayTitle,
} from "../../utils/legal-rule-formatter";

/**
 * Business purpose: Render one selectable catalog Legal Rule row aligned to Figma master 1692:4819 and Screens 94/97.
 *
 * Business rules:
 * - Normal catalog view offers selection for Preparation (unless ineligible); Activation filter view restricts selection to current PREPARED rules with >0 persisted Assessment Rules.
 * - Checkbox and Label share an identical `htmlFor` identifier across both modes for keyboard and assistive accessibility.
 * - Per LCSP-424 (`DEVELOPMENT_ONLY` canonical business scope), routine standalone Scope Review action buttons are not exposed on rule rows.
 *
 * Execution flow:
 * 1. Render the mode-appropriate selection checkbox or omit when ineligible for activation.
 * 2. Display rule title, legal citation locator summary, preparation state `StatusBadge`, assessment rule count, description, and row actions (`Edit`, `View result`).
 *
 * Failure cases:
 * - Ineligible rules stay disabled for Preparation selection and display their localized `ineligibleReason`.
 *
 * Side effects:
 * - Delegates selection toggles and dialog triggers to parent handlers.
 */
export function SelectableRuleRow({
  rule,
  selectingForActivation,
  selected,
  busy,
  onToggle,
  onEdit,
  onInspect,
}: {
  rule: LegalRuleListItem;
  selectingForActivation: boolean;
  selected: boolean;
  busy: boolean;
  onToggle: (rule: LegalRuleListItem) => void;
  onEdit: (rule: LegalRuleListItem) => void;
  onInspect: (ruleId: string) => void;
}) {
  const checkboxId = selectingForActivation
    ? `activate-${rule.id}`
    : `select-${rule.id}`;
  const canSelectForActivation =
    rule.state === STATES.PREPARED && rule.assessmentRuleCount > 0;
  const citationSummary = rule.citationLocatorRefs
    .slice(0, 2)
    .map((ref) => ref.locator)
    .join(", ");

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
              aria-label={`${t("selectForActivation")} ${getRuleDisplayTitle(rule)}`}
              checked={selected}
              disabled={busy}
              onCheckedChange={() => onToggle(rule)}
            />
          ) : null
        ) : (
          <Checkbox
            id={checkboxId}
            aria-label={`${t("selectRule")} ${getRuleDisplayTitle(rule)}`}
            checked={selected}
            disabled={Boolean(rule.ineligibleReason) || busy}
            onCheckedChange={() => onToggle(rule)}
          />
        )}
      </div>

      <div className="min-w-0 flex-1 space-y-2">
        <div className="grid gap-2 md:grid-cols-[minmax(0,2fr)_minmax(0,1.25fr)_auto] md:items-start md:gap-4">
          <div className="min-w-0 space-y-1">
            <Label
              htmlFor={checkboxId}
              className="block font-semibold text-foreground wrap-break-word"
            >
              {getRuleDisplayTitle(rule)}
            </Label>
            <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground/90 wrap-break-word">
              {formatLegalProvisions(rule.description)}
            </p>
          </div>

          <div className="min-w-0 space-y-1 text-xs text-muted-foreground">
            {citationSummary ? (
              <p className="font-medium text-foreground/80 wrap-break-word">
                {citationSummary}
              </p>
            ) : null}
            <p>
              {t("assessmentRuleCount")}: {rule.assessmentRuleCount}
            </p>
            {rule.lastResultRevision ? (
              <p>{t("revision")} {rule.lastResultRevision}</p>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 md:justify-end">
            <StatusBadge
              tone={LEGAL_RULE_PREPARATION_TONES[rule.state]}
              label={t(`state_${rule.state}`)}
            />
          </div>
        </div>

        {rule.ineligibleReason ? (
          <p className="text-sm text-destructive wrap-break-word">
            {t(`reason_${rule.ineligibleReason}`)}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="outline" size="sm" onClick={() => onEdit(rule)}>
            {t("editRule")}
          </Button>
          {rule.lastResultId ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onInspect(rule.id)}
            >
              {t("viewResult")}
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}
