"use client";

import { useState } from "react";
import type { RuleComparison } from "@lcsp/contracts/assessment-domain";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { COMPARISON_RULES_PER_PAGE } from "../../config/comparison.config";
import type { ComparisonCopy } from "../../types/comparison.types";
import { splitGroupedRows } from "../../utils/comparison-view";
import { ComparisonGroupCard } from "../molecules/comparison-group-card";
import { ComparisonRuleRow } from "../molecules/comparison-rule-row";

// Keep lineage groups on one page and bound the number of top-level rows a customer sees at once.
export function ComparisonRuleList({
  rules,
  copy,
}: {
  rules: RuleComparison[];
  copy: ComparisonCopy;
}) {
  const [page, setPage] = useState(0);
  const { groups, rows } = splitGroupedRows(rules);
  const items = [
    ...groups.map((group) => (
      <ComparisonGroupCard key={group.groupId} group={group} copy={copy} />
    )),
    ...rows.map((rule) => (
      <ComparisonRuleRow
        key={JSON.stringify([rule.previousRuleId, rule.currentRuleId])}
        rule={rule}
        copy={copy}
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
    <section className="space-y-3" aria-labelledby="comparison-rules">
      <h2 className="font-semibold" id="comparison-rules">
        {copy("assessment.comparison.rulesHeading")}
      </h2>
      {items.length ? (
        <ul className="space-y-2">
          {items.slice(start, start + COMPARISON_RULES_PER_PAGE)}
        </ul>
      ) : (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>{copy("assessment.comparison.emptyRules")}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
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
    </section>
  );
}
