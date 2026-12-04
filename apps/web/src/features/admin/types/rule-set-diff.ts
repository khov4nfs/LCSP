import type { RuleSetDiff } from "@lcsp/contracts/compliance-rule-set";
import type { LegalRuleActivationPreview } from "@lcsp/contracts/legal-rule-catalog";

export interface RuleSetDiffSummaryProps {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
}
export interface RuleSetDiffRuleRowProps {
  entry: RuleSetDiff["entries"][number];
}
export interface RuleSetDiffPanelProps {
  diff: RuleSetDiff;
}
export interface ActivationRemovalWarningProps {
  preview: LegalRuleActivationPreview;
  acknowledged: boolean;
  onAcknowledgedChange: (acknowledged: boolean) => void;
}

/** Outcome of the last "start from ACTIVE rules" attempt; `selected === 0` means nothing could be carried over. */
export interface ActivationBaselineNotice {
  selected: number;
  skipped: number;
}
export interface ActivationBaselineActionProps {
  disabled: boolean;
  notice: ActivationBaselineNotice | null;
  onStart: () => void;
}

export interface RuleSetDiffSectionProps {
  ruleSetVersionId: string;
  /** Whether the comparison starts open (and therefore requests the diff immediately). */
  initialOpen: boolean;
}
