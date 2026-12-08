"use client";

import { useId } from "react";
import type { MessageKey } from "@lcsp/i18n";
import { RULE_SET_DIFF_CHANGE_KINDS } from "@lcsp/contracts/compliance-rule-set";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { ActivationRemovalWarningProps } from "../../types/rule-set-diff";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Stop an Admin from publishing a Rule Set that silently drops rules currently ACTIVE, by naming the removals and requiring an explicit acknowledgement.
 *
 * Business rules:
 * - Shown only when the server preview says acknowledgement is required (at least one ACTIVE rule would be removed); otherwise nothing is rendered.
 * - The removed count and the listed rules come from the server preview, not from browser calculation.
 * - The checkbox only records intent; the server re-enforces the acknowledgement on publish.
 *
 * Execution flow:
 * 1. Render nothing when no acknowledgement is required.
 * 2. Render the destructive alert with the removal title, description carrying the removed count and the removed rule concepts.
 * 3. Render the acknowledgement checkbox bound to the caller's state and report each change upward.
 *
 * Failure cases:
 * - An unchecked box keeps the caller's Confirm gate closed; the component itself never blocks anything.
 *
 * Side effects:
 * - None locally; acknowledgement changes are delegated to the caller through onAcknowledgedChange.
 */
export function ActivationRemovalWarning({
  preview,
  acknowledged,
  onAcknowledgedChange,
}: ActivationRemovalWarningProps) {
  const checkboxId = useId();
  if (!preview.requiresAcknowledgement) return null;

  const removedEntries = preview.diff.entries.filter(
    (entry) => entry.kind === RULE_SET_DIFF_CHANGE_KINDS.REMOVED,
  );

  return (
    <div
      className="space-y-2.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
      data-testid="activation-removal-warning"
    >
      <div className="space-y-1">
        <p className="text-sm font-medium text-destructive">
          {t("pages.complianceRuleSets.diff.removalTitle")}
        </p>
        <p className="text-xs text-destructive/90">
          {formatAppMessage("pages.complianceRuleSets.diff.removalDescription", {
            count: preview.removedCount,
          })}
        </p>
      </div>
      {removedEntries.length > 0 ? (
        // Scrollable rather than truncated so no removed rule is hidden from the Admin.
        <ul className="max-h-36 list-disc space-y-1 overflow-y-auto rounded-md border border-destructive/20 bg-background/80 py-2 pr-3 pl-6 text-xs text-foreground">
          {removedEntries.map((entry) => (
            <li key={entry.assessmentRuleId}>{entry.concept}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-2 pt-0.5">
        <Checkbox
          id={checkboxId}
          checked={acknowledged}
          onCheckedChange={(checked) => onAcknowledgedChange(checked === true)}
          data-testid="activation-ack-removals"
        />
        <Label htmlFor={checkboxId} className="text-sm font-medium">
          {t("pages.complianceRuleSets.diff.acknowledgeLabel")}
        </Label>
      </div>
    </div>
  );
}
