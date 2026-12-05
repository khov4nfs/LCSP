import type { MessageKey } from "@lcsp/i18n";
import type { ComplianceRuleSetResult } from "@lcsp/contracts/compliance-rule-set";
import type { ReactNode } from "react";

export type ComplianceRuleSetResultRequirement =
  ComplianceRuleSetResult["ruleSet"]["legalRequirements"][number];
export type ComplianceRuleSetResultAssessmentRule =
  ComplianceRuleSetResult["ruleSet"]["assessmentRules"][number];

export type ComplianceRuleSetResultPageProps = {
  ruleSetVersionId: string;
};
export type ComplianceRuleSetReviewTabsProps = {
  ruleSet: ComplianceRuleSetResult["ruleSet"];
  // Legacy compare links should open the comparison directly.
  compareRequested: boolean;
};
export type ComplianceRuleSetResultValueListProps = {
  labelKey: MessageKey;
  values: string[];
};
export type ComplianceRuleSetResultAssessmentRuleProps = {
  rule: ComplianceRuleSetResultAssessmentRule;
  // Stored qualifiers from the legal requirements linked to this rule.
  limits: string[];
};
// Both review tabs use the same disclosure and stored rule fields.
export type AssessmentRuleDisclosureProps = {
  concept: string;
  badge?: ReactNode;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
};
export type AssessmentRuleReviewFieldsProps = {
  limits: string[];
  investigationGoals: string[];
};
