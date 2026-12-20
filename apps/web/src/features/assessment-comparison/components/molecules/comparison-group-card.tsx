import type {
  ComparisonCopy,
  ComparisonLineageGroup,
  ComparisonRuleSelection,
} from "../../types/comparison.types";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ComparisonRuleChoice } from "./comparison-rule-choice";

// A split/merge or unresolved replacement shows each side separately without presenting a verdict pair.
export function ComparisonGroupCard({
  group,
  copy,
  ...selection
}: {
  group: ComparisonLineageGroup;
  copy: ComparisonCopy;
} & ComparisonRuleSelection) {
  const first = group.rules[0];
  if (!first) return null;
  const base = group.rules.filter((rule) => rule.previousRuleId !== null);
  const target = group.rules.filter((rule) => rule.currentRuleId !== null);
  return (
    <li>
      <Card size="sm" className="ring-status-warning/40">
        <CardHeader>
          <CardTitle>
            <h3>
              {copy(
                `assessment.comparison.relationship.${first.lineageRelationship}`,
              )}
            </h3>
          </CardTitle>
          {first.notComparableReason ? (
            <CardDescription>
              {copy(
                `assessment.comparison.reason.${first.notComparableReason}`,
              )}
            </CardDescription>
          ) : null}
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div>
            <h4 className="text-xs font-semibold">
              {copy("assessment.comparison.previousLabel")}
            </h4>
            <ul className="mt-1 space-y-1 text-sm">
              {base.map((rule) => (
                <li className="wrap-break-word" key={rule.previousRuleId}>
                  {/* Each member opens its own detail without implying a paired verdict. */}
                  <ComparisonRuleChoice rule={rule} {...selection} />
                  {rule.previousVerdict ? (
                    <>
                      {" "}
                      ·{" "}
                      {copy(
                        `assessment.comparison.verdict.${rule.previousVerdict}`,
                      )}
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h4 className="text-xs font-semibold">
              {copy("assessment.comparison.currentLabel")}
            </h4>
            <ul className="mt-1 space-y-1 text-sm">
              {target.map((rule) => (
                <li className="wrap-break-word" key={rule.currentRuleId}>
                  <ComparisonRuleChoice rule={rule} {...selection} />
                  {rule.currentVerdict ? (
                    <>
                      {" "}
                      ·{" "}
                      {copy(
                        `assessment.comparison.verdict.${rule.currentVerdict}`,
                      )}
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </CardContent>
      </Card>
    </li>
  );
}
