import {
  AGENT_EXECUTION_STATES,
  ARTIFACT_LIFECYCLE_STATES,
  type AgentExecutionState,
  type ArtifactLifecycleState,
} from "@lcsp/contracts/assessment";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  RULE_SET_REACTIVATION_ERROR_CODES,
} from "@lcsp/contracts/compliance-rule-set";
import { LEGAL_RULE_PREPARATION_STATES } from "@lcsp/contracts/legal-rule-catalog";
import {
  STATUS_BADGE_TONES,
  type StatusBadgeTone,
} from "@/components/atoms/status-badge";

export const COMPLIANCE_RULE_SETS_FILTER_ALL = "ALL" as const;
export const COMPLIANCE_RULE_SETS_PAGE_SIZE = 10 as const;

export const COMPLIANCE_RULE_SET_VIEWS = {
  RULE_SETS: "RULE_SETS",
  PREPARE_RULES: "PREPARE_RULES",
  RECOVERY_HISTORY: "RECOVERY_HISTORY",
  GOVERNANCE: "GOVERNANCE",
} as const;

export type ComplianceRuleSetView =
  (typeof COMPLIANCE_RULE_SET_VIEWS)[keyof typeof COMPLIANCE_RULE_SET_VIEWS];

export const LIFECYCLE_STATUS_TONES: Record<
  ArtifactLifecycleState,
  StatusBadgeTone
> = {
  [ARTIFACT_LIFECYCLE_STATES.ACTIVE]: STATUS_BADGE_TONES.success,
  [ARTIFACT_LIFECYCLE_STATES.SUPERSEDED]: STATUS_BADGE_TONES.muted,
  [ARTIFACT_LIFECYCLE_STATES.BUILDING]: STATUS_BADGE_TONES.warning,
  [ARTIFACT_LIFECYCLE_STATES.INVALID]: STATUS_BADGE_TONES.danger,
} as const;

export const EXECUTION_STATUS_TONES: Record<
  AgentExecutionState,
  StatusBadgeTone
> = {
  [AGENT_EXECUTION_STATES.QUEUED]: STATUS_BADGE_TONES.info,
  [AGENT_EXECUTION_STATES.RUNNING]: STATUS_BADGE_TONES.info,
  [AGENT_EXECUTION_STATES.PAUSED]: STATUS_BADGE_TONES.warning,
  [AGENT_EXECUTION_STATES.INTERRUPTED]: STATUS_BADGE_TONES.warning,
  [AGENT_EXECUTION_STATES.CANCEL_REQUESTED]: STATUS_BADGE_TONES.warning,
  [AGENT_EXECUTION_STATES.SUCCEEDED]: STATUS_BADGE_TONES.success,
  [AGENT_EXECUTION_STATES.FAILED]: STATUS_BADGE_TONES.danger,
  [AGENT_EXECUTION_STATES.CANCELLED]: STATUS_BADGE_TONES.muted,
} as const;

export const LEGAL_RULE_PREPARATION_TONES = {
  [LEGAL_RULE_PREPARATION_STATES.NOT_PREPARED]: STATUS_BADGE_TONES.muted,
  [LEGAL_RULE_PREPARATION_STATES.PREPARED]: STATUS_BADGE_TONES.success,
  [LEGAL_RULE_PREPARATION_STATES.FAILED]: STATUS_BADGE_TONES.danger,
  [LEGAL_RULE_PREPARATION_STATES.RUNNING]: STATUS_BADGE_TONES.info,
  [LEGAL_RULE_PREPARATION_STATES.STALE]: STATUS_BADGE_TONES.warning,
  [LEGAL_RULE_PREPARATION_STATES.INELIGIBLE]: STATUS_BADGE_TONES.danger,
} as const;

export const RULE_SET_REACTIVATION_ERROR_KEYS: Record<string, string> = {
  [RULE_SET_REACTIVATION_ERROR_CODES.TARGET_NOT_FOUND]:
    "pages.complianceRuleSets.reactivation.errors.targetNotFound",
  [RULE_SET_REACTIVATION_ERROR_CODES.TARGET_NOT_ELIGIBLE]:
    "pages.complianceRuleSets.reactivation.errors.targetNotEligible",
  [RULE_SET_REACTIVATION_ERROR_CODES.EXPECTED_ACTIVE_MISMATCH]:
    "pages.complianceRuleSets.reactivation.errors.expectedActiveMismatch",
  [RULE_SET_REACTIVATION_ERROR_CODES.NO_ACTIVE_RULE_SET]:
    "pages.complianceRuleSets.reactivation.errors.noActiveRuleSet",
  [RULE_SET_REACTIVATION_ERROR_CODES.TARGET_ALREADY_ACTIVE]:
    "pages.complianceRuleSets.reactivation.errors.targetAlreadyActive",
  [RULE_SET_REACTIVATION_ERROR_CODES.INTEGRITY_INVALID]:
    "pages.complianceRuleSets.reactivation.errors.integrityInvalid",
  [RULE_SET_REACTIVATION_ERROR_CODES.PREPARATION_IN_PROGRESS]:
    "pages.complianceRuleSets.reactivation.errors.preparationInProgress",
  [RULE_SET_REACTIVATION_ERROR_CODES.REQUEST_INVALID]:
    "pages.complianceRuleSets.reactivation.errors.requestInvalid",
  [RULE_SET_REACTIVATION_ERROR_CODES.CONFLICT]:
    "pages.complianceRuleSets.reactivation.errors.conflict",
  [COMPLIANCE_RULE_SET_ERROR_CODES.idempotencyConflict]:
    "pages.complianceRuleSets.reactivation.errors.conflict",
} as const;
