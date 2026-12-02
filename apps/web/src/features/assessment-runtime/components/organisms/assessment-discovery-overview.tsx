"use client";

import { useMemo, useRef, useState } from "react";
import { DISCOVERY_RULE_CANDIDATE_STATES } from "@lcsp/contracts/assessment-domain";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  useAssessmentDiscoveryLatestQuery,
  useAssessmentDiscoveryCandidatesQuery,
  useAssessmentDiscoveryUseCasesQuery,
  useStartAssessmentDiscovery,
} from "@/lib/api/assessment-discovery-queries";
import { discoveryBatchHasFailure, discoveryBatchIsActive, selectDiscoveryRun } from "../../utils/discovery-runs";
import { copy } from "../../utils/conversation-copy";
import { DiscoveryRepositoryProgress } from "../molecules/discovery-repository-progress";
import { SuggestedRuleList } from "../molecules/suggested-rule-list";
import { useWorkspaceRuntime } from "@/features/workspace/components/organisms/workspace-runtime-provider";

type RuleLabel = {
  assessmentRuleId: string;
  concept: string;
};

/**
 * Business purpose: Present automatic repository preparation and candidate AI features before customer rule selection.
 * Business rules:
 * - Setup starts discovery automatically; only a recorded failure allows an explicit retry. Discovery never selects or decides a rule.
 * - Preview is bounded; missing and unlisted candidates cannot imply legal non-applicability.
 * - A failed request keeps its stable key for retry; a completed failed run uses a new key.
 * - Context questions are investigation leads for native Root HITL, not a second customer interview gate.
 * - Suggestions may populate the customer's editable selection only on explicit click after all candidate pages load, never authorize an audit.
 * Execution flow:
 * 1. Restore latest pin-bound run, allowing refresh and server-side polling during a scan.
 * 2. Permit a failed preparation to be retried before an audit exists.
 * 3. Show source use cases, coverage limitations and non-authoritative rule suggestions.
 * 4. Display worker text from the owner-scoped SSE snapshot for the viewed Discovery run.
 * Failure cases:
 * - API, ownership, worker, no-AI, and incomplete-coverage failures are explicit without fabricated results.
 * Side effects:
 * - May enqueue one deterministic scan; never creates a rule audit or compliance decision.
 */
