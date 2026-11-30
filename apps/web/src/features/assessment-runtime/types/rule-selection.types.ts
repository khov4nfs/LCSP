import type { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";
import type { PREVIOUS_RESULT_KINDS } from "../config/rule-selection.config";

export type RuleAuditProgressState =
  (typeof RULE_AUDIT_PROGRESS_STATES)[keyof typeof RULE_AUDIT_PROGRESS_STATES];

export type PreviousResultKind =
  (typeof PREVIOUS_RESULT_KINDS)[keyof typeof PREVIOUS_RESULT_KINDS];
