"use client";

import { useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  useAssessmentDiscoveryLatestQuery,
  useAssessmentDiscoveryCandidatesQuery,
  useStartAssessmentDiscovery,
} from "@/lib/api/assessment-discovery-queries";
import { useBillingWalletQuery } from "@/lib/api/billing-queries";
import {
  hasSpendableWalletBalance,
  isPaymentRequiredProblem,
} from "@/features/billing/utils/wallet-balance";
import { SETTINGS_SECTION_IDS } from "@/features/settings/types/settings.types";
import { openSettingsModal } from "@/features/settings/utils/open-settings-modal";
import {
  discoveryBatchHasFailure,
  discoveryBatchIsActive,
  selectDiscoveryRun,
} from "../../utils/discovery-runs";
import { copy } from "../../utils/conversation-copy";
import { DiscoveryRepositoryProgress } from "../molecules/discovery-repository-progress";
import {
  INSUFFICIENT_BALANCE_MODES,
  InsufficientBalanceNotice,
} from "../molecules/insufficient-balance-notice";
import {
  SuggestedRuleList,
  type SuggestedRuleDetail,
} from "../molecules/suggested-rule-list";

type RuleLabel = SuggestedRuleDetail;

/**
 * Business purpose: Present automatic repository preparation and candidate AI features before customer rule selection.
 * Business rules:
 * - Setup starts discovery automatically; only a recorded failure allows an explicit retry. Discovery never selects or decides a rule.
 * - Preview is bounded; missing and unlisted candidates cannot imply legal non-applicability.
 * - A failed request keeps its stable key for retry; a completed failed run uses a new key.
 * - Context questions are investigation leads for native Root HITL, not a second customer interview gate.
 * - Suggestions and source evidence are read-only in the details view.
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
  canSelect = false,
  selectedIds = [],
  onToggleRule,
  onChooseCandidates,
  onOpenTopUpModal,
}: {
  assessmentId: string;
  rules: RuleLabel[];
  canDiscover: boolean;
  canSelect?: boolean;
  selectedIds?: readonly string[];
  onToggleRule?: (assessmentRuleId: string) => void;
  onChooseCandidates?: (assessmentRuleIds: string[]) => void;
  onOpenTopUpModal?: () => void;
}) {
  const walletQuery = useBillingWalletQuery({ staleTime: 5_000 });
  const latest = useAssessmentDiscoveryLatestQuery(assessmentId);
  const start = useStartAssessmentDiscovery(assessmentId);
  const retryKey = useRef<string | null>(null);
  const [viewedKey, setViewedKey] = useState<string | null>(null);
  const [blockedWalletSnapshot, setBlockedWalletSnapshot] = useState<{
    snapshot: ReturnType<typeof useBillingWalletQuery>["data"];
  } | null>(null);

  const ruleNames = useMemo(
    () => new Map(rules.map((rule) => [rule.assessmentRuleId, rule.concept])),
    [rules],
  );
  const ruleDetails = useMemo(
    () => new Map(rules.map((rule) => [rule.assessmentRuleId, rule])),
    [rules],
  );
  // The batch may contain several independent repository scans; the viewed pin controls evidence and questions.
  const runs = latest.data?.available ? latest.data.runs : [];
  const run = selectDiscoveryRun(runs, viewedKey);
  const multiRepository = runs.length > 1;
  const candidatePages = useAssessmentDiscoveryCandidatesQuery(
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
  const allCandidatesLoaded =
    candidatePages.isSuccess &&
    !candidatePages.hasNextPage &&
    visibleCandidates.length === available?.ruleCandidateCount;
  const showStart = canDiscover && failed && !running;
  const noAi = available?.aiUseCaseCount === 0;
  const refreshedToFunded =
    blockedWalletSnapshot !== null &&
    walletQuery.isSuccess &&
    walletQuery.data !== blockedWalletSnapshot.snapshot &&
    hasSpendableWalletBalance(walletQuery.data);
  // Why: Show replacement content and top-up CTA during discovery when the customer has zero spendable balance or hits 402.
  // How: Check live wallet state first, or catch 402 PAYMENT_REQUIRED from POST /discovery-runs, and clear once wallet updates cleanly.
  // Invariant: Admins or non-loaded wallet queries never falsely trigger the customer insufficient-balance state.
  const insufficientBalance =
    (walletQuery.isSuccess && !hasSpendableWalletBalance(walletQuery.data)) ||
    (!refreshedToFunded &&
      (blockedWalletSnapshot !== null || isPaymentRequiredProblem(start.error)));

  function handleOpenTopUp() {
    if (onOpenTopUpModal) {
      onOpenTopUpModal();
      return;
    }
    openSettingsModal(SETTINGS_SECTION_IDS.billing);
  }

  /**
   * Business purpose: Retry failed automatic source preparation without altering rule selection.
   * Business rules:
   * - Only a failed, settled batch before audit selection may be retried; exact transport retries preserve their UUID.
   * - Requires positive wallet balance before submitting a customer discovery request.
   * Execution flow:
   * 1. Check spendable customer wallet balance (refetching if absent) and block with top-up notice if empty.
   * 2. Reuse or mint a stable retry key and submit the command.
   * 3. Clear that key only once the API accepts a durable run.
   * Failure cases:
   * - Empty balance or 402 PAYMENT_REQUIRED displays insufficient-balance replacement notice and top-up CTA.
   * - Other transport failures keep key and visible error without fabricating discovery.
   * Side effects:
   * - Starts one owner-authorized scanner run and refreshes discovery query state.
   */
  async function startDiscovery() {
    if (!showStart || start.isPending) return;
    const result = await walletQuery.refetch();
    const wallet = result.data ?? walletQuery.data;
    if (wallet && !hasSpendableWalletBalance(wallet)) {
      setBlockedWalletSnapshot({ snapshot: wallet });
      return;
    }
    setBlockedWalletSnapshot(null);
    retryKey.current ??= crypto.randomUUID();
    try {
      await start.mutateAsync(retryKey.current);
      setBlockedWalletSnapshot(null);
      retryKey.current = null;
    } catch (error) {
      if (isPaymentRequiredProblem(error)) {
        setBlockedWalletSnapshot({ snapshot: wallet });
      }
      // Stable key remains for an exact retry.
    }
  }

  return (
    <Card
      data-slot="assessment-discovery-overview"
      size="sm"
      className="gap-2.5 py-3"
    >
      <CardHeader className="gap-0 pb-0">
        <CardTitle className="text-base">
          {copy("ruleAudit.discovery.title")}
        </CardTitle>
        {/* Why: Omit the secondary discovery description note per UI cleanup request. */}
      </CardHeader>
      <CardContent className="space-y-3">
        {insufficientBalance ? (
          <InsufficientBalanceNotice
            mode={INSUFFICIENT_BALANCE_MODES.DISCOVERY}
            onTopUp={handleOpenTopUp}
          />
        ) : (
          <>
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
            <DiscoveryRepositoryProgress
              runs={runs}
              viewedKey={run?.repositoryKey ?? null}
              onView={setViewedKey}
            />
            {failed ? (
              <Alert role="status">
                <AlertDescription>
                  {copy("ruleAudit.discovery.failed")}
                </AlertDescription>
              </Alert>
            ) : null}

            {available ? (
              <div className="space-y-4 text-sm">
                {multiRepository ? (
                  <p className="text-muted-foreground">
                    {copy("ruleAudit.discovery.viewingRepository", {
                      repository: run?.repositoryKey ?? "",
                    })}
                  </p>
                ) : null}
                <dl
                  className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3 sm:grid-cols-4"
                  aria-label={copy("ruleAudit.discovery.resultsTitle")}
                >
                  {(
                    [
                      ["filesScanned", available.resourceUsage.filesScanned],
                      ["featuresDetected", available.aiUseCaseCount],
                      ["rulesSuggested", available.ruleCandidateCount],
                      ["coverageGaps", available.knownGapCount],
                    ] as const
                  ).map(([label, count]) => (
                    <div key={label} className="min-w-0 space-y-1">
                      <dt className="text-xs text-muted-foreground">
                        {copy(`ruleAudit.discovery.${label}`)}
                      </dt>
                      <dd className="text-xl font-semibold tabular-nums">
                        {count.toLocaleString()}
                      </dd>
                    </div>
                  ))}
                </dl>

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

                <SuggestedRuleList
                  candidates={visibleCandidates}
                  totalCandidates={available.ruleCandidateCount}
                  allPagesLoaded={allCandidatesLoaded}
                  hasNextPage={candidatePages.hasNextPage === true}
                  isFetchingNextPage={candidatePages.isFetchingNextPage}
                  loadFailed={candidatePages.isError}
                  ruleNames={ruleNames}
                  ruleDetails={ruleDetails}
                  hasRejectedContext={false}
                  canChooseCandidates={canSelect}
                  selectableCandidateIds={visibleCandidates.map(
                    (candidate) => candidate.assessmentRuleId,
                  )}
                  selectedIds={selectedIds}
                  onToggleRule={onToggleRule}
                  onChooseCandidates={onChooseCandidates ?? (() => {})}
                  onLoadMore={() => void candidatePages.fetchNextPage()}
                />
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
