import { InfoIcon, RotateCcwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";

/**
 * Business purpose: Render the Selected-Rule Audit `Selection overview` banner of Figma frames 76 and 95 (`1692:4830`, `1726:12744`) so the customer always sees how many rules are chosen before starting an audit.
 * Business rules:
 * - Zero selected rules shows the "select requirements" guidance and keeps `Clear selection` disabled; no default selection is invented.
 * - The banner only reports and clears the selection; starting the audit is owned by the page header action.
 * - The count wording makes no applicability or compliance claim; the hint only reports how many chosen rules were previously non-compliant.
 * Execution flow:
 * 1. Render the selected/total count with the empty or selected hint (plus an optional group summary).
 * 2. Render optional failed-only re-run, `Review discovery` (when wired) and `Clear selection`.
 * Failure cases:
 * - `disabled` or an empty selection disables `Clear selection`; nothing else can fail here.
 * Side effects:
 * - Invokes `onClearSelection`, `onReviewDiscovery`, and `onRetryFailed`; no persistence.
 */
export function RuleSelectionToolbar({
  selectedCount,
  totalCount,
  groupSummary,
  nonCompliantSelectedCount = 0,
  failedCount = 0,
  retryingFailed = false,
  disabled = false,
  readOnly = false,
  onClearSelection,
  onReviewDiscovery,
  onRetryFailed,
}: {
  selectedCount: number;
  totalCount: number;
  groupSummary?: string;
  /** Selected rules whose previous result is non-compliant; reported as a re-evaluation hint (Figma 76). */
  nonCompliantSelectedCount?: number;
  /** Number of rules currently in FAILED or INTERRUPTED progress eligible for failed-only re-run. */
  failedCount?: number;
  retryingFailed?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  onClearSelection: () => void;
  onReviewDiscovery?: () => void;
  onRetryFailed?: () => void;
}) {
  const countLabel = resolveAppMessage(
    "pages.assessmentWorkspace.selectedAudit.selectionOverview",
  )
    .replace("{selected}", selectedCount.toLocaleString(appLocale))
    .replace("{total}", totalCount.toLocaleString(appLocale));
  const hint =
    selectedCount === 0
      ? resolveAppMessage(
          "pages.assessmentWorkspace.selectedAudit.noneSelected",
        )
      : nonCompliantSelectedCount > 0
        ? resolveAppMessage(
            "pages.assessmentWorkspace.selectedAudit.nonCompliantSelectedHint",
          ).replace(
            "{count}",
            nonCompliantSelectedCount.toLocaleString(appLocale),
          )
        : resolveAppMessage(
            "pages.assessmentWorkspace.selectedAudit.selectedHint",
          );

  return (
    <section
      aria-label={resolveAppMessage(
        "pages.assessmentWorkspace.selectedAudit.title",
      )}
      data-slot="rule-selection-overview"
      className="relative flex flex-col justify-between gap-4 overflow-hidden rounded-2xl bg-linear-to-r from-bento-from to-bento-to px-5 py-4 text-bento-foreground shadow-sm sm:flex-row sm:items-center"
    >
      <span
        aria-hidden="true"
        className="absolute top-3.5 left-0 h-10 w-1 rounded-r-xs bg-status-info"
      />
      <div className="min-w-0 space-y-1 pl-2">
        <p
          role="status"
          className="text-2xl leading-tight font-semibold text-bento-heading"
        >
          {countLabel}
        </p>
        {/* An active run shows its saved count without draft instructions. */}
        {!readOnly ? (
          <p className="text-sm text-bento-muted">
            {groupSummary ? `${hint} · ${groupSummary}` : hint}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {/* Why: Expose a direct failed-only re-run action in rule selection so users can restore failed rules without manually picking them or re-running completed rules. */}
        {!readOnly && failedCount > 0 && onRetryFailed ? (
          <Button
            type="button"
            variant="outline"
            disabled={disabled || retryingFailed}
            onClick={onRetryFailed}
            className="bg-card text-foreground"
          >
            <RotateCcwIcon aria-hidden="true" />
            {resolveAppMessage(
              "pages.assessmentConversation.ruleAudit.retryFailedRules",
            )}
          </Button>
        ) : null}
        {onReviewDiscovery ? (
          <Button
            type="button"
            variant="outline"
            onClick={onReviewDiscovery}
            aria-haspopup="dialog"
            className="bg-card text-foreground"
          >
            <InfoIcon aria-hidden="true" />
            {resolveAppMessage(
              "pages.assessmentConversation.ruleAudit.discovery.reviewDiscovery",
            )}
          </Button>
        ) : null}
        {!readOnly ? (
          <Button
            type="button"
            variant="outline"
            disabled={disabled || selectedCount === 0}
            onClick={onClearSelection}
            className="bg-card text-foreground"
          >
            {resolveAppMessage(
              "pages.assessmentWorkspace.selectedAudit.clearSelection",
            )}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
