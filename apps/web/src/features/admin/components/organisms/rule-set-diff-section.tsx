"use client";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingText } from "@/components/atoms/loading-text";
import { Skeleton } from "@/components/ui/skeleton";
import { useRuleSetDiff } from "@/lib/api/rule-set-diff-queries";
import { resolveAppMessage } from "@/lib/i18n";
import type { RuleSetDiffSectionProps } from "../../types/rule-set-diff";
import { RuleSetDiffPanel } from "./rule-set-diff-panel";

/**
 * Business purpose: Let an Admin compare a stored Rule Set with the version it replaced, on demand, without making every visit to the result page pay for the comparison.
 *
 * Business rules:
 * - The comparison is fetched when its tab is selected, including visits with an explicit comparison link.
 * - The server decides which version is the predecessor (and answers a "no earlier version" comparison for the first one); the browser only names the Rule Set.
 *
 * Execution flow:
 * 1. Enable the comparison query only when its parent tab is selected.
 * 2. Preserve any loaded comparison and its filters when switching tabs.
 * 3. Show the loading copy, then either the comparison panel or the error copy.
 *
 * Failure cases:
 * - A failed or invalid comparison request shows the error copy instead of the panel; the Admin can retry from the comparison tab.
 *
 * Side effects:
 * - Read-only query and cache subscription; nothing is persisted.
 */
export function RuleSetDiffSection({
  ruleSetVersionId,
  active,
}: RuleSetDiffSectionProps) {
  const diff = useRuleSetDiff(ruleSetVersionId, active);
  // Skip initial hidden work; keep loaded filters in the mounted panel across tab switches.
  if (!active && !diff.data) return null;

  return (
    <section className="min-w-0" data-testid="rule-set-diff-section">
      {diff.isError && !diff.data ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {resolveAppMessage("pages.complianceRuleSets.diff.error")}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void diff.refetch()}
            >
              {resolveAppMessage("pages.complianceRuleSets.result.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : diff.data ? (
        <RuleSetDiffPanel diff={diff.data} />
      ) : (
        <div className="flex flex-col gap-2" role="status">
          <Skeleton className="h-6 w-48" />
          <span className="text-sm text-muted-foreground">
            <LoadingText
              text={resolveAppMessage("pages.complianceRuleSets.diff.loading")}
            />
          </span>
        </div>
      )}
    </section>
  );
}
