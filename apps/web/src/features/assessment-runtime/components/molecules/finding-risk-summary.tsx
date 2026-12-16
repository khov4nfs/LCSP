import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import { LCSP_AUTOMATIC_RISK_RUBRIC } from "@lcsp/contracts/assessment-report";
import { revealHiddenText } from "@lcsp/contracts/shared";

import { copy } from "../../utils/conversation-copy";

/**
 * Business purpose: Show how severe a confirmed non-compliance is, with the impact and exposure reasoning behind it.
 * Business rules:
 * - Only a non-compliant decision has a risk level; other outcomes show nothing.
 * - The level comes from the fixed rubric, never from the model; a decision recorded without a basis shows "not assessed".
 * Execution flow:
 * 1. Skip decisions that are not non-compliant.
 * 2. Resolve the level from the rubric and show each dimension with its rationale.
 * Failure cases:
 * - Historical decisions without a risk basis are labelled as not assessed rather than as low risk.
 * Side effects:
 * - None; pure presentational molecule.
 */
export function FindingRiskSummary({ decision }: { decision: RuleDecision }) {
  if (
    decision.applicability !== RULE_DECISION_APPLICABILITIES.APPLICABLE ||
    decision.compliance !== RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
  ) {
    return null;
  }
  const basis = decision.riskBasis;
  return (
    <div
      data-slot="finding-risk-summary"
      className="space-y-1.5 rounded-lg border border-border bg-muted px-3 py-2.5 text-xs"
    >
      <p className="text-sm font-medium text-foreground">
        {copy("report.risk.findingLevel")}:{" "}
        {basis
          ? copy(
              `report.risk.levels.${LCSP_AUTOMATIC_RISK_RUBRIC.matrix[basis.impact.level][basis.exposure.level]}`,
            )
          : copy("report.risk.status.NOT_ASSESSED")}
      </p>
      {basis
        ? (["impact", "exposure"] as const).map((dimension) => (
            <p key={dimension} className="whitespace-pre-wrap text-muted-foreground">
              <span className="font-medium text-foreground">
                {copy(`report.risk.${dimension}`)}:{" "}
                {copy(`report.risk.levels.${basis[dimension].level}`)}
              </span>{" "}
              {revealHiddenText(basis[dimension].rationale)}
            </p>
          ))
        : null}
    </div>
  );
}
