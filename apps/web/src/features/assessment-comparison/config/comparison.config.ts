import {
  RULE_COMPARISON_VERDICTS as V,
  RULE_TRANSITIONS as T,
  type RuleComparisonVerdict,
  type RuleTransition,
} from "@lcsp/contracts/assessment-domain";

// Keep compared verdicts in a consistent, accessible order on both sides.
export const COMPARISON_TRANSITION_TONES = {
  [T.IMPROVED]: "bg-status-success/10 text-status-success",
  [T.REGRESSED]: "bg-status-danger/10 text-status-danger",
  [T.UNCHANGED]: "bg-muted text-muted-foreground",
  [T.NEW_RULE]: "bg-primary/10 text-primary",
  [T.REMOVED_RULE]: "bg-muted text-muted-foreground",
  [T.NOT_COMPARABLE]: "bg-status-warning/10 text-status-warning",
} satisfies Record<RuleTransition, string>;

export const COMPARISON_VERDICT_TONES = {
  [V.COMPLIANT]: "bg-status-success/10 text-status-success",
  [V.NON_COMPLIANT]: "bg-status-danger/10 text-status-danger",
  [V.INSUFFICIENT_EVIDENCE]: "bg-status-warning/10 text-status-warning",
  [V.NOT_APPLICABLE]: "bg-muted text-muted-foreground",
  [V.NOT_RUN]: "bg-muted text-muted-foreground",
} satisfies Record<RuleComparisonVerdict, string>;

export const COMPARISON_RULES_PER_PAGE = 20;
