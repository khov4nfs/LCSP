import { ArrowRight } from "lucide-react";
import {
  RULE_COMPARISON_VERDICTS,
  type RuleComparison,
  type RuleComparisonVerdict,
} from "@lcsp/contracts/assessment-domain";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { COMPARISON_VERDICT_TONES } from "../../config/comparison.config";
import type {
  ComparisonCopy,
  ComparisonRuleSelection,
} from "../../types/comparison.types";
import { ComparisonRuleChoice } from "./comparison-rule-choice";

/**
 * Business purpose: Summarize the selected rule's verdicts in the comparison sidebar.
 * Business rules:
 * - A version with a corresponding rule but no accepted verdict is unevaluated.
 * - A version without a corresponding rule shows an absent-rule badge.
 * Execution flow:
 * 1. Resolve each version's displayed outcome from its verdict and rule identity.
 * 2. Render equal outcomes once or show distinct outcomes in previous-to-current order.
 * Failure cases:
 * - Missing decisions and missing rules have separate fallbacks so neither implies a compliance verdict.
 * Side effects:
 * - Renders recorded data and opens the selected detail through the existing callback.
 */
export function ComparisonRuleRow({
  rule,
  copy,
  ...selection
}: {
  rule: RuleComparison;
  copy: ComparisonCopy;
} & ComparisonRuleSelection) {
  // A missing counterpart is distinct from a rule with no accepted verdict.
  const previous =
    rule.previousVerdict ??
    (rule.previousRuleId ? RULE_COMPARISON_VERDICTS.NOT_RUN : null);
  const current =
    rule.currentVerdict ??
    (rule.currentRuleId ? RULE_COMPARISON_VERDICTS.NOT_RUN : null);
  const renderBadge = (verdict: RuleComparisonVerdict | null) => (
    <Badge
      variant="outline"
      className={
        COMPARISON_VERDICT_TONES[verdict ?? RULE_COMPARISON_VERDICTS.NOT_RUN]
      }
    >
      {verdict
        ? copy(`assessment.comparison.verdict.${verdict}`)
        : copy("assessment.comparison.ruleDetails.noCounterpartBadge")}
    </Badge>
  );

  return (
    <li>
      <Card size="sm">
        <CardHeader>
          <CardTitle className="min-w-0 wrap-break-word">
            {/* The rule name opens its exact before/after pair, including one-sided rows. */}
            <h3>
              <ComparisonRuleChoice rule={rule} {...selection} />
            </h3>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2">
          {renderBadge(previous)}
          {previous !== current ? (
            <>
              <ArrowRight
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="sr-only">?</span>
              {renderBadge(current)}
            </>
          ) : null}
        </CardContent>
      </Card>
    </li>
  );
}
