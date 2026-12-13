import type { AssessmentComparison } from "@lcsp/contracts/assessment-domain";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ComparisonCopy } from "../../types/comparison.types";

// The summary shows all six outcomes even when their count is zero.
export function ComparisonSummaryStrip({
  summary,
  copy,
}: {
  summary: AssessmentComparison["summary"];
  copy: ComparisonCopy;
}) {
  const metrics = [
    [
      copy("assessment.comparison.improved"),
      summary.improved > 0 ? "+" + summary.improved : summary.improved,
      "text-status-success",
    ],
    [
      copy("assessment.comparison.regressed"),
      summary.regressed,
      "text-status-danger",
    ],
    [
      copy("assessment.comparison.issueRemains"),
      summary.issueRemains,
      "text-status-warning",
    ],
    [copy("assessment.comparison.newRules"), summary.newRules, ""],
    [copy("assessment.comparison.removedRules"), summary.removedRules, ""],
    [copy("assessment.comparison.notComparable"), summary.notComparable, ""],
  ] as const;
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {metrics.map(([label, value, tone]) => (
        <Card key={label} size="sm" className="gap-1 px-3">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className={cn("text-lg font-semibold tabular-nums", tone)}>
            {value}
          </dd>
        </Card>
      ))}
    </dl>
  );
}