export function AssessmentDiscoveryOverview({
  assessmentId,
  rules,
  canDiscover,
  canChooseCandidates,
  onChooseCandidates,
}: {
  assessmentId: string;
  rules: RuleLabel[];
  canDiscover: boolean;
  canChooseCandidates: boolean;
  onChooseCandidates: (assessmentRuleIds: string[], options: { merge: boolean }) => void;
}) {
  const latest = useAssessmentDiscoveryLatestQuery(assessmentId);
  const { discoveryStreamEvents } = useWorkspaceRuntime();
  const start = useStartAssessmentDiscovery(assessmentId);
  const retryKey = useRef<string | null>(null);
  const [viewedKey, setViewedKey] = useState<string | null>(null);

  const ruleNames = useMemo(
    () => new Map(rules.map((rule) => [rule.assessmentRuleId, rule.concept])),
    [rules],
  );
  // The batch may contain several independent repository scans; the viewed pin controls evidence and questions.
  const runs = latest.data?.available ? latest.data.runs : [];
  const run = selectDiscoveryRun(runs, viewedKey);
  // The workspace SSE delivers snapshots, so scope text to this assessment and run before rendering.
  const messages = discoveryStreamEvents
    .filter((event) => event.assessmentId === assessmentId && event.runId === run?.runId && event.text)
    .sort((left, right) => left.sequence - right.sequence);
  const multiRepository = runs.length > 1;
  const candidatePages = useAssessmentDiscoveryCandidatesQuery(
    assessmentId,
    run?.runId ?? null,
    run?.discovery.available === true,
  );
  const useCasePages = useAssessmentDiscoveryUseCasesQuery(
    assessmentId,
    run?.runId ?? null,
    run?.discovery.available === true,
  );
  const running = discoveryBatchIsActive(runs);
  const failed = discoveryBatchHasFailure(runs);
  const available = run?.discovery.available ? run.discovery.discovery : null;
  const visibleCandidates =
    candidatePages.data?.pages.flatMap((page) => page.items) ??
    available?.preview.ruleCandidates ??
    [];
  const useCases =
    useCasePages.data?.pages.flatMap((page) => page.items) ??
    available?.preview.aiUseCases ??
    [];
  const allCandidatesLoaded =
    candidatePages.isSuccess &&
    !candidatePages.hasNextPage &&
    visibleCandidates.length === available?.ruleCandidateCount;
  const selectableCandidateIds = allCandidatesLoaded
    ? visibleCandidates
        .filter(
          (candidate) =>
            candidate.state === DISCOVERY_RULE_CANDIDATE_STATES.candidate &&
            rules.some(
              (rule) => rule.assessmentRuleId === candidate.assessmentRuleId,
            ),
        )
        .map((candidate) => candidate.assessmentRuleId)
    : [];
  const showStart = canDiscover && failed && !running;
  const noAi = available?.aiUseCaseCount === 0;
  const interrupted = Boolean(available && (available.knownGapCount > 0 || available.coverageImpact.truncated));

  /**
   * Business purpose: Retry failed automatic source preparation without altering rule selection.
   * Business rules:
   * - Only a failed, settled batch before audit selection may be retried; exact transport retries preserve their UUID.
   * Execution flow:
   * 1. Reuse or mint a stable retry key and submit the command.
   * 2. Clear that key only once the API accepts a durable run.
   * Failure cases:
   * - Preserve key and visible error on transport failure; no optimistic discovery is fabricated.
   * Side effects:
   * - Starts one owner-authorized scanner run and refreshes discovery query state.
   */
  async function startDiscovery() {
    if (!showStart || start.isPending) return;
    retryKey.current ??= crypto.randomUUID();
    try {
      await start.mutateAsync(retryKey.current);
      retryKey.current = null;
    } catch {
      // Stable key remains for an exact retry.
    }
  }

  return (
    <Card data-slot="assessment-discovery-overview">
      <CardHeader className="gap-1 pb-3">
        <CardTitle className="text-base">
          {copy("ruleAudit.discovery.title")}
        </CardTitle>
        <CardDescription>
          {copy("ruleAudit.discovery.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {showStart ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={start.isPending}
            onClick={() => void startDiscovery()}
          >
            {copy("ruleAudit.discovery.retry")}
          </Button>
        ) : null}
        {latest.isError || start.isError ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              {copy("ruleAudit.discovery.error")}
            </AlertDescription>
          </Alert>
        ) : null}
        {/* The repository progress message owns queued and scanning feedback after the API responds. */}
        {latest.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            {copy("ruleAudit.discovery.loadingMessage")}
          </p>
        ) : null}
        <DiscoveryRepositoryProgress runs={runs} viewedKey={run?.repositoryKey ?? null} onView={setViewedKey} />
        <div role="log" aria-label={copy("ruleAudit.discovery.title")} className="space-y-2 text-sm">
          {messages.map((message) => <p key={message.eventId}>{message.text}</p>)}
        </div>
        {failed ? (
          <Alert role="status">
            <AlertDescription>
              {copy("ruleAudit.discovery.failed")}
            </AlertDescription>
          </Alert>
        ) : null}

        {available ? (
          <div className="space-y-4 text-sm">
            {multiRepository ? <p className="text-muted-foreground">{copy("ruleAudit.discovery.viewingRepository", { repository: run?.repositoryKey ?? "" })}</p> : null}
            <p role="status" className="text-muted-foreground">
              {copy("ruleAudit.discovery.summary", {
                useCases: available.aiUseCaseCount,
                candidates: available.ruleCandidateCount,
                gaps: available.knownGapCount,
              })}
            </p>

            {noAi ? (
              <Alert role="status">
                <AlertDescription>
                  <span className="font-medium">
                    {copy("ruleAudit.discovery.noAiTitle")}
                  </span>{" "}
                  {copy("ruleAudit.discovery.noAiBody")}
                </AlertDescription>
              </Alert>
            ) : null}

            {interrupted ? (
              <Alert role="status">
                <AlertDescription>
                  {copy("ruleAudit.discovery.interruptedWarning", {
                    gaps: available.knownGapCount,
                  })}
                </AlertDescription>
              </Alert>
            ) : null}

            {useCasePages.isError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>
                  {copy("ruleAudit.discovery.error")}
                </AlertDescription>
              </Alert>
            ) : null}

            {/* Discovery findings guide Root; no pre-audit answer or approval is required. */}
            {useCases.length > 0 ? (
              <ul className="space-y-1">
                {useCases.map((useCase) => (
                  <li key={useCase.useCaseId}>{useCase.name}</li>
                ))}
              </ul>
            ) : null}
            {useCasePages.hasNextPage ? (
              <Button type="button" variant="outline" size="sm"
                disabled={useCasePages.isFetchingNextPage}
                onClick={() => void useCasePages.fetchNextPage()}>
                {copy("ruleAudit.discovery.loadMore")}
              </Button>
            ) : null}

            <SuggestedRuleList
              candidates={visibleCandidates}
              totalCandidates={available.ruleCandidateCount}
              allPagesLoaded={allCandidatesLoaded}
              hasNextPage={candidatePages.hasNextPage === true}
              isFetchingNextPage={candidatePages.isFetchingNextPage}
              loadFailed={candidatePages.isError}
              ruleNames={ruleNames}
              previewRanges={available.preview.ranges}
              hasRejectedContext={false}
              canChooseCandidates={canChooseCandidates}
              selectableCandidateIds={selectableCandidateIds}
              onChooseCandidates={(ids) => onChooseCandidates(ids, { merge: multiRepository })}
              onLoadMore={() => void candidatePages.fetchNextPage()}
            />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
