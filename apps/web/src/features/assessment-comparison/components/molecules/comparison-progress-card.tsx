import type { AssessmentComparison } from "@lcsp/contracts/assessment-domain";
import { formatReassessmentDay } from "@/features/assessment-reassessment/utils/reassessment-copy";
import type { ComparisonPresentation } from "../../types/comparison.types";
import { percentOf } from "../../utils/comparison-view";

interface ProgressProps extends ComparisonPresentation {
  label: string;
  side: AssessmentComparison["base"];
  counts: AssessmentComparison["summary"]["base"];
  total: number;
}

// Both report cards use the same denominator. Flex weights keep stacked segments exact before display rounding.
export function ComparisonProgressCard({
  label,
  side,
  counts,
  total,
  locale,
  copy,
}: ProgressProps) {
  return (
    <article className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <h3 className="wrap-break-word text-base font-semibold">
            {side.name}
          </h3>
          <time
            className="text-sm text-muted-foreground"
            dateTime={side.createdAt}
          >
            {formatReassessmentDay(locale, side.createdAt)}
          </time>
        </div>
        {total > 0 ? (
          <div className="text-end">
            <div className="text-3xl font-semibold tabular-nums">
              {new Intl.NumberFormat(locale, { style: "percent" }).format(
                percentOf(counts.compliant, total) / 100,
              )}
            </div>
            <div className="text-sm text-muted-foreground">
              {copy("assessment.comparison.compliantOf", {
                compliant: counts.compliant,
                total,
              })}
            </div>
          </div>
        ) : null}
      </div>
      {total > 0 ? (
        <div
          className="flex h-2 overflow-hidden rounded-full bg-muted"
          role="img"
          aria-label={copy("assessment.comparison.progressBar", {
            compliant: counts.compliant,
            nonCompliant: counts.nonCompliant,
            other: counts.insufficientEvidence,
          })}
        >
          <span
            className="bg-status-success"
            style={{ flexGrow: counts.compliant }}
          />
          <span
            className="bg-status-danger"
            style={{ flexGrow: counts.nonCompliant }}
          />
          <span
            className="bg-status-warning"
            style={{ flexGrow: counts.insufficientEvidence }}
          />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {copy("assessment.comparison.ruleSet", {
            version: side.ruleSetVersion,
          })}
        </span>
        <span className="font-mono">
          {copy("assessment.comparison.commit", {
            commit: side.repositoryCommit.slice(0, 12),
          })}
        </span>
      </div>
    </article>
  );
}
