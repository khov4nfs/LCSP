"use client";

import { useState } from "react";
import { GitCompareArrowsIcon, LayersIcon } from "lucide-react";
import { useAppLocale } from "@/components/providers/locale-provider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { resolveAppMessage } from "@/lib/i18n";
import { RULE_SET_REVIEW_TABS } from "../../config/rule-set-diff";
import type { ComplianceRuleSetReviewTabsProps } from "../../types/compliance-rule-set-result.types";
import { isRuleSetComparable } from "../../utils/rule-set-diff-state";
import { ComplianceRuleSetGroupsView } from "./compliance-rule-set-groups-view";
import { RuleSetDiffSection } from "./rule-set-diff-section";

/**
 * Business purpose: Let an Admin switch between reviewing the current version by rule group and inspecting its changes.
 *
 * Business rules:
 * - Grouped review is the default; existing comparison links select the comparison tab.
 * - Only comparable published versions offer the comparison.
 *
 * Execution flow:
 * 1. Show grouped review directly when a comparison is unavailable.
 * 2. Otherwise show the two tabs and request comparison data only when that tab is selected.
 *
 * Failure cases:
 * - Unsupported lifecycle states still offer grouped review.
 *
 * Side effects:
 * - Changes local tab selection and enables a read-only comparison query.
 */
export function ComplianceRuleSetReviewTabs({
  ruleSet,
  compareRequested,
}: ComplianceRuleSetReviewTabsProps) {
  const locale = useAppLocale();
  const [tab, setTab] = useState<string>(
    compareRequested
      ? RULE_SET_REVIEW_TABS.COMPARISON
      : RULE_SET_REVIEW_TABS.GROUPS,
  );
  const groupsLabel = resolveAppMessage(
    "pages.complianceRuleSets.groups.title",
  );
  const groupView = (
    <ComplianceRuleSetGroupsView
      rules={ruleSet.assessmentRules}
      requirements={ruleSet.legalRequirements}
      locale={locale}
    />
  );

  if (!isRuleSetComparable(ruleSet.lifecycleState)) {
    return (
      <section className="flex min-w-0 flex-col gap-3">
        <h2 className="text-lg font-semibold">{groupsLabel}</h2>
        {groupView}
      </section>
    );
  }

  // Keep both tab panels mounted to retain rule selection and comparison filters across switches.
  return (
    <Tabs value={tab} onValueChange={setTab} className="min-w-0">
      <TabsList
        aria-label={resolveAppMessage("pages.complianceRuleSets.result.title")}
      >
        <TabsTrigger
          value={RULE_SET_REVIEW_TABS.GROUPS}
          className="min-h-11 min-w-0 flex-1 gap-2 px-2 text-center whitespace-normal sm:flex-none sm:px-4"
        >
          <LayersIcon
            className="hidden size-4 shrink-0 sm:block"
            aria-hidden="true"
          />
          {groupsLabel}
        </TabsTrigger>
        <TabsTrigger
          value={RULE_SET_REVIEW_TABS.COMPARISON}
          className="min-h-11 min-w-0 flex-1 gap-2 px-2 text-center whitespace-normal sm:flex-none sm:px-4"
        >
          <GitCompareArrowsIcon
            className="hidden size-4 shrink-0 sm:block"
            aria-hidden="true"
          />
          {resolveAppMessage("pages.complianceRuleSets.diff.title")}
        </TabsTrigger>
      </TabsList>
      <TabsContent value={RULE_SET_REVIEW_TABS.GROUPS}>{groupView}</TabsContent>
      <TabsContent value={RULE_SET_REVIEW_TABS.COMPARISON}>
        <RuleSetDiffSection
          ruleSetVersionId={ruleSet.ruleSetVersionId}
          active={tab === RULE_SET_REVIEW_TABS.COMPARISON}
        />
      </TabsContent>
    </Tabs>
  );
}
