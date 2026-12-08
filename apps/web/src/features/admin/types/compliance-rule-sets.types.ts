import type {
  ComplianceRuleSetHistory,
  RuleSetPreparationAvailability,
} from "@lcsp/contracts/compliance-rule-set";

export type ComplianceRuleSetRow = ComplianceRuleSetHistory["ruleSets"][number];
export type RuleSetPreparationRow =
  ComplianceRuleSetHistory["preparations"][number];
export type RuleSetPreparationDraftProps = {
  draft: NonNullable<RuleSetPreparationRow["draft"]>;
  coverageAvailable?: boolean;
  draftAvailable?: boolean;
};

export type RuleSetPreparationListProps = {
  preparations: RuleSetPreparationRow[];
  availability: RuleSetPreparationAvailability;
  ruleSets: ComplianceRuleSetRow[];
};
export type RuleSetPreparationActionProps = {
  availability: RuleSetPreparationAvailability;
  replaceActive?: boolean;
};
export type ComplianceRuleSetActiveCardProps = {
  ruleSet: ComplianceRuleSetRow | undefined;
};
export type ComplianceRuleSetHistoryTableProps = {
  ruleSets: ComplianceRuleSetRow[];
  activeRuleSetId?: string | null;
  hasUnresolvedPreparation?: boolean;
  onReactivate?: (ruleSet: ComplianceRuleSetRow) => void;
};
