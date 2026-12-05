"use client";

import { useId, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { MessageKey } from "@lcsp/i18n";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingText } from "@/components/atoms/loading-text";
import { Skeleton } from "@/components/ui/skeleton";
import { useRuleSetDiff } from "@/lib/api/rule-set-diff-queries";
import { resolveAppMessage } from "@/lib/i18n";
import type { RuleSetDiffSectionProps } from "../../types/rule-set-diff";
import { RuleSetDiffPanel } from "./rule-set-diff-panel";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an Admin compare a stored Rule Set with the version it replaced, on demand, without making every visit to the result page pay for the comparison.
 *
 * Business rules:
 * - The comparison is collapsed by default and nothing is requested until the Admin opens it, unless the page was opened with the compare flag.
 * - The server decides which version is the predecessor (and answers a "no earlier version" comparison for the first one); the browser only names the Rule Set.
 *
 * Execution flow:
 * 1. Start open or collapsed from `initialOpen` and render the toggle labelled with the compare action.
 * 2. While open, request the stored comparison for the Rule Set.
 * 3. Show the loading copy, then either the comparison panel or the error copy.
 *
 * Failure cases:
 * - A failed or invalid comparison request shows the error copy instead of the panel; the Admin can collapse and reopen to look again.
 *
 * Side effects:
 * - Local open/closed state and one read-only comparison request while open; nothing is persisted.
 */
export function RuleSetDiffSection({
  ruleSetVersionId,
  initialOpen,
}: RuleSetDiffSectionProps) {
  const [open, setOpen] = useState(initialOpen);
  const contentId = useId();
  const diff = useRuleSetDiff(ruleSetVersionId, open);

  return (
    <section
      className="flex min-w-0 flex-col gap-3"
      data-testid="rule-set-diff-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {t("pages.complianceRuleSets.diff.title")}
        </h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => setOpen((current) => !current)}
        >
          {t("pages.complianceRuleSets.diff.compareAction")}
          <ChevronDownIcon
            aria-hidden="true"
            className={open ? "rotate-180" : undefined}
          />
        </Button>
      </div>
      <div id={contentId} hidden={!open}>
        {!open ? null : diff.isError ? (
          <Alert variant="destructive">
            <AlertDescription>
              {t("pages.complianceRuleSets.diff.error")}
            </AlertDescription>
          </Alert>
        ) : diff.data ? (
          <RuleSetDiffPanel diff={diff.data} />
        ) : (
          <div className="flex flex-col gap-2" role="status">
            <Skeleton className="h-6 w-48" />
            <span className="text-sm text-muted-foreground">
              <LoadingText text={t("pages.complianceRuleSets.diff.loading")} />
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
