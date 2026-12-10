"use client";

import { useState } from "react";
import { Bell, Files } from "lucide-react";
import {
  LEGAL_DISCOVERY_ALERT_STATUSES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  LEGAL_DISCOVERY_JOB_KINDS,
  type AlertView,
  type CandidateView,
  type LegalDiscoveryCandidateStatus,
  type LegalDiscoverySource,
} from "@lcsp/contracts/legal-discovery";

import {
  PANEL_LOADING_LAYOUTS,
  PANEL_STATES,
  PanelState,
} from "@/components/molecules/panel-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useAcknowledgeLegalDiscoveryAlertMutation,
  useApproveLegalDiscoveryCandidateMutation,
  useDismissLegalDiscoveryCandidateMutation,
  useLegalDiscoveryAlertsQuery,
  useLegalDiscoveryCandidatesQuery,
  useLegalDiscoverySourceStatusQuery,
  usePromoteLegalDiscoveryCandidateMutation,
  useStartLegalDiscoveryBackfillMutation,
  useStopLegalDiscoveryBackfillMutation,
} from "@/lib/api/legal-discovery-queries";
import { useLegalLibraryVersionsQuery } from "@/lib/api/legal-library-version-queries";
import { resolveAppMessage } from "@/lib/i18n";

import {
  LEGAL_DISCOVERY_DEFAULT_FILTER,
  LEGAL_DISCOVERY_TABS,
} from "../../config/legal-discovery.config";
import {
  APPROVAL_OUTCOME_KINDS,
  CANDIDATE_ACTIONS_KINDS,
  type ApprovalOutcome,
  type CandidateActionKind,
} from "../../types/legal-discovery.types";
import { draftVersionLabel } from "../../utils/legal-discovery-display";
import { AlertRow } from "../molecules/alert-row";
import { ApproveCandidateDialog } from "../molecules/approve-candidate-dialog";
import { BackfillPanel } from "../molecules/backfill-panel";
import { CandidateFilters } from "../molecules/candidate-filters";
import { CandidateRow } from "../molecules/candidate-row";
import { SourceStatusStrip } from "../molecules/source-status-strip";

const t = resolveAppMessage;

type Tab = (typeof LEGAL_DISCOVERY_TABS)[keyof typeof LEGAL_DISCOVERY_TABS];

/**
 * Business purpose: Be the administrator's place to review new laws found in the official sources and library
 * documents that changed at their source, without anything entering the library on its own.
 *
 * Business rules:
 * - Two views: new laws (default: those awaiting review) and documents needing an update (open alerts).
 * - A law enters the library only when the administrator confirms; the confirmation names the draft it will go
 *   to and approval never activates a version. Dismissing, sending a filtered-out law to review and
 *   acknowledging an alert are single clicks.
 * - Source health (last successful run, current problem) is shown above the lists.
 * - Loading, error and empty states are explicit; nothing is fabricated while data is missing.
 *
 * Execution flow:
 * 1. Load source health, the candidates for the chosen status and, on the alerts view, the open alerts.
 * 2. Route each row action to its mutation; an approval first opens the confirmation dialog.
 * 3. After a decision the affected lists refresh through the query layer.
 *
 * Failure cases:
 * - A failed list shows an error state with retry; a failed decision shows a localized alert and leaves the
 *   lists as they were.
 *
 * Side effects:
 * - Executes read queries and, on the administrator's decision, the approve, dismiss, promote or acknowledge
 *   mutations.
 */
