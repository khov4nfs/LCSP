import { RULE_DECISION_CRITERION_OUTCOMES } from "@lcsp/contracts/assessment";
import {
  RULE_COMPARISON_VERDICTS,
  type ComparisonDecisionDetail,
  type RuleComparisonVerdict,
} from "@lcsp/contracts/assessment-domain";
import { revealHiddenText } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";
import { useAppLocale } from "@/components/providers/locale-provider";
import { Badge } from "@/components/ui/badge";
import type { ComparisonCopy } from "../../types/comparison.types";

// Applicability and compliance have different outcomes and occupy different shared comparison rows.
export function ComparisonApplicabilityFindings({
  findings,
  copy,
}: {
  findings: ComparisonDecisionDetail["applicabilityFindings"];
  copy: ComparisonCopy;
}) {
  return (
    <ul className="space-y-2">
      {findings.map(({ finding, rationale }, index) => (
        <li key={index} className="space-y-1 rounded-md border p-2">
          <Badge variant="outline">
            {copy(
              `assessment.comparison.ruleDetails.applicabilityFinding.${finding}`,
            )}
          </Badge>
          <p className="wrap-break-word whitespace-pre-wrap">
            {revealHiddenText(rationale)}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function ComparisonCriterionResults({
  criteria,
  verdict,
  copy,
}: {
  criteria: ComparisonDecisionDetail["criteria"];
  verdict: RuleComparisonVerdict | null;
  copy: ComparisonCopy;
}) {
  const locale = useAppLocale();
  if (!criteria.length && verdict === RULE_COMPARISON_VERDICTS.NOT_APPLICABLE) {
    return (
      <p className="text-muted-foreground">
        {copy("assessment.comparison.ruleDetails.notScored")}
      </p>
    );
  }
  return (
    <ul className="space-y-2">
      {criteria.map(
        ({
          criterionId,
          statement,
          outcome,
          rationale,
          missingInformation,
        }) => (
          <li key={criterionId} className="space-y-2 rounded-md border p-2">
            <Badge
              variant={
                outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_MET
                  ? "destructive"
                  : outcome === RULE_DECISION_CRITERION_OUTCOMES.MET
                    ? "outline"
                    : "secondary"
              }
            >
              {resolveMessage(
                locale,
                `pages.assessmentConversation.decision.outcomes.${outcome}`,
              )}
            </Badge>
            <p className="wrap-break-word font-medium">
              {revealHiddenText(statement || criterionId)}
            </p>
            <p className="wrap-break-word whitespace-pre-wrap">
              {revealHiddenText(rationale)}
            </p>
            {missingInformation ? (
              <div className="space-y-1 text-muted-foreground">
                <p className="font-medium">
                  {copy("assessment.comparison.ruleDetails.missingInformation")}
                </p>
                <p className="wrap-break-word whitespace-pre-wrap">
                  {revealHiddenText(missingInformation)}
                </p>
              </div>
            ) : null}
          </li>
        ),
      )}
    </ul>
  );
}
