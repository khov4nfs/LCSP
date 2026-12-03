"use client";

import type { MessageKey } from "@lcsp/i18n";
import { Button } from "@/components/ui/button";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { ActivationBaselineActionProps } from "../../types/rule-set-diff";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Offer the Admin a one-click way to start an activation selection from the rules the ACTIVE Rule Set already contains, and tell them how much of it could be carried over.
 *
 * Business rules:
 * - The notice reports selected and skipped counts when something was carried over.
 * - When nothing was carried over it distinguishes an ACTIVE Rule Set with no selected-result history (nothing was even offered) from one whose results all need review or preparation (skipped items exist), because those need different Admin actions.
 * - The action only asks the parent to build a selection; it never publishes.
 *
 * Execution flow:
 * 1. Render the action button, disabled while a request is running or the workflow is busy.
 * 2. Render the outcome notice once an attempt has completed.
 *
 * Failure cases:
 * - None here; request failures are surfaced by the workflow's existing error alert.
 *
 * Side effects:
 * - Pure presentation; invokes onStart only when the Admin clicks.
 */
export function ActivationBaselineAction({
  disabled,
  notice,
  onStart,
}: ActivationBaselineActionProps) {
  return (
    <>
      <Button
        variant="outline"
        data-testid="activation-start-from-active"
        disabled={disabled}
        onClick={onStart}
      >
        {t("pages.complianceRuleSets.diff.baselineAction")}
      </Button>
      {notice ? (
        <p
          className="w-full text-sm text-muted-foreground"
          role="status"
          data-testid="activation-baseline-notice"
        >
          {notice.selected > 0
            ? formatAppMessage("pages.complianceRuleSets.diff.baselineApplied", {
                selected: notice.selected,
                skipped: notice.skipped,
              })
            : notice.skipped > 0
              ? t("pages.complianceRuleSets.diff.baselineNoneCarried")
              : t("pages.complianceRuleSets.diff.baselineUnavailable")}
        </p>
      ) : null}
    </>
  );
}
