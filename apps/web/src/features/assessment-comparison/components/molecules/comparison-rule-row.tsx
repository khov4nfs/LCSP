import type { RuleComparison } from "@lcsp/contracts/assessment-domain";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  COMPARISON_TRANSITION_TONES,
  COMPARISON_VERDICT_TONES,
} from "../../config/comparison.config";
import type {
  ComparisonCopy,
  ComparisonRuleSelection,
} from "../../types/comparison.types";
import { ComparisonRuleChoice } from "./comparison-rule-choice";
import { verdictChanged } from "../../utils/comparison-view";

// Applicability is shown independently so it cannot be mistaken for a compliance improvement.
export function ComparisonRuleRow({
  rule,
  copy,
  ...selection
}: {
  rule: RuleComparison;
  copy: ComparisonCopy;
} & ComparisonRuleSelection) {
  return (
    <li>
      <Card size="sm">
        <CardHeader className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="min-w-0 wrap-break-word">
            {/* The rule name opens its exact before/after pair, including one-sided rows. */}
            <h3>
              <ComparisonRuleChoice rule={rule} {...selection} />
            </h3>
          </CardTitle>
          {verdictChanged(rule) !== null ? (
            <Badge
              variant="outline"
              className={COMPARISON_TRANSITION_TONES.UNCHANGED}
            >
              {copy(
                verdictChanged(rule)
                  ? "assessment.comparison.verdictChanged"
                  : "assessment.comparison.verdictUnchanged",
              )}
            </Badge>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-2">
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            {rule.previousVerdict ? (
              <div className="flex flex-wrap items-center gap-2">
                <dt className="text-muted-foreground">
                  {copy("assessment.comparison.before")}
                </dt>
                <dd>
                  <Badge
                    variant="outline"
                    className={COMPARISON_VERDICT_TONES[rule.previousVerdict]}
                  >
                    {copy(
                      `assessment.comparison.verdict.${rule.previousVerdict}`,
                    )}
                  </Badge>
                </dd>
              </div>
            ) : null}
            {rule.currentVerdict ? (
              <div className="flex flex-wrap items-center gap-2">
                <dt className="text-muted-foreground">
                  {copy("assessment.comparison.after")}
                </dt>
                <dd>
                  <Badge
                    variant="outline"
                    className={COMPARISON_VERDICT_TONES[rule.currentVerdict]}
                  >
                    {copy(
                      `assessment.comparison.verdict.${rule.currentVerdict}`,
                    )}
                  </Badge>
                </dd>
              </div>
            ) : null}
          </dl>
          {rule.detail ? (
            <p className="text-sm">
              {copy(`assessment.comparison.detail.${rule.detail}`)}
            </p>
          ) : null}
          {rule.applicabilityChange && rule.currentVerdict ? (
            <p className="text-sm">
              {copy(
                `assessment.comparison.applicability.${rule.applicabilityChange}`,
              )}{" "}
              · {copy(`assessment.comparison.verdict.${rule.currentVerdict}`)}
            </p>
          ) : rule.notComparableReason ? (
            <p className="text-sm text-muted-foreground">
              {copy(`assessment.comparison.reason.${rule.notComparableReason}`)}
            </p>
          ) : null}
          {rule.changeSignals.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {rule.changeSignals.map((signal) => (
                <li key={signal}>
                  <Badge variant="secondary">
                    {copy(`assessment.comparison.signal.${signal}`)}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
        </CardContent>
      </Card>
    </li>
  );
}
