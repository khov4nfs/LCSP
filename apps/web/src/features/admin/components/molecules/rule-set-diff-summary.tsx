"use client";

import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import type { RuleSetDiffSummaryProps } from "../../types/rule-set-diff";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Give an Admin the headline size of a Rule Set comparison (added, removed, changed, unchanged) before they read individual rules.
 *
 * Business rules:
 * - Counts come from the server diff unchanged; nothing is recomputed in the browser.
 * - Zero counts are shown as zero, never hidden.
 *
 * - Each term precedes its value in the document so assistive technology announces the label before the count; the count is still shown first visually.
 *
 * Execution flow:
 * 1. Render one labelled count per change category in a wrapping row, label first in the markup and reversed visually.
 *
 * Failure cases:
 * - None; every count is a non-negative integer by contract.
 *
 * Side effects:
 * - Pure presentation; no state or network access.
 */
export function RuleSetDiffSummary({
  added,
  removed,
  changed,
  unchanged,
}: RuleSetDiffSummaryProps) {
  const items = [
    { key: "added", label: t("pages.complianceRuleSets.diff.added"), count: added },
    { key: "removed", label: t("pages.complianceRuleSets.diff.removed"), count: removed },
    { key: "changed", label: t("pages.complianceRuleSets.diff.changed"), count: changed },
    { key: "unchanged", label: t("pages.complianceRuleSets.diff.unchanged"), count: unchanged },
  ];
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-2" data-testid="diff-summary">
      {items.map((item) => (
        <div
          key={item.key}
          className="flex flex-row-reverse items-baseline gap-2"
        >
          <dt className="text-sm text-muted-foreground">{item.label}</dt>
          <dd className="text-lg font-semibold tabular-nums">{item.count}</dd>
        </div>
      ))}
    </dl>
  );
}
