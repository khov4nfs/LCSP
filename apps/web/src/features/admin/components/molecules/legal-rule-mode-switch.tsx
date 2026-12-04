"use client";

import { Button } from "@/components/ui/button";
import {
  LEGAL_RULE_WORKFLOW_MODES,
  LEGAL_RULE_WORKFLOW_MODE_CONFIG,
} from "../../config/legal-rule-catalog.config";
import type { LegalRuleModeSwitchProps } from "../../types/legal-rule-catalog.types";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";

/**
 * Business purpose: Let the Admin state explicitly whether the catalog list is used to prepare rules or to activate prepared results.
 *
 * Business rules:
 * - Exactly one mode is active; the parent maps the mode to the existing server filter so eligibility is never decided here.
 * - Switching modes never drops checked rules, because preparation and activation keep independent selections.
 *
 * Execution flow:
 * 1. Render one pressed-state button per workflow mode.
 * 2. Report the chosen mode to the parent.
 *
 * Failure cases:
 * - Selecting the already active mode is ignored; the whole control is disabled while a selection request is running.
 *
 * Side effects:
 * - Read-only presentation; it reports the choice through `onChange`.
 */
export function LegalRuleModeSwitch({
  mode,
  disabled,
  onChange,
}: LegalRuleModeSwitchProps) {
  return (
    <div
      role="group"
      aria-label={t("workflowMode")}
      className="inline-flex w-full max-w-full gap-1 rounded-lg bg-muted p-1 sm:w-fit"
    >
      {Object.values(LEGAL_RULE_WORKFLOW_MODES).map((value) => (
        <Button
          key={value}
          size="sm"
          variant={mode === value ? "default" : "ghost"}
          aria-pressed={mode === value}
          className="min-w-0 flex-1 sm:flex-none"
          disabled={disabled}
          onClick={() => {
            if (mode !== value) onChange(value);
          }}
        >
          {t(LEGAL_RULE_WORKFLOW_MODE_CONFIG[value].heading)}
        </Button>
      ))}
    </div>
  );
}
