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
 *
 * Execution flow:
 * 1. Render the mode-appropriate selection checkbox or omit when ineligible for activation.
 * 2. Display rule title, legal citation locator summary, preparation state `StatusBadge`, assessment rule count, description, and row actions (`Edit`, `View result`, `Scope Review`).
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
  onReviewScope,
}: {
  rule: LegalRuleListItem;
  selectingForActivation: boolean;
  selected: boolean;
  busy: boolean;
  onToggle: (rule: LegalRuleListItem) => void;
  onEdit: (rule: LegalRuleListItem) => void;
  onInspect: (ruleId: string) => void;
  onReviewScope: (ruleId: string) => void;
}) {
  const checkboxId = selectingForActivation
    ? `activate-${rule.id}`
    : `select-${rule.id}`;
  const canSelectForActivation =
    rule.state === STATES.PREPARED && rule.assessmentRuleCount > 0;
  const citationSummary = rule.citationLocatorRefs
    .slice(0, 2)
    .map((ref) => `${ref.documentId} · ${ref.locator}`)
    .join(", ");

  return (
    <li
      className="flex items-start gap-3 px-1 py-4"
      data-component="SelectableRuleRow"
      data-figma-node="1692:4819"
    >
      <div className="flex flex-col gap-3 pt-0.5">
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

      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor={checkboxId} className="font-semibold text-foreground">
            {getRuleDisplayTitle(rule)}
          </Label>
          <div className="flex flex-wrap items-center gap-2">
            {citationSummary ? (
              <span className="text-xs text-muted-foreground">
                {citationSummary}
              </span>
            ) : null}
            <StatusBadge
              tone={LEGAL_RULE_PREPARATION_TONES[rule.state]}
              label={t(`state_${rule.state}`)}
            />
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          {t("assessmentRuleCount")}: {rule.assessmentRuleCount}
        </p>

        <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground/90">
          {formatLegalProvisions(rule.description)}
        </p>

        {rule.ineligibleReason ? (
          <p className="text-sm text-destructive">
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
          <Button
            size="sm"
            variant="outline"
            onClick={() => onReviewScope(rule.id)}
          >
            {t("scopeAuthAction")}
          </Button>
        </div>
      </div>
    </li>
  );
}
