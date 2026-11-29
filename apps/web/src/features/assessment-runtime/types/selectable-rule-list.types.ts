import type { RuleAuditProgressState } from "./rule-selection.types";

/** One selectable legal-requirement row of the rule selection table (Figma `LCSP Data / Selectable rule row`). */
export interface SelectableRuleItem {
  assessmentRuleId: string;
  concept: string;
  /** Legal reference column text (document and locator, or the requirement title). */
  legalReference: string;
  progress: RuleAuditProgressState;
  /** Evidence column; the column is hidden unless at least one row supplies a count. */
  evidenceCount?: number;
  decisionId?: string | null;
  /** Rule intent, exposed to assistive technology and as a tooltip instead of a second visible line. */
  summary?: string;
  /** Actor and lifecycle context of the rule's reviewed group, exposed like `summary`. */
  context?: string;
}

/** A server-approved rule group rendered as a labelled band above its member rows. */
export interface SelectableRuleGroup {
  groupId: string;
  name: string;
  description: string;
  /** Full server-approved member count, independent of the active filters. */
  count: number;
  ruleIds: readonly string[];
  selectLabel: string;
  clearLabel: string;
  canSelect: boolean;
  canClear: boolean;
  onSelect: () => void;
  onClear: () => void;
}
