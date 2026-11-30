import { RULE_DECISION_COMPLIANCE_OUTCOMES } from "@lcsp/contracts/assessment";
import { STATUS_BADGE_TONES } from "@/components/atoms/status-badge";
import type { StatusBadgeTone } from "@/components/atoms/status-badge";

/**
 * Light status tone of a rule's compliance outcome (Figma `LCSP Data / Status` success and danger masters).
 * Any outcome not listed here is not yet determined and uses the warning tone, never success.
 */
export const COMPLIANCE_OUTCOME_TONES: Record<string, StatusBadgeTone> = {
  [RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT]: STATUS_BADGE_TONES.success,
  [RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT]: STATUS_BADGE_TONES.danger,
};

/** Tone used when the compliance outcome is missing or not one of the recorded outcomes. */
export const UNDETERMINED_OUTCOME_TONE: StatusBadgeTone =
  STATUS_BADGE_TONES.warning;
