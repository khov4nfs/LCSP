import type {
  AssessmentComparison,
  RuleComparison,
} from "@lcsp/contracts/assessment-domain";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ComparisonCopy } from "../../types/comparison.types";
import { verdictChanged } from "../../utils/comparison-view";

// Count only paired recorded verdicts, preserving separate counts for newly added and removed rules.
export function ComparisonSummaryStrip({
  summary,
  rules,
  copy,
}: {
  summary: AssessmentComparison["summary"];
  rules: RuleComparison[];
  copy: ComparisonCopy;
}) {
  const metrics = [
    [
      copy("assessment.comparison.verdictChanged"),
      rules.filter((rule) => verdictChanged(rule) === true).length,
      "",
    ],
    [
      copy("assessment.comparison.verdictUnchanged"),
      rules.filter((rule) => verdictChanged(rule) === false).length,
      "",
    ],
    [copy("assessment.comparison.newRules"), summary.newRules, ""],
    [copy("assessment.comparison.removedRules"), summary.removedRules, ""],
  ] as const;
  return (
    <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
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
