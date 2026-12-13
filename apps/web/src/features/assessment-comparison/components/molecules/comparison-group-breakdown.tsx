import {
  RULE_TRANSITIONS as T,
  RULE_CATALOG_GROUP_DEFINITIONS,
  type RuleCatalogGroupId,
  type RuleComparison,
} from "@lcsp/contracts/assessment-domain";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ComparisonPresentation } from "../../types/comparison.types";
import { groupRulesByMainGroup } from "../../utils/comparison-view";

// The two change bars share the same scale within each group and have a textual count.
export function ComparisonGroupBreakdown({
  rules,
  copy,
  locale,
}: ComparisonPresentation & {
  rules: RuleComparison[];
}) {
  const groups = groupRulesByMainGroup(rules);
  if (!groups.length) return null;
  return (
    <section aria-labelledby="comparison-groups">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 id="comparison-groups">
              {copy("assessment.comparison.groupHeading")}
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-3 md:grid-cols-2">
            {groups.map(({ group, counts, total }) => {
              const improved = counts[T.IMPROVED] ?? 0;
              const regressed = counts[T.REGRESSED] ?? 0;
              // Use the same published taxonomy names as the assessment tracking and admin rule-set views.
              const definition =
                group && Object.hasOwn(RULE_CATALOG_GROUP_DEFINITIONS, group)
                  ? RULE_CATALOG_GROUP_DEFINITIONS[group as RuleCatalogGroupId]
                  : null;
              const label = definition
                ? definition[locale === "vi" ? "nameVi" : "nameEn"]
                : (group ?? copy("assessment.comparison.ungrouped"));
              return (
                <li
                  key={group ?? ""}
                  className="min-w-0 space-y-1.5 rounded-md border border-border p-3"
                >
                  <h3 className="wrap-break-word text-sm font-medium">
                    {label}
                  </h3>
                  <div
                    className="flex h-1.5 overflow-hidden rounded-full bg-muted"
                    aria-hidden="true"
                  >
                    <span
                      className="bg-status-success"
                      style={{ flexGrow: improved }}
                    />
                    <span
                      className="bg-status-danger"
                      style={{ flexGrow: regressed }}
                    />
                    <span style={{ flexGrow: total - improved - regressed }} />
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs text-muted-foreground tabular-nums">
                    <span>
                      {copy("assessment.comparison.improved")} {improved}
                    </span>
                    <span>
                      {copy("assessment.comparison.regressed")} {regressed}
                    </span>
                    <span>
                      {copy("assessment.comparison.notComparable")}{" "}
                      {counts[T.NOT_COMPARABLE] ?? 0}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
    </section>
  );
}