export function LegalDiscoveryPage() {
  const [tab, setTab] = useState<Tab>(LEGAL_DISCOVERY_TABS.candidates);
  const [filter, setFilter] = useState<LegalDiscoveryCandidateStatus>(
    LEGAL_DISCOVERY_DEFAULT_FILTER,
  );
  const [source, setSource] = useState<LegalDiscoverySource | null>(null);
  const [approving, setApproving] = useState<CandidateView | null>(null);
  const [actionFailed, setActionFailed] = useState(false);
  const [outcome, setOutcome] = useState<ApprovalOutcome | null>(null);

  const sources = useLegalDiscoverySourceStatusQuery();
  const candidates = useLegalDiscoveryCandidatesQuery(filter, source);
  const alerts = useLegalDiscoveryAlertsQuery(
    LEGAL_DISCOVERY_ALERT_STATUSES.open,
    tab === LEGAL_DISCOVERY_TABS.alerts,
  );
  const versions = useLegalLibraryVersionsQuery();
  const approve = useApproveLegalDiscoveryCandidateMutation();
  const dismiss = useDismissLegalDiscoveryCandidateMutation();
  const promote = usePromoteLegalDiscoveryCandidateMutation();
  const acknowledge = useAcknowledgeLegalDiscoveryAlertMutation();
  const startBackfill = useStartLegalDiscoveryBackfillMutation();
  const stopBackfill = useStopLegalDiscoveryBackfillMutation();

  const busy =
    approve.isPending ||
    dismiss.isPending ||
    promote.isPending ||
    acknowledge.isPending;
  const backfillState = sources.data?.items.find(
    (item) => item.jobKind === LEGAL_DISCOVERY_JOB_KINDS.backfill,
  );
  const scheduledJobs = (sources.data?.items ?? []).filter(
    (item) => item.jobKind !== LEGAL_DISCOVERY_JOB_KINDS.backfill,
  );
  const openDraft = versions.data?.openDraftVersionId
    ? versions.data.items.find(
        (item) => item.id === versions.data?.openDraftVersionId,
      )
    : undefined;

  /**
   * Business purpose: Run the administrator's chosen decision on a candidate.
   * Business rules: Approving or retrying opens the confirmation first; dismissing and sending to review run at once.
   * Execution flow: 1. Open the dialog for approve/retry. 2. Otherwise call the matching mutation.
   * Failure cases: A rejected mutation shows the localized failure alert.
   * Side effects: May send one decision request.
   */
  async function decide(action: CandidateActionKind, candidate: CandidateView) {
    setActionFailed(false);
    setOutcome(null);
    if (
      action === CANDIDATE_ACTIONS_KINDS.approve ||
      action === CANDIDATE_ACTIONS_KINDS.retry
    ) {
      setApproving(candidate);
      return;
    }
    try {
      if (action === CANDIDATE_ACTIONS_KINDS.dismiss)
        await dismiss.mutateAsync(candidate.id);
      else await promote.mutateAsync(candidate.id);
    } catch {
      setActionFailed(true);
    }
  }

  /**
   * Business purpose: Add the confirmed law to the library draft.
   * Business rules: The server decides the draft and the outcome; the dialog closes when the request ends. The
   * administrator is always told the outcome: a failed import moves the view to the failed list, where the
   * reason and a retry are shown, so a failure never just disappears from the review queue.
   * Execution flow: 1. Send the approval. 2. Report success, or switch to the failed list with a failure notice. 3. Close the dialog either way.
   * Failure cases: A rejected approval shows the localized failure alert; an import failure is reported as the failure notice.
   * Side effects: Sends one approval request.
   */
  async function confirmApprove(candidate: CandidateView) {
    setActionFailed(false);
    setOutcome(null);
    try {
      const result = await approve.mutateAsync(candidate.id);
      if (result.status === STATUS.importFailed) {
        setTab(LEGAL_DISCOVERY_TABS.candidates);
        setFilter(STATUS.importFailed);
        setOutcome({ kind: APPROVAL_OUTCOME_KINDS.failed });
      } else if (result.status === STATUS.imported) {
        setOutcome({ kind: APPROVAL_OUTCOME_KINDS.imported });
      }
    } catch {
      setActionFailed(true);
    } finally {
      setApproving(null);
    }
  }

  /**
   * Business purpose: Start, resume or stop the VBPL backfill as the administrator chose.
   * Business rules: The server decides whether the request is allowed; the panel only reports the outcome.
   * Execution flow: 1. Send the request. 2. Show the failure alert when it is refused.
   * Failure cases: A refused or failed request shows the localized failure alert and leaves the panel as it was.
   * Side effects: Sends one backfill control request.
   */
  async function controlBackfill(mutation: {
    mutateAsync: () => Promise<unknown>;
  }) {
    setActionFailed(false);
    try {
      await mutation.mutateAsync();
    } catch {
      setActionFailed(true);
    }
  }

  /**
   * Business purpose: Mark an update alert as seen.
   * Business rules: Acknowledging only hides the alert; the library is untouched.
   * Execution flow: 1. Send the acknowledgement.
   * Failure cases: A rejected request shows the localized failure alert.
   * Side effects: Sends one acknowledgement request.
   */
  async function acknowledgeAlert(alert: AlertView) {
    setActionFailed(false);
    try {
      await acknowledge.mutateAsync(alert.id);
    } catch {
      setActionFailed(true);
    }
  }

  const list = tab === LEGAL_DISCOVERY_TABS.candidates ? candidates : alerts;
  const isCandidates = tab === LEGAL_DISCOVERY_TABS.candidates;

  return (
    <div
      className="flex flex-col gap-6 pb-12"
      data-component="LegalDiscoveryPage"
    >
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">
          {t("pages.legalDiscovery.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t("pages.legalDiscovery.description")}
        </p>
      </header>

      <SourceStatusStrip items={scheduledJobs} />

      {sources.data?.backfillEnabled ? (
        <BackfillPanel
          state={backfillState}
          busy={startBackfill.isPending || stopBackfill.isPending}
          onStart={() => void controlBackfill(startBackfill)}
          onStop={() => void controlBackfill(stopBackfill)}
        />
      ) : null}

      {/* Tabs navigate between queues. Candidate filters only narrow the document queue. */}
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as Tab)}
        className="flex flex-col gap-3"
      >
        <TabsList aria-label={t("pages.legalDiscovery.title")}>
          <TabsTrigger
            value={LEGAL_DISCOVERY_TABS.candidates}
            className="gap-2 px-3 sm:px-4"
          >
            <Files aria-hidden="true" className="size-4" />
            {t("pages.legalDiscovery.tabs.candidates")}
          </TabsTrigger>
          <TabsTrigger
            value={LEGAL_DISCOVERY_TABS.alerts}
            className="gap-2 px-3 sm:px-4"
          >
            <Bell aria-hidden="true" className="size-4" />
            {t("pages.legalDiscovery.tabs.alerts")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value={tab} className="flex flex-col gap-4 pt-0">
          {isCandidates ? (
            <CandidateFilters
              status={filter}
              source={source}
              onStatusChange={(status) => {
                setOutcome(null);
                setFilter(status);
              }}
              onSourceChange={setSource}
              onReset={() => {
                setOutcome(null);
                setFilter(LEGAL_DISCOVERY_DEFAULT_FILTER);
                setSource(null);
              }}
            />
          ) : null}

          {outcome ? (
            <Alert
              variant={
                outcome.kind === APPROVAL_OUTCOME_KINDS.failed
                  ? "destructive"
                  : "default"
              }
            >
              <AlertDescription>
                {t(
                  outcome.kind === APPROVAL_OUTCOME_KINDS.failed
                    ? "pages.legalDiscovery.outcomes.importFailed"
                    : "pages.legalDiscovery.outcomes.imported",
                )}
              </AlertDescription>
            </Alert>
          ) : null}

          {actionFailed ? (
            <Alert variant="destructive">
              <AlertDescription>
                {t("pages.legalDiscovery.errors.actionFailed")}
              </AlertDescription>
            </Alert>
          ) : null}

          {list.isPending ? (
            <PanelState
              state={PANEL_STATES.loading}
              loadingLayout={PANEL_LOADING_LAYOUTS.blocks}
            />
          ) : list.isError ? (
            <PanelState
              state={PANEL_STATES.error}
              description={t(
                isCandidates
                  ? "pages.legalDiscovery.candidates.loadFailed"
                  : "pages.legalDiscovery.alerts.loadFailed",
              )}
              actionLabel={t("pages.legalDiscovery.actions.tryAgain")}
              onAction={() => void list.refetch()}
            />
          ) : list.data.items.length === 0 ? (
            <PanelState
              state={PANEL_STATES.empty}
              title={t(
                isCandidates
                  ? "pages.legalDiscovery.candidates.emptyTitle"
                  : "pages.legalDiscovery.alerts.emptyTitle",
              )}
              description={t(
                isCandidates
                  ? "pages.legalDiscovery.candidates.emptyDescription"
                  : "pages.legalDiscovery.alerts.emptyDescription",
              )}
            />
          ) : isCandidates ? (
            <>
              <ul className="flex flex-col gap-3">
                {(candidates.data?.items ?? []).map((candidate) => (
                  <CandidateRow
                    key={candidate.id}
                    candidate={candidate}
                    busy={busy}
                    onAction={(action, row) => void decide(action, row)}
                  />
                ))}
              </ul>
              {candidates.hasNextPage ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={candidates.isFetchingNextPage}
                    onClick={() => void candidates.fetchNextPage()}
                  >
                    {t("pages.legalDiscovery.candidates.showMore")}
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <ul className="flex flex-col gap-3">
              {(alerts.data?.items ?? []).map((alert) => (
                <AlertRow
                  key={alert.id}
                  alert={alert}
                  busy={busy}
                  onAcknowledge={(row) => void acknowledgeAlert(row)}
                />
              ))}
            </ul>
          )}
        </TabsContent>
      </Tabs>

      <ApproveCandidateDialog
        candidate={approving}
        openDraftLabel={
          versions.isSuccess
            ? openDraft
              ? draftVersionLabel(openDraft.version)
              : null
            : undefined
        }
        pending={approve.isPending}
        onConfirm={(candidate) => void confirmApprove(candidate)}
        onCancel={() => setApproving(null)}
      />
    </div>
  );
}
