"use client";

import type { LegalRuleActivationPreview } from "@lcsp/contracts/legal-rule-catalog";
import type { MessageKey } from "@lcsp/i18n";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { resolveAppMessage } from "@/lib/i18n";
import { shouldShowZeroOverlapNote } from "../../utils/rule-set-diff-state";
import { ActivationRemovalWarning } from "./activation-removal-warning";
import { RuleSetDiffSummary } from "../molecules/rule-set-diff-summary";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Show an Admin, inside a publication confirmation, what publishing would change versus the ACTIVE Rule Set, and collect the acknowledgement when rules would be removed.
 *
 * Business rules:
 * - Counts and removed rules come from the server preview unchanged; nothing is calculated in the browser.
 * - While the preview loads or after it failed, an explanatory state replaces the comparison and the caller keeps Confirm closed.
 * - The acknowledgement box appears only when the preview requires it; the caller owns the acknowledged state.
 * - When ACTIVE exists but no rule identifier is shared with the publication (typically a different catalog), a note explains why every ACTIVE rule shows as removed.
 *
 * Execution flow:
 * 1. Render the loading text while the preview is pending.
 * 2. Render an error alert when the preview failed.
 * 3. Otherwise render the comparison summary, the zero-overlap note when the publication shares no rule identity with ACTIVE, and the removal warning.
 *
 * Failure cases:
 * - A failed preview is shown as an alert; the Admin reopens the review to retry.
 *
 * Side effects:
 * - None locally; acknowledgement changes are delegated to the caller.
 */
export function ActivationChangePreview({
  isPending,
  isError,
  data,
  acknowledged,
  onAcknowledgedChange,
}: {
  isPending: boolean;
  isError: boolean;
  data: LegalRuleActivationPreview | undefined;
  acknowledged: boolean;
  onAcknowledgedChange: (acknowledged: boolean) => void;
}) {
  if (isError) {
    return (
      <Alert variant="destructive" data-testid="activation-preview-error">
        <AlertDescription>
          {t("pages.complianceRuleSets.diff.previewError")}
        </AlertDescription>
      </Alert>
    );
  }
  if (isPending || !data) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="activation-preview-loading"
      >
        {t("pages.complianceRuleSets.diff.previewLoading")}
      </p>
    );
  }
  return (
    <div className="space-y-3" data-testid="activation-change-preview">
      <RuleSetDiffSummary
        added={data.diff.added}
        removed={data.diff.removed}
        changed={data.diff.changed}
        unchanged={data.diff.unchanged}
      />
      {shouldShowZeroOverlapNote(data.diff) ? (
        <Alert data-testid="diff-zero-overlap">
          <AlertDescription>
            {t("pages.complianceRuleSets.diff.zeroOverlapNote")}
          </AlertDescription>
        </Alert>
      ) : null}
      <ActivationRemovalWarning
        preview={data}
        acknowledged={acknowledged}
        onAcknowledgedChange={onAcknowledgedChange}
      />
    </div>
  );
}
