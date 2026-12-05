"use client";

import { useState } from "react";
import type { MessageKey } from "@lcsp/i18n";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import {
  DIFF_FILTER_LABEL_KEYS,
  DIFF_FILTER_ORDER,
  DIFF_FILTERS,
  RULE_SET_DIFF_PAGE_SIZE,
  type DiffFilter,
} from "../../config/rule-set-diff";
import type { RuleSetDiffPanelProps } from "../../types/rule-set-diff";
import {
  filterDiffEntries,
  shouldShowZeroOverlapNote,
} from "../../utils/rule-set-diff-state";
import { AdminPagination } from "../molecules/admin-pagination";
import { RuleSetDiffRuleRow } from "../molecules/rule-set-diff-rule-row";
import { RuleSetDiffSummary } from "../molecules/rule-set-diff-summary";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an Admin review exactly how a candidate Rule Set differs from its predecessor before trusting or publishing it.
 *
 * Business rules:
 * - Summary counts describe the entire server-computed diff. Each page shows matching entries in server order, up to the configured page size.
 * - When the two versions share no rule identifiers (overlap 0) while a base exists, warn that they were probably built from different catalogs, because every rule would otherwise look added or removed.
 * - When there is no base version, state that every rule is new instead of implying a comparison happened.
 *
 * Execution flow:
 * 1. Render the summary counts.
 * 2. Render either the no-base note or, for a zero-overlap comparison with entries, the zero-overlap warning.
 * 3. Filter the entries, then show the current page and offer navigation when there is more than one page.
 * 4. Start from the first page when a filter is selected.
 *
 * Failure cases:
 * - A filter with no matching entries shows the empty message. If refreshed data shortens the result, display the last available page for an out-of-range selection.
 *
 * Side effects:
 * - Filter and page changes are local. They do not fetch or persist data.
 */
export function RuleSetDiffPanel({ diff }: RuleSetDiffPanelProps) {
  const [filter, setFilter] = useState<DiffFilter>(DIFF_FILTERS.ALL);
  const [requestedPage, setRequestedPage] = useState(1);
  // Page over the filtered result so matching entries always fill the available slots.
  const matchingEntries = filterDiffEntries(diff.entries, filter);
  const totalPages = Math.max(
    1,
    Math.ceil(matchingEntries.length / RULE_SET_DIFF_PAGE_SIZE),
  );
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * RULE_SET_DIFF_PAGE_SIZE;
  const visibleEntries = matchingEntries.slice(
    offset,
    offset + RULE_SET_DIFF_PAGE_SIZE,
  );
  const hasBase = diff.baseRuleSetVersionId !== null;
  const showZeroOverlapNote = shouldShowZeroOverlapNote(diff);

  return (
    <section className="flex flex-col gap-4" data-testid="rule-set-diff-panel">
      <RuleSetDiffSummary
        added={diff.added}
        removed={diff.removed}
        changed={diff.changed}
        unchanged={diff.unchanged}
      />
      {hasBase ? null : (
        <Alert data-testid="diff-no-base">
          <AlertDescription>
            {t("pages.complianceRuleSets.diff.noBase")}
          </AlertDescription>
        </Alert>
      )}
      {showZeroOverlapNote ? (
        <Alert data-testid="diff-zero-overlap">
          <AlertDescription>
            {t("pages.complianceRuleSets.diff.zeroOverlapNote")}
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {DIFF_FILTER_ORDER.map((option) => (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={option === filter ? "default" : "outline"}
            aria-pressed={option === filter}
            data-testid={`diff-filter-${option}`}
            onClick={() => {
              // Start at the first match when the selected category changes.
              setFilter(option);
              setRequestedPage(1);
            }}
          >
            {t(DIFF_FILTER_LABEL_KEYS[option])}
          </Button>
        ))}
      </div>
      {visibleEntries.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("pages.complianceRuleSets.diff.empty")}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {visibleEntries.map((entry) => (
            <RuleSetDiffRuleRow key={entry.assessmentRuleId} entry={entry} />
          ))}
        </ul>
      )}
      <AdminPagination
        page={page}
        totalPages={totalPages}
        onPageChange={setRequestedPage}
      />
    </section>
  );
}
