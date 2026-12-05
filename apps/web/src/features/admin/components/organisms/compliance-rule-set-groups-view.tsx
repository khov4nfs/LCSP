"use client";

import type { MessageKey } from "@lcsp/i18n";
import { useMemo, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { ComplianceRuleSetGroupsViewProps } from "../../types/compliance-rule-set-groups.types";
import {
  groupRulesByMainGroup,
  ruleSetGroupAnchorId,
  ruleSetGroupText,
} from "../../utils/rule-set-group-view";
import { RuleSetGroupSection } from "../molecules/rule-set-group-section";
import { RuleSetGroupTabs } from "../molecules/rule-set-group-tabs";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an admin review one main group of Assessment Rules at a time and see how many rules each group holds.
 *
 * Business rules:
 * - Show populated rule groups in taxonomy order, including ungrouped rules when present.
 * - Show an empty notice when the version has no assessment rules.
 *
 * Execution flow:
 * 1. Bucket the rules by declared main group and index requirement qualifiers for linked rule limits.
 * 2. Open the first group by default and list the groups with their counts in a scrollable sidebar.
 * 3. Switch the displayed rules when the admin selects a different tab.
 *
 * Failure cases:
 * - Empty input renders the empty notice. If a refresh removes the selected group, show the first available group.
 *
 * Side effects:
 * - Selection is local to this view. No requests or changes to the Rule Set occur.
 */
export function ComplianceRuleSetGroupsView({
  rules,
  locale,
  requirements,
}: ComplianceRuleSetGroupsViewProps) {
  const buckets = useMemo(() => groupRulesByMainGroup(rules), [rules]);
  // Preserve linked limits across tab switches without opening a separate requirements section.
  const limitsByRequirement = useMemo(
    () =>
      new Map(
        requirements?.map(({ legalRequirementId, qualifiers }) => [
          legalRequirementId,
          qualifiers,
        ]),
      ),
    [requirements],
  );
  const [selectedTab, setSelectedTab] = useState<string>();
  const firstBucket = buckets[0];
  if (!firstBucket)
    return (
      <Alert>
        <AlertDescription>
          {t("pages.complianceRuleSets.groups.empty")}
        </AlertDescription>
      </Alert>
    );
  // A refetch can remove a bucket. Keep the panel usable with the first available tab.
  const activeBucket =
    buckets.find(
      (bucket) => ruleSetGroupAnchorId(bucket.groupId) === selectedTab,
    ) ?? firstBucket;
  const items = buckets.map(({ groupId, rules: groupRules }) => ({
    value: ruleSetGroupAnchorId(groupId),
    label:
      ruleSetGroupText(groupId, locale)?.name ??
      t("pages.complianceRuleSets.groups.ungrouped"),
    count: groupRules.length,
    countLabel: formatAppMessage("pages.complianceRuleSets.groups.ruleCount", {
      count: groupRules.length,
    }),
  }));

  return (
    <RuleSetGroupTabs
      summary={t("pages.complianceRuleSets.groups.summary")}
      items={items}
      value={ruleSetGroupAnchorId(activeBucket.groupId)}
      onValueChange={setSelectedTab}
    >
      <RuleSetGroupSection
        {...activeBucket}
        locale={locale}
        limitsByRequirement={limitsByRequirement}
      />
    </RuleSetGroupTabs>
  );
}
