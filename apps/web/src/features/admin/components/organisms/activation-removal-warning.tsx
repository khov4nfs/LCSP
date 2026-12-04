"use client";

import { useId } from "react";
import type { MessageKey } from "@lcsp/i18n";
import { RULE_SET_DIFF_CHANGE_KINDS } from "@lcsp/contracts/compliance-rule-set";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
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
      className="flex flex-col gap-3"
      data-testid="activation-removal-warning"
    >
      <Alert variant="destructive">
        <AlertTitle>
          {t("pages.complianceRuleSets.diff.removalTitle")}
        </AlertTitle>
        <AlertDescription>
          {formatAppMessage("pages.complianceRuleSets.diff.removalDescription", {
            count: preview.removedCount,
          })}
        </AlertDescription>
      </Alert>
      {removedEntries.length > 0 ? (
        // Scrollable rather than truncated so no removed rule is hidden from the Admin.
        <ul className="max-h-48 list-disc overflow-y-auto pl-5 text-sm">
          {removedEntries.map((entry) => (
            <li key={entry.assessmentRuleId}>{entry.concept}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-2">
        <Checkbox
          id={checkboxId}
          checked={acknowledged}
          onCheckedChange={(checked) => onAcknowledgedChange(checked === true)}
          data-testid="activation-ack-removals"
        />
        <Label htmlFor={checkboxId}>
          {t("pages.complianceRuleSets.diff.acknowledgeLabel")}
        </Label>
      </div>
    </div>
  );
}
