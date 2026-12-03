import type { RuleCatalogGroupId } from "@lcsp/contracts/assessment-domain";
import type { Locale } from "@lcsp/contracts/shared";
import type { ComplianceRuleSetResultAssessmentRule } from "./compliance-rule-set-result.types";

/** The rules of one main group; `groupId` is null for rules that declare no valid group. */
export type RuleSetGroupBucket = {
  groupId: RuleCatalogGroupId | null;
  rules: ComplianceRuleSetResultAssessmentRule[];
};
export type ComplianceRuleSetGroupsPageProps = {
  ruleSetVersionId: string;
};
export type RuleSetGroupSectionProps = RuleSetGroupBucket & {
  locale: Locale;
};
export type ComplianceRuleSetGroupsViewProps = {
  rules: ComplianceRuleSetResultAssessmentRule[];
  locale: Locale;
};
