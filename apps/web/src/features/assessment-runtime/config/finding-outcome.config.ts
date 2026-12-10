import type { ComponentProps } from "react";
import {
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  type RuleDecisionCriterionOutcome,
} from "@lcsp/contracts/assessment";
import { STATUS_BADGE_TONES } from "@/components/atoms/status-badge";
import type { StatusBadgeTone } from "@/components/atoms/status-badge";
import type { Badge } from "@/components/ui/badge";

/**
 * Light status tone of a rule's compliance outcome (Figma `LCSP Data / Status` success and danger masters).
 * Any outcome not listed here is not yet determined and uses the warning tone, never success.
 * A rule the auditor could not settle from the evidence is listed explicitly with the warning tone: it is a finished
 * result with its own label, not a pending one, and it must never read as a pass or as a violation.
 */
export const COMPLIANCE_OUTCOME_TONES: Record<string, StatusBadgeTone> = {
  [RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT]: STATUS_BADGE_TONES.success,
  [RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT]: STATUS_BADGE_TONES.danger,
  [RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE]:
    STATUS_BADGE_TONES.warning,
};

/** Tone used when the compliance outcome is missing or not one of the recorded outcomes. */
export const UNDETERMINED_OUTCOME_TONE: StatusBadgeTone =
  STATUS_BADGE_TONES.warning;

/**
 * Badge style of one criterion's outcome. Total over every criterion outcome, so a new outcome cannot silently fall
 * back to the "failed" style: a criterion the auditor could not determine is neutral, never shown as a failure.
 */
export const CRITERION_OUTCOME_BADGE_VARIANTS: Record<
  RuleDecisionCriterionOutcome,
  ComponentProps<typeof Badge>["variant"]
> = {
  [RULE_DECISION_CRITERION_OUTCOMES.MET]: "outline",
  [RULE_DECISION_CRITERION_OUTCOMES.NOT_MET]: "destructive",
  [RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED]: "secondary",
};
