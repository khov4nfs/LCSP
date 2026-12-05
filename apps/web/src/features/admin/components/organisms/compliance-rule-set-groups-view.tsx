"use client";

import type { MessageKey } from "@lcsp/i18n";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { ComplianceRuleSetGroupsViewProps } from "../../types/compliance-rule-set-groups.types";
import {
  groupRulesByMainGroup,
  ruleSetGroupAnchorId,
  ruleSetGroupText,
} from "../../utils/rule-set-group-view";
import { RuleSetGroupSection } from "../molecules/rule-set-group-section";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an admin review one main group of Assessment Rules at a time and see how many rules each group holds.
 *
 * Business rules:
 * - Only groups that hold rules are shown, in taxonomy order, plus an ungrouped section for rules that declare none.
 * - A Rule Set with no rules says so rather than rendering an empty page.
 *
 * Execution flow:
 * 1. Bucket the rules by declared main group.
 * 2. Open the first group by default and list the groups with their counts in a scrollable sidebar.
 * 3. Switch the displayed rules when the admin selects a different tab.
 *
 * Failure cases:
 * - No rules renders the empty notice. If refreshed rules remove the selected group, show the first available group.
 *
 * Side effects:
 * - Selection is local to this view. No requests or changes to the Rule Set occur.
 */
export function ComplianceRuleSetGroupsView({
  rules,
  locale,
}: ComplianceRuleSetGroupsViewProps) {
  const buckets = groupRulesByMainGroup(rules);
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
  const activeTab = buckets.some(
    (bucket) => ruleSetGroupAnchorId(bucket.groupId) === selectedTab,
  )
    ? selectedTab
    : ruleSetGroupAnchorId(firstBucket.groupId);
  const summary = t("pages.complianceRuleSets.groups.summary");

  return (
    <Tabs
      orientation="vertical"
      value={activeTab}
      onValueChange={setSelectedTab}
      className="flex min-w-0 flex-col items-start gap-4 lg:flex-row lg:gap-6"
    >
      {/* Keep long group lists in their own scroll area so the rules stay near the group selector. */}
      <div className="w-full min-w-0 rounded-xl border bg-card lg:sticky lg:top-4 lg:w-64 lg:shrink-0">
        <div className="border-b px-4 py-3 text-sm font-semibold">
          {summary}
        </div>
        <TabsList
          aria-label={summary}
          className="max-h-48 flex-col overflow-auto overscroll-contain border-0 p-2 lg:max-h-[calc(100dvh-12rem)]"
        >
          {buckets.map(({ groupId, rules: groupRules }) => {
            const name =
              ruleSetGroupText(groupId, locale)?.name ??
              t("pages.complianceRuleSets.groups.ungrouped");
            const countLabel = formatAppMessage(
              "pages.complianceRuleSets.groups.ruleCount",
              { count: groupRules.length },
            );
            const tabId = ruleSetGroupAnchorId(groupId);
            return (
              <TabsTrigger
                key={tabId}
                value={tabId}
                aria-label={`${name} · ${countLabel}`}
                className="min-h-10 justify-between gap-2 rounded-lg border-0 px-3 py-2 text-start leading-snug whitespace-normal hover:bg-muted focus-visible:ring-inset data-active:bg-primary/10 data-active:font-semibold"
              >
                <span className="min-w-0">{name}</span>
                <Badge variant="secondary" className="tabular-nums">
                  {groupRules.length}
                </Badge>
              </TabsTrigger>
            );
          })}
        </TabsList>
      </div>
      {/* Mount only the selected group's rule rows so large rule sets stay quick to open. */}
      {buckets.map((bucket) => (
        <TabsContent
          key={ruleSetGroupAnchorId(bucket.groupId)}
          value={ruleSetGroupAnchorId(bucket.groupId)}
          keepMounted={false}
          className="w-full pt-0 lg:flex-1"
        >
          <RuleSetGroupSection
            groupId={bucket.groupId}
            rules={bucket.rules}
            locale={locale}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}
