import type { RuleCatalogGroupId } from "@lcsp/contracts/assessment-domain";
import type { Locale } from "@lcsp/contracts/shared";
import type { ReactNode } from "react";
import type {
  ComplianceRuleSetResultAssessmentRule,
  ComplianceRuleSetResultRequirement,
} from "./compliance-rule-set-result.types";

/** The rules of one main group; `groupId` is null for rules that declare no valid group. */
export type RuleSetGroupBucket = {
  groupId: RuleCatalogGroupId | null;
  rules: ComplianceRuleSetResultAssessmentRule[];
};
export type RuleSetGroupSectionProps = RuleSetGroupBucket & {
  locale: Locale;
  // Requirement qualifiers feed each rule's limits without rendering a requirement list.
  limitsByRequirement: ReadonlyMap<string, readonly string[]>;
};
export type ComplianceRuleSetGroupsViewProps = {
  rules: ComplianceRuleSetResultAssessmentRule[];
  // Only qualifiers linked to the displayed assessment rules are used.
  requirements?: ComplianceRuleSetResultRequirement[];
  locale: Locale;
};

// Grouped review and comparison share the same tab layout with their own item counts.
export type RuleSetGroupTabsProps = {
  summary: string;
  items: readonly {
    value: string;
    label: string;
    count: number;
    countLabel: string;
  }[];
  value: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
};
