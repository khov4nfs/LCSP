import type {
  ComparisonCopy,
  ComparisonLineageGroup,
} from "../../types/comparison.types";

// A split/merge or unresolved replacement shows each side separately without presenting a verdict pair.
export function ComparisonGroupCard({
  group,
  copy,
}: {
  group: ComparisonLineageGroup;
  copy: ComparisonCopy;
}) {
  const first = group.rules[0];
  if (!first) return null;
  const base = group.rules.filter((rule) => rule.previousRuleId !== null);
  const target = group.rules.filter((rule) => rule.currentRuleId !== null);
  return (
    <li className="space-y-3 rounded-lg border border-status-warning/40 bg-card p-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">
          {copy(
            `assessment.comparison.relationship.${first.lineageRelationship}`,
          )}
        </h3>
        {first.notComparableReason ? (
          <p className="text-xs text-muted-foreground">
            {copy(`assessment.comparison.reason.${first.notComparableReason}`)}
          </p>
        ) : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <h4 className="text-xs font-semibold">
            {copy("assessment.comparison.previousLabel")}
          </h4>
          <ul className="mt-1 space-y-1 text-sm">
            {base.map((rule) => (
              <li className="wrap-break-word" key={rule.previousRuleId}>
                {rule.concept}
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
                {rule.concept}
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
      </div>
    </li>
  );
}
