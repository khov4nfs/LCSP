import {
  RULE_COMPARISON_VERDICTS,
  type RuleComparisonVerdict,
} from "@lcsp/contracts/assessment-domain";
import { revealHiddenText } from "@lcsp/contracts/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAssessmentReportQuery } from "@/lib/api/assessment-domain-queries";
import { useComparisonDecisionDetailQuery } from "@/lib/api/assessment-comparison-queries";
import { COMPARISON_VERDICT_TONES } from "../../config/comparison.config";
import type {
  ComparisonCopy,
  ComparisonReportPair,
} from "../../types/comparison.types";
import {
  findComparisonReportRule,
  projectComparisonReportDetail,
} from "../../utils/comparison-report-rule";

/**
 * Business purpose: Resolve one comparison side from the exact accepted decision or published report used by its verdict.
 * Business rules:
 * - Use the pinned assessment and rule for both sources. A side without a recorded verdict cannot fetch details.
 * Execution flow:
 * 1. Select the eligible pin and start its query.
 * 2. Confirm that the response belongs to this side and rule.
 * 3. Return the detail or a localized status for the aligned results.
 * Failure cases:
 * - Missing, stale and invalid pins show an unavailable status without substituting another result.
 * Side effects:
 * - Reads through the existing authenticated queries.
 */
export function useComparisonRuleVersion(
  side: ComparisonReportPair["base"],
  ruleId: string | null,
  decisionId: string | undefined,
  verdict: RuleComparisonVerdict | null,
) {
  const hasVerdict =
    !!ruleId && !!verdict && verdict !== RULE_COMPARISON_VERDICTS.NOT_RUN;
  const artifactId = hasVerdict ? side.reportArtifactId : null;
  const liveDecisionId = hasVerdict && !artifactId ? decisionId : undefined;
  const report = useAssessmentReportQuery(side.assessmentId, artifactId);
  const live = useComparisonDecisionDetailQuery(
    side.assessmentId,
    liveDecisionId,
  );
  const query = artifactId ? report : live;
  const reportRule =
    artifactId && ruleId && report.data && !report.isError
      ? findComparisonReportRule(
          report.data,
          side.assessmentId,
          artifactId,
          ruleId,
        )
      : null;
  const liveDetail = live.data;
  const detail = reportRule
    ? projectComparisonReportDetail(reportRule)
    : liveDetail &&
        !live.isError &&
        liveDetail.decisionId === liveDecisionId &&
        liveDetail.assessmentId === side.assessmentId &&
        liveDetail.assessmentRuleId === ruleId
      ? liveDetail
      : null;
  const status = !ruleId
    ? "noCounterpart"
    : !hasVerdict
      ? "noDecision"
      : !artifactId && !liveDecisionId
        ? "unpublished"
        : query.isPending
          ? "loading"
          : query.isError
            ? liveDecisionId
              ? "liveLoadError"
              : "loadError"
            : "unavailable";
  return { detail, status, query, side, verdict } as const;
}

// Render the source name and canonical verdict once above the shared rows.
export function ComparisonRuleVersionHeader({
  version,
  label,
  copy,
}: {
  version: ReturnType<typeof useComparisonRuleVersion>;
  label: string;
  copy: ComparisonCopy;
}) {
  const { side, verdict } = version;
  return (
    <div className="space-y-1.5">
      <h4 className="font-semibold">{label}</h4>
      <p className="wrap-break-word text-sm text-muted-foreground">
        {revealHiddenText(side.name)}
      </p>
      {verdict ? (
        <Badge variant="outline" className={COMPARISON_VERDICT_TONES[verdict]}>
          {copy(`assessment.comparison.verdict.${verdict}`)}
        </Badge>
      ) : null}
    </div>
  );
}

// Show missing or retryable sources in the rationale row so the other version keeps its alignment.
export function ComparisonRuleVersionStatus({
  version,
  copy,
}: {
  version: ReturnType<typeof useComparisonRuleVersion>;
  copy: ComparisonCopy;
}) {
  const { status, query } = version;
  return (
    <div
      role={
        status === "loading" ? "status" : query.isError ? "alert" : undefined
      }
      className="space-y-2 text-muted-foreground"
    >
      <p>{copy(`assessment.comparison.ruleDetails.${status}`)}</p>
      {query.isError ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => void query.refetch()}
        >
          {copy("assessment.comparison.retry")}
        </Button>
      ) : null}
    </div>
  );
}
