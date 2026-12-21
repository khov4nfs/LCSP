"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ASSESSMENT_AUDIT_MODES,
  RULE_AUDIT_STATUSES,
} from "@lcsp/contracts/assessment-domain";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
} from "@lcsp/contracts/assessment";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { LoadingText } from "@/components/atoms/loading-text";
import type { MessageKey } from "@lcsp/i18n";
import { formatAssessmentDisplayName } from "@/lib/format-assessment-name";
import { resolveAppMessage } from "@/lib/i18n";
import { assessmentDomainKeys, useRepositorySetupQuery } from "@/lib/api/assessment-domain-queries";
import { ruleAuditKeys, useRuleAuditCatalogQuery, useRuleAuditRequestQuery } from "@/lib/api/rule-audit-queries";
import { RepositorySetupStep } from "@/features/assessment-flow/components/organisms/repository-setup-step";
import { useWorkspaceRuntime } from "@/features/workspace/components/organisms/workspace-runtime-provider";
import { useAssessmentConversation } from "../../hooks/use-assessment-conversation";
import { useAssessmentPageLocation } from "../../hooks/use-assessment-page-location";
import { useStructuredAnswerSubmit } from "../../hooks/use-structured-answer-submit";
import { ASSESSMENT_PAGE_VIEWS } from "../../config/assessment-page-views";
import {
  CUSTOMER_ASSESSMENT_STATES,
  RUN_IN_PROGRESS_STATES,
} from "../../config/customer-assessment-states";
import { CompareAssessmentLink } from "@/features/assessment-comparison/components/molecules/compare-assessment-link";
import { canOfferReassessOnAssessmentPage } from "@/features/assessment-reassessment/utils/reassessment-eligibility";
import { ReassessLink } from "../molecules/assessment-report-actions";
import { copy } from "../../utils/conversation-copy";
import { customerAssessmentState } from "../../utils/customer-assessment-state";
import { summarizePreviousResults } from "../../utils/previous-result";
import { legalReferenceLabels } from "../../utils/rule-selection";
import { AssessmentInteractionBar } from "../molecules/assessment-interaction-bar";
import { AssessmentScopeBanner } from "../molecules/assessment-scope-banner";
import { AssessmentRuntimeControls } from "../molecules/assessment-runtime-controls";
import { AssessmentOutcomeSummary } from "./assessment-outcome-summary";
import {
  ASSESSMENT_WORKSPACE_TABS,
  AssessmentWorkspaceLayout,
  type AssessmentWorkspaceTab,
} from "./assessment-workspace-layout";
import { AssessmentProvenanceView } from "./assessment-provenance-view";
import { AssessmentWorkspaceReportPanel } from "./assessment-workspace-report-panel";
import { FindingList } from "./finding-list";
import { SourceEvidenceDetail } from "./source-evidence-detail";
import { InformationRequestsPanel } from "./information-requests-panel";
import { RuleAuditPicker, RULE_AUDIT_PICKER_MODES } from "./rule-audit-picker";
import { ReassessmentOriginBanner } from "@/features/assessment-reassessment/components/molecules/reassessment-origin-banner";

/**
 * Business purpose: Coordinate the customer Assessment Decision Workspace tabs, URL location synchronization, and runtime status panels for one assessment.
 * Business rules:
 * - A cancelled assessment offers a fresh setup because deleted runtime data cannot be resumed.
 * - Overview, Information requests, Findings, Source & evidence, and Report tabs share the same owner-authorized assessment projection.
 * - Workspace header keeps Pause/Resume runtime controls accessible across all tabs for active or paused runs regardless of audit mode.
 * - Completed report artifacts, downloads, and interim report previews belong exclusively inside the dedicated Report tab rather than the bottom of Information requests.
 * Execution flow:
 * 1. Load assessment detail, repository setup, requests, events, and rule catalog state.
 * 2. Compute customer-facing state, outcome counts, and deep-link tab selection.
 * 3. Render workspace layout tabs, runtime controls when active, and the matching tab panel.
 * Failure cases:
 * - Loading or query errors render status indicators or retryable alerts without losing URL state.
 * Side effects:
 * - Subscribes to live workspace runtime invalidations and routes tab navigation into URL search parameters.
 */
