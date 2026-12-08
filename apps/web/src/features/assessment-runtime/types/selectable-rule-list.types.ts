import type {
  PreviousResultKind,
  RuleAuditProgressState,
} from "./rule-selection.types";

export type LegalReferenceLink = { label: string; href?: string };

/** One selectable legal-requirement row of the rule selection table (Figma `LCSP Data / Selectable rule row`). */
export interface SelectableRuleItem {
  assessmentRuleId: string;
  concept: string;
  /** Legal reference column text (document and locator, or the requirement title). */
  legalReference: string;
  legalReferences?: readonly LegalReferenceLink[];
  progress: RuleAuditProgressState;
  /** Previous result badge: the verdict the rule held before this audit, or why it has none. */
  previousResult: PreviousResultKind;
  /** Evidence column; a rule without a result shows an em dash instead of a count. */
  evidenceCount?: number | null;
  decisionId?: string | null;
  /** Rule intent, exposed to assistive technology and as a tooltip instead of a second visible line. */
  summary?: string;
  /** Actor and lifecycle context of the rule's reviewed group, exposed like `summary`. */
  context?: string;
  /** Whether Discovery flagged this rule as a suggested candidate for the pinned repository. */
  suggested?: boolean;
  /** Applicable scope qualifiers / quantitative bounds for this rule. */
  qualifiers?: readonly string[];
  /** Repository investigation goals for this rule. */
  investigationGoals?: readonly string[];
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
