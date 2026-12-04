"use client";

import { useState } from "react";
import { type AssessmentDiscoveryRunView } from "@lcsp/contracts/assessment-domain";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { LegalReferenceLink } from "../../types/selectable-rule-list.types";
import { copy } from "../../utils/conversation-copy";
import { RuleLegalReferences } from "./rule-legal-references";

type CandidateItem = Extract<
  AssessmentDiscoveryRunView["discovery"],
  { available: true }
>["discovery"]["preview"]["ruleCandidates"][number];

const SELECTED_AUDIT = "pages.assessmentWorkspace.selectedAudit." as const;
const SUGGESTED_RULES_PAGE_SIZE = 5;

export type SuggestedRuleDetail = {
  assessmentRuleId: string;
  concept: string;
  groupName?: string;
  legalReference?: string;
  legalReferences?: readonly LegalReferenceLink[];
  qualifiers?: readonly string[];
  investigationGoals?: readonly string[];
};

/**
 * Business purpose: Display Discovery-suggested legal rules aligned with the group rule selector.
 * Business rules:
 * - Suggestions remain investigative leads (`authorizesAssessment: false`) while allowing synchronized checkbox selection with the main rule picker.
 * - Each row mirrors the group rule row (checkbox, title, suggested badge, legal references, qualifiers, investigation goals, and source evidence).
 * Execution flow:
 * 1. Render candidate rows synchronized with `selectedIds` via `onToggleRule`.
 * 2. Render optional bulk "Select suggested rules" and "Load more" controls.
 * Failure cases:
 * - Candidate pagination errors and zero-candidate runs render explicit alerts/notices without implying non-applicability.
 * Side effects:
 * - Explicit clicks invoke `onToggleRule`, `onChooseCandidates`, or `onLoadMore`.
 */
