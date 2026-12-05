import {
  AssessmentRuleDisclosure,
  AssessmentRuleReviewFields,
} from "./assessment-rule-disclosure";
import type { ComplianceRuleSetResultAssessmentRuleProps } from "../../types/compliance-rule-set-result.types";

/**
 * Business purpose: Let an Admin review the legal limits and investigation goals for one assessment rule.
 *
 * Business rules:
 * - Show limits from linked requirements and preserve the rule's stored investigation goals, including their expected outputs.
 *
 * Execution flow:
 * 1. Show the rule concept as a collapsed row.
 * 2. On expansion, display the limits and then the investigation goals.
 *
 * Failure cases:
 * - A list without stored values displays the shared empty label.
 *
 * Side effects:
 * - Expansion is local to the browser. The rule remains read-only.
 */
export function ComplianceRuleSetResultAssessmentRule({
  rule,
  limits,
}: ComplianceRuleSetResultAssessmentRuleProps) {
  return (
    <AssessmentRuleDisclosure concept={rule.concept}>
      {/* Review and comparison share the same field layout and disclosure controls. */}
      <AssessmentRuleReviewFields
        limits={limits}
        investigationGoals={rule.investigationGoals}
      />
    </AssessmentRuleDisclosure>
  );
}
