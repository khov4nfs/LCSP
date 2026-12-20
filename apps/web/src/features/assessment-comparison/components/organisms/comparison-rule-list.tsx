"use client";

import { useState } from "react";
import type { RuleComparison } from "@lcsp/contracts/assessment-domain";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { COMPARISON_RULES_PER_PAGE } from "../../config/comparison.config";
import type {
  ComparisonCatalogBucket,
  ComparisonCopy,
  ComparisonPresentation,
  ComparisonReportPair,
  ComparisonRuleSelection,
} from "../../types/comparison.types";
import {
  bucketComparisonRules,
  comparisonRuleKey,
} from "../../utils/comparison-view";
import { ComparisonGroupCard } from "../molecules/comparison-group-card";
import { ComparisonRuleRow } from "../molecules/comparison-rule-row";
import { ComparisonGroupBreakdown } from "../molecules/comparison-group-breakdown";
import { ComparisonRuleDetails } from "../molecules/comparison-rule-details";

// Keep lineage groups on one page and bound the number of top-level rows a customer sees at once.
export function ComparisonRuleList({
  rules,
  reports,
  copy,
  locale,
  ...selection
}: ComparisonPresentation & {
  rules: RuleComparison[];
  reports: ComparisonReportPair;
} & ComparisonRuleSelection) {
  const buckets = bucketComparisonRules(rules);
  const selected = rules.find(
    (rule) => comparisonRuleKey(rule) === selection.selectedRuleKey,
  );
  return (
    <section
      className="grid items-start gap-4 lg:grid-cols-[minmax(15rem,19rem)_minmax(0,1fr)]"
      aria-labelledby="comparison-rules"
    >
      {/* A shared heading row aligns the first sidebar group with the detail panel. */}
      <h2
        className={
          selection.selectedRuleKey
            ? "hidden font-semibold lg:col-span-2 lg:block"
            : "font-semibold lg:col-span-2"
        }
        id="comparison-rules"
      >
        {copy("assessment.comparison.rulesHeading")}
      </h2>
      {/* Keep navigation mounted while its mobile detail page is open, preserving groups and scroll. */}
      <nav
        aria-labelledby="comparison-rules"
        data-slot="comparison-rule-sidebar"
        className={
          selected
            ? "hidden lg:sticky lg:top-3 lg:block lg:max-h-[calc(100dvh-8rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-2"
            : "lg:sticky lg:top-3 lg:max-h-[calc(100dvh-8rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-2"
        }
      >
        {buckets.length ? (
          <div className="space-y-2">
            {buckets.map((bucket) => (
              <ComparisonGroupBreakdown
                key={bucket.group}
                bucket={bucket}
                copy={copy}
                locale={locale}
                initiallyOpen={
                  bucket.rows.some(
                    (rule) =>
                      comparisonRuleKey(rule) === selection.selectedRuleKey,
                  ) ||
                  bucket.lineageGroups.some((group) =>
                    group.rules.some(
                      (rule) =>
                        comparisonRuleKey(rule) === selection.selectedRuleKey,
                    ),
                  )
                }
              >
                <ComparisonGroupRulePage
                  bucket={bucket}
                  copy={copy}
                  {...selection}
                />
              </ComparisonGroupBreakdown>
            ))}
          </div>
        ) : (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>
                {copy("assessment.comparison.emptyRules")}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </nav>
      {selected ? (
        <ComparisonRuleDetails
          key={comparisonRuleKey(selected)}
          rule={selected}
          reports={reports}
          copy={copy}
          onBack={() => selection.onSelectRule(null)}
        />
      ) : (
        <Empty id="comparison-rule-detail" className="hidden border lg:flex">
          <EmptyHeader>
            <EmptyTitle>
              {copy("assessment.comparison.ruleDetails.selectRule")}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
    </section>
  );
}

// Each catalog group paginates independently, with every compound lineage entry occupying one slot.
function ComparisonGroupRulePage({
  bucket,
  copy,
  ...selection
}: {
  bucket: ComparisonCatalogBucket;
  copy: ComparisonCopy;
} & ComparisonRuleSelection) {
  // A deep link opens the page containing its rule, including when the row is in a lineage card.
  const [page, setPage] = useState(() => {
    const groupIndex = bucket.lineageGroups.findIndex(({ rules }) =>
      rules.some(
        (rule) => comparisonRuleKey(rule) === selection.selectedRuleKey,
      ),
    );
    const ruleIndex = bucket.rows.findIndex(
      (rule) => comparisonRuleKey(rule) === selection.selectedRuleKey,
    );
    const itemIndex =
      groupIndex >= 0
        ? groupIndex
        : ruleIndex < 0
          ? 0
          : bucket.lineageGroups.length + ruleIndex;
    return Math.floor(itemIndex / COMPARISON_RULES_PER_PAGE);
  });
  const items = [
    ...bucket.lineageGroups.map((group) => (
      <ComparisonGroupCard
        key={group.groupId}
        group={group}
        copy={copy}
        {...selection}
      />
    )),
    ...bucket.rows.map((rule) => (
      <ComparisonRuleRow
        key={JSON.stringify([rule.previousRuleId, rule.currentRuleId])}
        rule={rule}
        copy={copy}
        {...selection}
      />
    )),
  ];
  const pageCount = Math.max(
    1,
    Math.ceil(items.length / COMPARISON_RULES_PER_PAGE),
  );
  const current = Math.min(page, pageCount - 1);
  const start = current * COMPARISON_RULES_PER_PAGE;
  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {items.slice(start, start + COMPARISON_RULES_PER_PAGE)}
      </ul>
      {pageCount > 1 ? (
        <nav
          className="flex flex-wrap items-center justify-end gap-2"
          aria-label={copy("assessment.comparison.rulesHeading")}
        >
          <Button
            variant="outline"
            size="sm"
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
          >
            {copy("assessment.comparison.previousPage")}
          </Button>
          <span className="text-sm tabular-nums" aria-live="polite">
            {copy("assessment.comparison.pageLabel", {
              page: current + 1,
              total: pageCount,
            })}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={current + 1 === pageCount}
            onClick={() => setPage(current + 1)}
          >
            {copy("assessment.comparison.nextPage")}
          </Button>
        </nav>
      ) : null}
    </div>
  );
}
