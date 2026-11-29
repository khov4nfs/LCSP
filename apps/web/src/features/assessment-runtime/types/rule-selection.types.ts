import type { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";

export type RuleAuditProgressState =
  (typeof RULE_AUDIT_PROGRESS_STATES)[keyof typeof RULE_AUDIT_PROGRESS_STATES];
