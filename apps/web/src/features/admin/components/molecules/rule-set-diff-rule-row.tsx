"use client";

import type { MessageKey } from "@lcsp/i18n";
import { StatusBadge } from "@/components/atoms/status-badge";
import { resolveAppMessage } from "@/lib/i18n";
import { DIFF_KIND_TONES } from "../../config/rule-set-diff";
import type { RuleSetDiffRuleRowProps } from "../../types/rule-set-diff";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Show one Assessment Rule difference so an Admin can see which rule was added, removed or changed.
 *
 * Business rules:
 * - The change kind drives the badge tone (added success, removed danger, changed warning).
 * - Content digests are integrity internals and are deliberately not displayed.
 *
 * Execution flow:
 * 1. Render the kind badge, the rule concept and the muted Assessment Rule id.
 *
 * Failure cases:
 * - None; an empty concept simply renders no concept text.
 *
 * Side effects:
 * - Pure presentation; no state or network access.
 */
export function RuleSetDiffRuleRow({ entry }: RuleSetDiffRuleRowProps) {
  return (
    <li
      className="flex flex-wrap items-center gap-3 py-2"
      data-testid="diff-rule-row"
    >
      <StatusBadge
        tone={DIFF_KIND_TONES[entry.kind]}
        label={t(`pages.complianceRuleSets.diff.kind.${entry.kind}`)}
      />
      <span className="text-sm font-medium">{entry.concept}</span>
      <span className="text-xs text-muted-foreground">
        {entry.assessmentRuleId}
      </span>
    </li>
  );
}
