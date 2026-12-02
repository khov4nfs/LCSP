"use client";

import { useState } from "react";
import { useAssessmentDiscoveryEvidenceQuery } from "@/lib/api/assessment-discovery-queries";
import {
  DISCOVERY_RULE_CANDIDATE_STATES,
  type AssessmentDiscoveryRunView,
} from "@lcsp/contracts/assessment-domain";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  SUGGESTED_RULE_BADGE_KINDS,
  resolveSuggestedRuleBadgeKind,
} from "../../utils/discovery-interaction";
import { copy } from "../../utils/conversation-copy";

type CandidateItem = Extract<
  AssessmentDiscoveryRunView["discovery"],
  { available: true }
>["discovery"]["preview"]["ruleCandidates"][number];

/**
 * Business purpose: Browse available excerpts and source coordinates one page at a time.
 * Business rules: Missing excerpts stay unavailable; matches are investigative leads.
 * Execution flow: Open disclosure, fetch the exact run/rule page, navigate previous/next.
 * Failure cases: Show loading or unavailable feedback instead of invented code.
 * Side effects: Owner-scoped read only.
 */
function CandidateEvidence({ assessmentId, runId, contentDigest, ruleId }: {
  assessmentId: string;
  runId: string;
  contentDigest: string;
  ruleId: string;
}) {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const query = useAssessmentDiscoveryEvidenceQuery(assessmentId, runId, ruleId, contentDigest, offset, open);
  const page = query.data;
  const file = page?.items[0];
  return (
    <details className="min-w-0 text-xs text-muted-foreground" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">{copy("ruleAudit.discovery.evidenceProvenanceTitle")}</summary>
      {open ? (
        <div className="mt-2 min-w-0 space-y-2">
          {query.isError ? <p role="alert">{copy("ruleAudit.discovery.error")}</p> :
            query.isPending ? <p role="status">{copy("ruleAudit.discovery.evidenceLoading")}</p> :
            page && file ? (
              <div className="min-w-0 overflow-hidden rounded-md border border-border bg-card">
                <div className="border-b border-border px-3 py-2 font-mono wrap-break-word">{file.path}</div>
                <div className="max-h-96 overflow-auto">
                  {file.ranges.map((range) => (
                    <div key={range.rangeId} className="border-b border-border last:border-b-0">
                      <p className="px-3 py-1 tabular-nums">{copy("ruleAudit.discovery.evidenceLines", { start: range.startLine, end: range.endLine })}</p>
                      {range.snippet ? (
                        <pre className="overflow-x-auto bg-muted/40 px-3 py-2 font-mono text-xs text-foreground"><code>{range.snippet}</code></pre>
                      ) : <p className="px-3 pb-2">{copy("ruleAudit.discovery.evidenceMissing")}</p>}
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2">
                  <Button type="button" variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset((value) => Math.max(0, value - 1))}>
                    {copy("ruleAudit.discovery.evidencePrevious")}
                  </Button>
                  <span role="status" className="tabular-nums">{copy("ruleAudit.discovery.evidencePage", { current: offset + 1, total: page.total })}</span>
                  <Button type="button" variant="outline" size="sm" disabled={page.nextOffset === null} onClick={() => { if (page.nextOffset !== null) setOffset(page.nextOffset); }}>
                    {copy("ruleAudit.discovery.evidenceNext")}
                  </Button>
                </div>
              </div>
            ) : <p>{copy("ruleAudit.discovery.evidenceMissing")}</p>}
        </div>
      ) : null}
    </details>
  );
}

const BADGE_CLASS_BY_KIND: Record<
  (typeof SUGGESTED_RULE_BADGE_KINDS)[keyof typeof SUGGESTED_RULE_BADGE_KINDS],
  string
> = {
  [SUGGESTED_RULE_BADGE_KINDS.confirmed]:
    "border-status-success-border bg-status-success-bg text-status-success",
  [SUGGESTED_RULE_BADGE_KINDS.review]:
    "border-status-warning-border bg-status-warning-bg text-status-warning",
  [SUGGESTED_RULE_BADGE_KINDS.needsContext]:
    "border-status-warning-border bg-status-warning-bg text-status-warning",
  [SUGGESTED_RULE_BADGE_KINDS.suggested]:
    "border-status-warning-border bg-status-warning-bg text-status-warning",
};

const BADGE_KEY_BY_KIND: Record<
  (typeof SUGGESTED_RULE_BADGE_KINDS)[keyof typeof SUGGESTED_RULE_BADGE_KINDS],
  string
> = {
  [SUGGESTED_RULE_BADGE_KINDS.confirmed]:
    "ruleAudit.discovery.suggestedRulesBadgeConfirmed",
  [SUGGESTED_RULE_BADGE_KINDS.review]:
    "ruleAudit.discovery.suggestedRulesBadgeReview",
  [SUGGESTED_RULE_BADGE_KINDS.needsContext]:
    "ruleAudit.discovery.suggestedRulesBadgeNeedsContext",
  [SUGGESTED_RULE_BADGE_KINDS.suggested]:
    "ruleAudit.discovery.suggestedRulesBadgeSuggested",
};

/**
 * Business purpose: Display Discovery-suggested legal rules separately from customer-selected or applicable rules.
 * Business rules:
 * - Suggestions are investigative leads (`authorizesAssessment: false`) and never grant applicability or start execution.
 * - Populating the customer's editable rule selection requires an explicit button click after all candidate pages load.
 * Execution flow:
 * 1. Render candidate list with status badges, rationale, and source evidence provenance.
 * 2. Render explicit "Select suggested rules" and "Load more" controls when permitted.
 * Failure cases:
 * - Candidate pagination errors and zero-candidate runs render explicit alerts/notices without implying non-applicability.
 * Side effects:
 * - Explicit clicks invoke `onChooseCandidates` or `onLoadMore`.
 */
export function SuggestedRuleList({
  candidates,
  totalCandidates,
  allPagesLoaded,
  hasNextPage,
  isFetchingNextPage,
  loadFailed,
  ruleNames,
  assessmentId,
  runId,
  contentDigest,
  hasRejectedContext,
  canChooseCandidates,
  selectableCandidateIds,
  selectedIds = [],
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
  assessmentId: string;
  runId: string;
  contentDigest: string;
  hasRejectedContext: boolean;
  canChooseCandidates: boolean;
  selectableCandidateIds: string[];
  selectedIds?: readonly string[];
  onChooseCandidates: (assessmentRuleIds: string[]) => void;
  onLoadMore: () => void;
}) {
  const remainingIds = selectableCandidateIds.filter((id) => !selectedIds.includes(id));
  const selectedCount = candidates.filter((candidate) => selectedIds.includes(candidate.assessmentRuleId)).length;
  return (
    <Card data-slot="suggested-rule-list" className="border-border bg-card">
      <CardHeader className="gap-1 pb-3">
        <CardTitle className="text-base">
          {copy("ruleAudit.discovery.suggestedRulesTitle")}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          {copy("ruleAudit.discovery.investigationOnly")}
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {loadFailed ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              {copy("ruleAudit.discovery.candidateLoadFailed")}
            </AlertDescription>
          </Alert>
        ) : null}

        {totalCandidates > 0 ? (
          <>
            <p className="text-xs font-medium text-muted-foreground">
              {copy(
                allPagesLoaded
                  ? "ruleAudit.discovery.allCandidates"
                  : "ruleAudit.discovery.preview",
                {
                  shown: candidates.length,
                  total: totalCandidates,
                },
              )}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground" role="status">{copy("ruleAudit.discovery.suggestedSelectedCount", { count: selectedCount })}</p>
              {canChooseCandidates && selectableCandidateIds.length > 0 ? (
                <Button type="button" size="sm" disabled={remainingIds.length === 0}
                  onClick={() => onChooseCandidates(remainingIds)}>
                  {copy("ruleAudit.discovery.selectCandidateRules")}
                </Button>
              ) : null}
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {candidates.map((candidate) => {
                const badgeKind = resolveSuggestedRuleBadgeKind({
                  candidateState: candidate.state,
                  supportingFactCount: candidate.supportingFactIds.length,
                  unresolvedConditionCount:
                    candidate.unresolvedConditions.length,
                  hasRejectedContext,
                });
                return (
                  <li
                    key={candidate.assessmentRuleId}
                    className="space-y-1.5 p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium text-foreground">
                        {ruleNames.get(candidate.assessmentRuleId) ?? copy("ruleAudit.discovery.unavailableRule")}
                      </p>
                      {selectedIds.includes(candidate.assessmentRuleId) ? <span className="text-xs font-medium text-primary">{copy("ruleAudit.discovery.suggestedSelected")}</span> : null}
                      <Badge
                        variant="outline"
                        className={BADGE_CLASS_BY_KIND[badgeKind]}
                      >
                        {copy(BADGE_KEY_BY_KIND[badgeKind])}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {candidate.state ===
                      DISCOVERY_RULE_CANDIDATE_STATES.needsContext
                        ? copy("ruleAudit.discovery.needsContext")
                        : copy("ruleAudit.discovery.candidate")}
                    </p>
                    <CandidateEvidence
                      key={`${runId}:${contentDigest}:${candidate.assessmentRuleId}`}
                      assessmentId={assessmentId}
                      runId={runId}
                      contentDigest={contentDigest}
                      ruleId={candidate.assessmentRuleId}
                    />
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              {hasNextPage ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isFetchingNextPage}
                  onClick={onLoadMore}
                >
                  {copy("ruleAudit.discovery.loadMore")}
                </Button>
              ) : null}
            </div>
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
