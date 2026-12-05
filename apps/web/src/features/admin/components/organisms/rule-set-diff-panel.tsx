"use client";

import { useMemo, useState } from "react";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
} from "@lcsp/contracts/assessment-domain";
import { useAppLocale } from "@/components/providers/locale-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import {
  DIFF_FILTER_LABEL_KEYS,
  DIFF_FILTER_ORDER,
  DIFF_FILTERS,
  DIFF_UNGROUPED,
  RULE_SET_DIFF_PAGE_SIZE,
  type DiffFilter,
} from "../../config/rule-set-diff";
import type { RuleSetDiffPanelProps } from "../../types/rule-set-diff";
import { filterDiffEntries } from "../../utils/rule-set-diff-state";
import { AdminPagination } from "../molecules/admin-pagination";
import { RuleSetDiffRuleRow } from "../molecules/rule-set-diff-rule-row";
import { RuleSetDiffSummary } from "../molecules/rule-set-diff-summary";
import { RuleSetGroupTabs } from "../molecules/rule-set-group-tabs";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an Admin review exactly how a candidate Rule Set differs from its predecessor before trusting or publishing it.
 *
 * Business rules:
 * - Summary counts describe the entire server-computed diff. Matching entries appear in taxonomy order by group and retain server order within each group.
 * - Group choices come from changed rows, including the predecessor's group for removed rules and an Ungrouped choice for legacy rows.
 * - The group sidebar counts every change in each group. The change-type filter controls the selected group's results.
 * - When there is no base version, state that every rule is new instead of implying a comparison happened.
 *
 * Execution flow:
 * 1. Render the summary counts.
 * 2. Explain when no previous version exists.
 * 3. Select the first populated group by default and paginate its matching changes.
 * 4. Reset paging when selecting a group or change type. Open details from the predecessor for removed rules and from the candidate for other changes.
 *
 * Failure cases:
 * - A filter with no matching entries shows the empty message. If refreshed data shortens the result, display the last available page for an out-of-range selection.
 *
 * Side effects:
 * - Filter and page changes are local. They do not fetch or persist data.
 */
export function RuleSetDiffPanel({ diff }: RuleSetDiffPanelProps) {
  const locale = useAppLocale();
  const [filter, setFilter] = useState<DiffFilter>(DIFF_FILTERS.ALL);
  const [group, setGroup] = useState<string>();
  const [requestedPage, setRequestedPage] = useState(1);
  // Use the diff's historical group values so removed rules can be found in their original group.
  const groupItems = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of diff.entries) {
      const groupId = entry.mainGroup ?? DIFF_UNGROUPED;
      counts.set(groupId, (counts.get(groupId) ?? 0) + 1);
    }
    return [
      ...Object.values(RULE_CATALOG_GROUP_IDS)
        .filter((id) => counts.has(id))
        .map((id) => ({
          value: id,
          count: counts.get(id) ?? 0,
          label:
            RULE_CATALOG_GROUP_DEFINITIONS[id][
              locale === "vi" ? "nameVi" : "nameEn"
            ],
        })),
      ...(counts.has(DIFF_UNGROUPED)
        ? [
            {
              value: DIFF_UNGROUPED,
              count: counts.get(DIFF_UNGROUPED) ?? 0,
              label: resolveMessage(
                locale,
                "pages.complianceRuleSets.groups.ungrouped",
              ),
            },
          ]
        : []),
    ].map((item) => ({
      ...item,
      countLabel: formatAppMessage(
        "pages.complianceRuleSets.diff.groupChangeCount",
        {
          count: item.count,
        },
      ),
    }));
  }, [diff.entries, locale]);
  // Keep one actual group active so the comparison opens like grouped rule review.
  const activeGroup =
    groupItems.find(({ value }) => value === group) ?? groupItems[0];
  const matchingEntries = filterDiffEntries(
    diff.entries,
    filter,
    activeGroup?.value,
  );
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

  return (
    <section className="flex flex-col gap-4" data-testid="rule-set-diff-panel">
      <RuleSetDiffSummary
        added={diff.added}
        removed={diff.removed}
        changed={diff.changed}
        unchanged={diff.unchanged}
      />
      {/* An existing predecessor uses the same summary and filters regardless of rule overlap. */}
      {hasBase ? null : (
        <Alert data-testid="diff-no-base">
          <AlertDescription>
            {t("pages.complianceRuleSets.diff.noBase")}
          </AlertDescription>
        </Alert>
      )}
      {/* Use the same navigation as grouped review and reset paging when the group changes. */}
      {activeGroup ? (
        <RuleSetGroupTabs
          summary={t("pages.complianceRuleSets.diff.groupsSummary")}
          items={groupItems}
          value={activeGroup.value}
          onValueChange={(value) => {
            setGroup(value);
            setRequestedPage(1);
          }}
        >
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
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
            <section className="min-w-0 rounded-xl border bg-card p-3 sm:p-4">
              <h2 className="mb-3 text-base font-semibold wrap-break-word">
                {activeGroup.label}
              </h2>
              {visibleEntries.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("pages.complianceRuleSets.diff.empty")}
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {visibleEntries.map((entry) => (
                    <RuleSetDiffRuleRow
                      key={entry.assessmentRuleId}
                      entry={entry}
                      versionId={
                        entry.kind === DIFF_FILTERS.REMOVED
                          ? diff.baseRuleSetVersionId
                          : diff.candidateRuleSetVersionId
                      }
                    />
                  ))}
                </ul>
              )}
            </section>
            <AdminPagination
              page={page}
              totalPages={totalPages}
              onPageChange={setRequestedPage}
            />
          </div>
        </RuleSetGroupTabs>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("pages.complianceRuleSets.diff.empty")}
        </p>
      )}
    </section>
  );
}
