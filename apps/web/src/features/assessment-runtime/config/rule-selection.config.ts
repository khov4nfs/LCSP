import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";
import { STATUS_BADGE_TONES } from "@/components/atoms/status-badge";
import type { StatusBadgeTone } from "@/components/atoms/status-badge";
import type { RuleAuditProgressState } from "../types/rule-selection.types";

/** Sentinel value of a filter select meaning "no restriction"; never a catalog value. */
export const RULE_FILTER_ALL = "ALL";

/** Status tone of the "Previous result" badge per durable rule progress state (Figma `LCSP Data / Status`). */
export const RULE_PROGRESS_BADGE_TONES: Record<
  RuleAuditProgressState,
  StatusBadgeTone
> = {
  [RULE_AUDIT_PROGRESS_STATES.NOT_SELECTED]: STATUS_BADGE_TONES.muted,
  [RULE_AUDIT_PROGRESS_STATES.QUEUED]: STATUS_BADGE_TONES.info,
  [RULE_AUDIT_PROGRESS_STATES.INVESTIGATING]: STATUS_BADGE_TONES.info,
  [RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER]: STATUS_BADGE_TONES.warning,
  [RULE_AUDIT_PROGRESS_STATES.RESULT_READY]: STATUS_BADGE_TONES.success,
  [RULE_AUDIT_PROGRESS_STATES.FAILED]: STATUS_BADGE_TONES.danger,
  [RULE_AUDIT_PROGRESS_STATES.INTERRUPTED]: STATUS_BADGE_TONES.danger,
  [RULE_AUDIT_PROGRESS_STATES.STALE]: STATUS_BADGE_TONES.warning,
};