export function AssessmentChatView({
  assessmentId,
  targetRequestId,
}: {
  assessmentId: string;
  targetRequestId?: string;
}) {
  const { detail, requests, events, projection } =
    useAssessmentConversation(assessmentId);
  const setupQuery = useRepositorySetupQuery(assessmentId);
  // The tab and the standalone pages (selection, progress) live in the URL so Back, refresh and shared links keep the place.
  const { location, navigate, land } = useAssessmentPageLocation(
    Boolean(targetRequestId),
  );
  const view = location.view;
  // Older selection and progress links open the same workspace tab as new navigation.
  const activeTab =
    view === ASSESSMENT_PAGE_VIEWS.PROGRESS
      ? ASSESSMENT_WORKSPACE_TABS.progress
      : view === ASSESSMENT_PAGE_VIEWS.SELECT
        ? ASSESSMENT_WORKSPACE_TABS.select
        : location.tab;
  const setActiveTab = (tab: AssessmentWorkspaceTab) => navigate({ tab });
  // A finding opened from the run cards ("Review result") is preselected in the findings list.
  const [focusRuleId, setFocusRuleId] = useState<string | null>(null);
  const ruleCatalog = useRuleAuditCatalogQuery(assessmentId);
  const currentRun = useRuleAuditRequestQuery(assessmentId, ruleCatalog.data?.latestRequestId ?? null);
  // Keep decision and request views fresh even on tabs where the progress panel is unmounted.
  const currentRunSnapshot = currentRun.data
    ? JSON.stringify([currentRun.data.requestId, currentRun.data.status, currentRun.data.rules.map(({ progress, decisionId }) => [progress, decisionId])])
    : undefined;
  const openedActiveRun = useRef(false);
  const workspace = useWorkspaceRuntime();
  const client = useQueryClient();
  const sequence =
    workspace.getAssessmentRuntime(assessmentId).canonicalAssessment?.runtime
      ?.eventSequence;
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ["assessment", assessmentId] });
    void client.invalidateQueries({
      queryKey: ["assessment-runtime-control", assessmentId],
    });
  }, [client, assessmentId, sequence]);

  useEffect(() => {
    if (!currentRunSnapshot) return;
    for (const queryKey of [
      ruleAuditKeys.catalog(assessmentId),
      assessmentDomainKeys.detail(assessmentId),
      assessmentDomainKeys.requests(assessmentId),
    ]) void client.invalidateQueries({ queryKey });
  }, [client, assessmentId, currentRunSnapshot]);

  // Landing, once, when the URL names no place: a run in progress opens its progress page (Figma 77), and a run that
  // waits for the customer opens the Information requests tab, because that is where the question is answered.
  const latestRunStatus = currentRun.data?.status ?? ruleCatalog.data?.latestRequestStatus ?? null;
  const requestsPending = requests.isPending;
  const hasOpenRequest = (requests.data?.requests ?? []).some(
    (request) => request.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
  );
  useEffect(() => {
    if (openedActiveRun.current || !latestRunStatus) return;
    if (location.explicit || targetRequestId) {
      openedActiveRun.current = true;
      return;
    }
    if (latestRunStatus === RULE_AUDIT_STATUSES.WAITING_FOR_CUSTOMER) {
      // Wait for the requests so a waiting run lands where its question is.
      if (requestsPending) return;
      openedActiveRun.current = true;
      land(
        hasOpenRequest
          ? { tab: ASSESSMENT_WORKSPACE_TABS.requests }
          : { tab: ASSESSMENT_WORKSPACE_TABS.progress },
      );
      return;
    }
    openedActiveRun.current = true;
    if (
      latestRunStatus === RULE_AUDIT_STATUSES.QUEUED ||
      latestRunStatus === RULE_AUDIT_STATUSES.RUNNING
    )
      land({ tab: ASSESSMENT_WORKSPACE_TABS.progress });
  }, [
    latestRunStatus,
    requestsPending,
    hasOpenRequest,
    location.explicit,
    targetRequestId,
    land,
  ]);

  useEffect(() => {
    if (!targetRequestId) return;
    const el = document.querySelector<HTMLElement>(
      `[data-human-request="${targetRequestId}"]`,
    );
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.focus();
    }
  }, [targetRequestId, projection.turns.length]);

  const targetRequest = targetRequestId
    ? requests.data?.requests.find(
        (request) => request.requestId === targetRequestId,
      )
    : null;
  const openRequest =
    (targetRequest && targetRequest.status === "OPEN" ? targetRequest : null) ??
    requests.data?.requests.find(
      (request) => request.requestId === projection.openRequestId,
    );
  const answer = useStructuredAnswerSubmit(
    assessmentId,
    openRequest,
    requests.data?.caseRevision,
  );

  if (detail.isPending)
    return (
      <p className="p-6 text-sm text-muted-foreground" role="status">
        <LoadingText text={resolveAppMessage("pages.agenticAssessment.loading")} />
      </p>
    );
  if (detail.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {resolveAppMessage("pages.agenticAssessment.requestFailed")}{" "}
          <Button variant="outline" onClick={() => void detail.refetch()}>
            {resolveAppMessage("pages.agenticAssessment.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  const assessment = detail.data;
  if (!assessment.lifecycle || !assessment.runtime)
    return (
      <p className="p-6 text-sm text-muted-foreground" role="status">
        {resolveAppMessage("pages.agenticAssessment.unavailable")}
      </p>
    );
  if (assessment.lifecycle.state === ASSESSMENT_LIFECYCLE_STATES.PREPARING)
    return <RepositorySetupStep assessmentId={assessmentId} />;

  const state = customerAssessmentState(
    assessment.lifecycle,
    assessment.runtime,
    assessment.case,
  );
  const openRequestsCount = (requests.data?.requests ?? []).filter(
    (request) => request.status.toLowerCase() === "open",
  ).length;
  const decisionTurns = projection.findings;
  const applicableTurns = decisionTurns.filter(
    (turn) =>
      turn.record.decision.applicability ===
      RULE_DECISION_APPLICABILITIES.APPLICABLE,
  );
  const outcomeCounts = {
    otherResults: decisionTurns.length - applicableTurns.length,
    compliant: applicableTurns.filter(
      (turn) =>
        turn.record.decision.applicability ===
          RULE_DECISION_APPLICABILITIES.APPLICABLE &&
        turn.record.decision.compliance ===
          RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
    ).length,
    nonCompliant: applicableTurns.filter(
      (turn) =>
        turn.record.decision.applicability ===
          RULE_DECISION_APPLICABILITIES.APPLICABLE &&
        turn.record.decision.compliance ===
          RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
    ).length,
    // A rule the auditor could not settle is a recorded result, not a pending one.
    insufficientEvidence: applicableTurns.filter(
      (turn) =>
        turn.record.decision.compliance ===
        RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE,
    ).length,
    needsInfo: openRequestsCount,
    notRequested: applicableTurns.filter(
      (turn) =>
        turn.record.decision.applicability ===
          RULE_DECISION_APPLICABILITIES.APPLICABLE &&
        turn.record.decision.compliance !==
          RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT &&
        turn.record.decision.compliance !==
          RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT &&
        turn.record.decision.compliance !==
          RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE,
    ).length,
  };
  const repositoryName =
    setupQuery.data?.connection?.repositoryFullName ?? null;
  const commitSha =
    setupQuery.data?.snapshot?.commitSha ??
    assessment.case?.repositoryCommit ??
    null;
  const legalSourceVersion =
    assessment.case?.ruleSet?.legalSourceVersion ?? null;

  const isCustomerSelected =
    ruleCatalog.data?.auditMode === ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED ||
    assessment.case?.auditMode === ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED;
  const scopeMessage = (key: string) =>
    resolveAppMessage(
      `pages.assessmentWorkspace.selectedAudit.${key}` as MessageKey,
    );
  // Why: Display only the repository name in the workspace header subtitle without source/legal-version suffixes.
  const scopeSubtitle = repositoryName ?? "";
  // Use current durable decisions when the catalog and assessment detail arrive at different times.
  const findingsByRule = new Map(decisionTurns.map((turn) => [turn.assessmentRuleId, turn.record]));
  // Why: Scope banner outcome cells must sum to the rules selected for evaluation instead of counting unselected catalog entries as pending.
  // How: Merge live decision turns into the pinned catalog rules and summarize with selectedOnly: true.
  const ruleOutcomeSummary = ruleCatalog.data
    ? summarizePreviousResults(ruleCatalog.data.rules.map((rule) => {
        const finding = findingsByRule.get(rule.assessmentRuleId);
        return {
          ...rule,
          previousCompliance: finding ? finding.decision.compliance : rule.previousCompliance,
          decisionId: finding?.decisionId ?? rule.decisionId,
        };
      }), { includeOtherResults: true, selectedOnly: true })
    : null;
  const hasRun = Boolean(ruleCatalog.data?.latestRequestId);
  // Rule names and legal references for the information request list come from the pinned rule catalog.
  const ruleNames = new Map(
    (ruleCatalog.data?.rules ?? []).map((rule) => [
      rule.assessmentRuleId,
      rule.concept,
    ]),
  );
  const ruleReferences = new Map(
    (ruleCatalog.data?.rules ?? []).map((rule) => [
      rule.assessmentRuleId,
      legalReferenceLabels(rule).join("; "),
    ]),
  );
  // The scope banner and the Overview agree on one set of counts: the pinned catalog, falling back to the decisions seen so far.
  const overviewCounts = ruleOutcomeSummary
    ? {
        compliant: ruleOutcomeSummary.compliant,
        nonCompliant: ruleOutcomeSummary.nonCompliant,
        insufficientEvidence: ruleOutcomeSummary.insufficientEvidence,
        needsInfo: ruleOutcomeSummary.needsInformation,
        notRequested: ruleOutcomeSummary.notRequested,
        otherResults: ruleOutcomeSummary.otherResults,
      }
    : outcomeCounts;
  // Figma 22: repository · selected source version, shown as the "Repository source" of the selected finding.
  const repositorySourceLabel =
    [
      repositoryName,
      commitSha ? scopeMessage("scopeSubtitleSourceVersion") : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;
  // Report tab determines whether interim preview is available when a final report artifact is not yet present.
  const hasResults =
    !isCustomerSelected ||
    overviewCounts.compliant +
      overviewCounts.nonCompliant +
      overviewCounts.insufficientEvidence +
      overviewCounts.needsInfo +
      (overviewCounts.otherResults ?? 0) >
      0;
  // Figma 78 titles the findings page "Selected-rule audit"; 106 (Overview) and 83 (Information requests) use the assessment name.

  const runtimeControls = (
    <AssessmentRuntimeControls
      assessmentId={assessmentId}
      lifecycleState={assessment.lifecycle.state}
      executionState={assessment.runtime.executionState}
      customerState={state}
      auditMode={assessment.case?.auditMode}
      targetRunId={assessment.runtime.currentExecutionId}
      hasOpenHumanRequest={
        state === CUSTOMER_ASSESSMENT_STATES.WAITING || Boolean(openRequest)
      }
      compact
      onReconcile={() => {
        void detail.refetch();
        void requests.refetch();
        void events.refetch();
      }}
    />
  );

  // Active interruption after a resolved question waits for automatic continuation.
  const awaitingContinuation =
    assessment.lifecycle.state === ASSESSMENT_LIFECYCLE_STATES.ACTIVE &&
    assessment.runtime.executionState === AGENT_EXECUTION_STATES.INTERRUPTED &&
    openRequestsCount === 0;
  const selectionSurface = (
    mode:
      | typeof RULE_AUDIT_PICKER_MODES.SELECT
      | typeof RULE_AUDIT_PICKER_MODES.PROGRESS,
  ) => (
    // The progress view renders run cards directly beneath its progress summary.
    <div className="space-y-4">
      <ReassessmentOriginBanner assessmentId={assessmentId} />
      <RuleAuditPicker
        assessmentId={assessmentId}
        mode={mode}
        paused={state === CUSTOMER_ASSESSMENT_STATES.PAUSED}
        runtimeControls={undefined}
        awaitingContinuation={awaitingContinuation}
        onRunStarted={() => setActiveTab(ASSESSMENT_WORKSPACE_TABS.progress)}
        // An open audit shows its frozen selection and can link to its live status.
        onViewProgress={() => setActiveTab(ASSESSMENT_WORKSPACE_TABS.progress)}
        onViewFindings={(ruleId) => {
          setFocusRuleId(ruleId ?? null);
          navigate({ tab: ASSESSMENT_WORKSPACE_TABS.findings });
        }}
      />
    </div>
  );

  return (
    <main
      className="flex h-full min-h-0 flex-col"
      data-assessment-id={assessmentId}
      data-lifecycle-state={assessment.lifecycle.state}
      data-execution-state={assessment.runtime.executionState}
      data-customer-state={state}
      data-page-view={view}
    >
      {/* Announces state changes and a new question, never the technical event stream. */}
      <p role="status" aria-live="polite" className="sr-only">
        {copy(`state.${state}`)}
        {state === CUSTOMER_ASSESSMENT_STATES.WAITING && openRequest
          ? ` ${openRequest.question}`
          : ""}
      </p>

      <AssessmentWorkspaceLayout
        title={formatAssessmentDisplayName(assessment.name)}
        subtitle={scopeSubtitle || undefined}
        // Why: Pause and Resume controls disappeared across tabs when CUSTOMER_SELECTED assessments rendered actions without runtimeControls.
        // How: Always pass runtimeControls in header actions across all tabs (paired with "Audit selected rules" on Overview) and remove duplicate banner controls.
        // Invariant: One authoritative Pause/Resume control lives in the workspace header whenever the backend runtime permits pausing or resuming.
        actions={
          <>
            {/* A cancelled assessment can only restart through fresh repository setup. */}
            {state === CUSTOMER_ASSESSMENT_STATES.CANCELLED ? (
              <>
                <Badge variant="outline">{copy("state.CANCELLED")}</Badge>
                {/* Style the navigation link directly to preserve native link behavior. */}
                <Link
                  href="/assessments/new"
                  className={buttonVariants({ variant: "outline" })}
                >
                  {resolveAppMessage("pages.assessmentConversation.restartCancelled")}
                </Link>
              </>
            ) : !isCustomerSelected ? (
              runtimeControls
            ) : activeTab === ASSESSMENT_WORKSPACE_TABS.overview ? (
              <>
                {runtimeControls}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setActiveTab(ASSESSMENT_WORKSPACE_TABS.select)}
                >
                  {resolveAppMessage(
                    "pages.assessmentWorkspace.overview.auditSelectedRules",
                  )}
                </Button>
              </>
            ) : (
              runtimeControls
            )}
            <CompareAssessmentLink assessmentId={assessmentId} />
            {/* Reassess on every tab: a customer-selected assessment stays active between rule runs, so it would
                otherwise never offer a rerun on a new commit or legal version. The Report tab already shows it
                for a finished assessment, so it is not repeated there. */}
            {canOfferReassessOnAssessmentPage({
              lifecycleState: assessment.lifecycle.state,
              customerSelected: isCustomerSelected,
              latestRunStatus,
            }) &&
            !(
              activeTab === ASSESSMENT_WORKSPACE_TABS.report &&
              assessment.lifecycle.state === ASSESSMENT_LIFECYCLE_STATES.COMPLETE
            ) ? (
              <ReassessLink assessmentId={assessmentId} />
            ) : null}
          </>
        }
        banner={
          // Keep the shared assessment summary above every tab without duplicating header runtime controls.
          isCustomerSelected && ruleOutcomeSummary ? (
            <AssessmentScopeBanner summary={ruleOutcomeSummary} />
          ) : null
        }
        activeTab={activeTab}
        onTabChange={setActiveTab}
        openRequestsCount={openRequestsCount}
        showSelection={isCustomerSelected}
        showProgress={
          isCustomerSelected &&
          (hasRun || activeTab === ASSESSMENT_WORKSPACE_TABS.progress)
        }
        // Selected-rule audits keep controls in the progress panel and answers in their tabs.
        // Why: Report actions previously rendered inside this sticky bottom bar only when the Information requests tab was open on a completed run.
        // How: Exclude CUSTOMER_ASSESSMENT_STATES.COMPLETE here because completed report actions and content now live inside the dedicated Report tab.
        // Invariant: Working, paused, waiting, and attention bars stay accessible while the run is not complete.
        interactionBar={
          !isCustomerSelected &&
          state !== CUSTOMER_ASSESSMENT_STATES.COMPLETE &&
          (activeTab === ASSESSMENT_WORKSPACE_TABS.requests ||
            RUN_IN_PROGRESS_STATES.has(state)) ? (
            <AssessmentInteractionBar
              assessment={assessment}
              state={state}
              onRefresh={() => {
                void detail.refetch();
                void requests.refetch();
                void events.refetch();
              }}
            />
          ) : undefined
        }
      >
        {activeTab === ASSESSMENT_WORKSPACE_TABS.overview ? (
          <div className="space-y-4">
            <ReassessmentOriginBanner assessmentId={assessmentId} />
            <AssessmentOutcomeSummary
              assessmentId={assessmentId}
              counts={overviewCounts}
              openRequestQuestion={openRequest?.question}
              repositoryName={repositoryName}
              commitSha={commitSha}
              legalSourceVersion={legalSourceVersion}
              onReviewFindings={() =>
                setActiveTab(ASSESSMENT_WORKSPACE_TABS.findings)
              }
              onAnswerRequest={
                openRequest
                  ? () => setActiveTab(ASSESSMENT_WORKSPACE_TABS.requests)
                  : undefined
              }
              onViewSourceEvidence={() =>
                setActiveTab(ASSESSMENT_WORKSPACE_TABS.source)
              }
              onAuditSelectedRules={
                isCustomerSelected
                  ? () => setActiveTab(ASSESSMENT_WORKSPACE_TABS.select)
                  : undefined
              }
            />
          </div>
        ) : activeTab === ASSESSMENT_WORKSPACE_TABS.select &&
          isCustomerSelected ? (
          selectionSurface(RULE_AUDIT_PICKER_MODES.SELECT)
        ) : activeTab === ASSESSMENT_WORKSPACE_TABS.progress &&
          isCustomerSelected ? (
          selectionSurface(RULE_AUDIT_PICKER_MODES.PROGRESS)
        ) : activeTab === ASSESSMENT_WORKSPACE_TABS.findings ? (
          <FindingList
            key={focusRuleId ?? "findings"}
            turns={decisionTurns}
            initialRuleId={focusRuleId}
          />
        ) : activeTab === ASSESSMENT_WORKSPACE_TABS.source ? (
          // Figma 22: the rule navigator beside the selected rule's source & evidence; the technical record stays one disclosure below.
          <div className="space-y-4">
            <FindingList
              key={focusRuleId ?? "source"}
              turns={decisionTurns}
              initialRuleId={focusRuleId}
              renderDetail={(turn) => (
                <SourceEvidenceDetail
                  turn={turn}
                  repositoryLabel={repositorySourceLabel}
                />
              )}
            />
            <details className="rounded-xl border border-border bg-card shadow-xs">
              <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-foreground select-none">
                {resolveAppMessage(
                  "pages.assessmentWorkspace.source.technicalProvenance",
                )}
              </summary>
              <div className="border-t border-border p-4">
                <AssessmentProvenanceView
                  assessmentId={assessmentId}
                  embedded
                />
              </div>
            </details>
          </div>
        ) : activeTab === ASSESSMENT_WORKSPACE_TABS.report ? (
          <AssessmentWorkspaceReportPanel
            assessmentId={assessmentId}
            artifacts={assessment.case?.artifacts ?? []}
            hasResults={hasResults}
            state={state}
          />
        ) : (
          <div className="space-y-4">
            <InformationRequestsPanel
              // Citation links must carry the assessment pin through the legal reader.
              assessmentId={assessmentId}
              requests={requests.data?.requests ?? []}
              ruleNames={ruleNames}
              ruleReferences={ruleReferences}
              preselectedRequestId={targetRequestId}
              answerState={{
                pending: answer.pending,
                failed: answer.failed,
                staleConflict: answer.staleConflict,
                submittingRequestId: answer.submittingRequestId,
                failedRequestId: answer.failedRequestId,
                staleConflictRequestId: answer.staleConflictRequestId,
              }}
              onAnswer={(value, req) => void answer.submit(value, req)}
              onViewFindings={
                isCustomerSelected
                  ? () => navigate({ tab: ASSESSMENT_WORKSPACE_TABS.findings })
                  : undefined
              }
              onViewProgress={
                isCustomerSelected && RUN_IN_PROGRESS_STATES.has(state)
                  ? () => setActiveTab(ASSESSMENT_WORKSPACE_TABS.progress)
                  : undefined
              }
            />
          </div>
        )}
      </AssessmentWorkspaceLayout>
    </main>
  );
}