export function SuggestedRuleList({
  candidates,
  totalCandidates,
  allPagesLoaded: _allPagesLoaded,
  hasNextPage,
  isFetchingNextPage,
  loadFailed,
  ruleNames,
  ruleDetails,
  hasRejectedContext: _hasRejectedContext,
  canChooseCandidates,
  selectableCandidateIds,
  selectedIds = [],
  onToggleRule,
  onChooseCandidates,
  onLoadMore,
}: {
  candidates: CandidateItem[];
  totalCandidates: number;
  allPagesLoaded: boolean;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  loadFailed: boolean;
  ruleNames: Map<string, string>;
  ruleDetails?: Map<string, SuggestedRuleDetail>;
  hasRejectedContext: boolean;
  canChooseCandidates: boolean;
  selectableCandidateIds: string[];
  selectedIds?: readonly string[];
  onToggleRule?: (assessmentRuleId: string) => void;
  onChooseCandidates: (assessmentRuleIds: string[]) => void;
  onLoadMore: () => void;
}) {
  const [page, setPage] = useState(0);
  const totalPages = Math.max(
    1,
    Math.ceil(candidates.length / SUGGESTED_RULES_PAGE_SIZE),
  );
  const currentPage = Math.min(page, totalPages - 1);
  const pagedCandidates = candidates.slice(
    currentPage * SUGGESTED_RULES_PAGE_SIZE,
    currentPage * SUGGESTED_RULES_PAGE_SIZE + SUGGESTED_RULES_PAGE_SIZE,
  );
  const remainingIds = selectableCandidateIds.filter(
    (id) => !selectedIds.includes(id),
  );
  return (
    <Card
      data-slot="suggested-rule-list"
      size="sm"
      className="gap-3 border-border bg-card py-3"
    >
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-0">
        <CardTitle className="text-base">
          {copy("ruleAudit.discovery.suggestedRulesTitle")} (
          {totalCandidates.toLocaleString()})
        </CardTitle>
        {totalCandidates > 0 &&
        canChooseCandidates &&
        selectableCandidateIds.length > 0 ? (
          <Button
            type="button"
            size="sm"
            disabled={remainingIds.length === 0}
            onClick={() => onChooseCandidates(remainingIds)}
          >
            {copy("ruleAudit.discovery.selectCandidateRules")}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-2.5">
        {loadFailed ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              {copy("ruleAudit.discovery.candidateLoadFailed")}
            </AlertDescription>
          </Alert>
        ) : null}

        {totalCandidates > 0 ? (
          <>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {pagedCandidates.map((candidate) => {
                const detail = ruleDetails?.get(candidate.assessmentRuleId);
                const concept =
                  detail?.concept ??
                  ruleNames.get(candidate.assessmentRuleId) ??
                  copy("ruleAudit.discovery.unavailableRule");
                const selected = selectedIds.includes(
                  candidate.assessmentRuleId,
                );
                return (
                  <li
                    key={candidate.assessmentRuleId}
                    data-rule-id={candidate.assessmentRuleId}
                    data-selected={selected ? "true" : "false"}
                    className={cn(
                      "space-y-2 p-3 transition-colors",
                      selected && "bg-brand-mint/35",
                    )}
                  >
                    <label className="flex cursor-pointer items-center gap-3 text-sm font-medium text-foreground">
                      <Checkbox
                        aria-label={`${concept} (${candidate.assessmentRuleId})`}
                        checked={selected}
                        disabled={!canChooseCandidates || !onToggleRule}
                        onCheckedChange={() =>
                          onToggleRule?.(candidate.assessmentRuleId)
                        }
                      />
                      <span className="min-w-0 flex flex-wrap items-center gap-2">
                        <span className="wrap-break-word">{concept}</span>
                        {detail?.groupName ? (
                          <Badge variant="outline" className="shrink-0 font-normal">
                            {detail.groupName}
                          </Badge>
                        ) : null}
                        <Badge variant="secondary" className="shrink-0">
                          {copy("ruleAudit.discovery.suggestedRulesBadgeSuggested")}
                        </Badge>
                      </span>
                    </label>
                    {detail?.legalReferences?.length ||
                    detail?.legalReference ? (
                      <div className="pl-7 text-xs font-normal text-muted-foreground">
                        <RuleLegalReferences
                          references={detail.legalReferences}
                          fallback={detail.legalReference}
                        />
                      </div>
                    ) : null}
                    {detail?.qualifiers?.length ||
                    detail?.investigationGoals?.length ? (
                      <dl className="flex flex-col gap-1.5 pl-7 text-xs font-normal text-muted-foreground">
                        {(["qualifiers", "investigationGoals"] as const).map(
                          (key) =>
                            detail[key]?.length ? (
                              <div key={key}>
                                <dt className="font-medium text-foreground/85">
                                  {resolveAppMessage(
                                    `${SELECTED_AUDIT}${key}` as MessageKey,
                                  )}
                                </dt>
                                <dd className="mt-0.5">
                                  <ul className="flex list-disc flex-col gap-0.5 pl-4">
                                    {detail[key].map((value, index) => (
                                      <li key={index}>{value}</li>
                                    ))}
                                  </ul>
                                </dd>
                              </div>
                            ) : null,
                        )}
                      </dl>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {totalPages > 1 || hasNextPage ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={currentPage === 0}
                  onClick={() => setPage((value) => Math.max(0, value - 1))}
                >
                  {copy("ruleAudit.discovery.evidencePrevious")}
                </Button>
                <span role="status" className="text-xs text-muted-foreground tabular-nums">
                  {copy("ruleAudit.discovery.evidencePage", {
                    current: currentPage + 1,
                    total: totalPages,
                  })}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={
                    (currentPage + 1 >= totalPages && !hasNextPage) ||
                    isFetchingNextPage
                  }
                  onClick={() => {
                    if (currentPage + 1 < totalPages) {
                      setPage((value) => value + 1);
                      return;
                    }
                    if (hasNextPage) {
                      onLoadMore();
                      setPage((value) => value + 1);
                    }
                  }}
                >
                  {copy("ruleAudit.discovery.evidenceNext")}
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            {copy("ruleAudit.discovery.noCandidates")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
