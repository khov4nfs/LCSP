import {
  COMPARISON_SNAPSHOT_SOURCES,
  type AssessmentComparison,
} from "@lcsp/contracts/assessment-domain";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
    <article className="min-w-0">
      <Card className="h-full">
        <CardHeader className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium text-muted-foreground">{label}</p>
            <CardTitle className="wrap-break-word">
              <h3>{side.name}</h3>
            </CardTitle>
            <time
              className="block text-sm text-muted-foreground"
              dateTime={side.createdAt}
            >
              {formatReassessmentDay(locale, side.createdAt)}
            </time>
            <Badge
              variant={
                side.snapshotSource === COMPARISON_SNAPSHOT_SOURCES.LIVE_DECISIONS
                  ? "secondary"
                  : "outline"
              }
            >
              {copy(
                side.snapshotSource ===
                  COMPARISON_SNAPSHOT_SOURCES.LIVE_DECISIONS
                  ? "assessment.comparison.sourceLive"
                  : "assessment.comparison.sourceReport",
              )}
            </Badge>
          </div>
          {total > 0 ? (
            <div className="text-end">
              <div className="text-3xl font-semibold tabular-nums">
                {new Intl.NumberFormat(locale, { style: "percent" }).format(
                  percentOf(counts.compliant, total) / 100,
                )}
              </div>
              <CardDescription>
                {copy("assessment.comparison.compliantOf", {
                  compliant: counts.compliant,
                  total,
                })}
              </CardDescription>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-3">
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
        </CardContent>
      </Card>
    </article>
  );
}
