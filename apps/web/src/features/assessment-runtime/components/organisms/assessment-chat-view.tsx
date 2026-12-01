"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ASSESSMENT_AUDIT_MODES,
  RULE_AUDIT_STATUSES,
} from "@lcsp/contracts/assessment-domain";
import {
  ASSESSMENT_LIFECYCLE_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
} from "@lcsp/contracts/assessment";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { useRepositorySetupQuery } from "@/lib/api/assessment-domain-queries";
import { useRuleAuditCatalogQuery } from "@/lib/api/rule-audit-queries";
import { RepositorySetupStep } from "@/features/assessment-flow/components/organisms/repository-setup-step";
import { useWorkspaceRuntime } from "@/features/workspace/components/organisms/workspace-runtime-provider";
import { useAssessmentConversation } from "../../hooks/use-assessment-conversation";
import { useAssessmentPageLocation } from "../../hooks/use-assessment-page-location";
import { useStructuredAnswerSubmit } from "../../hooks/use-structured-answer-submit";
import {
  ASSESSMENT_PAGE_VIEWS,
  type AssessmentPageView,
} from "../../config/assessment-page-views";
import {
  CUSTOMER_ASSESSMENT_STATES,
  RUN_IN_PROGRESS_STATES,
} from "../../config/customer-assessment-states";
import {
  CONVERSATION_TURN_KINDS,
  type DecisionTurn,
} from "../../types/conversation.types";
import { copy } from "../../utils/conversation-copy";
import { customerAssessmentState } from "../../utils/customer-assessment-state";
import { summarizePreviousResults } from "../../utils/previous-result";
import { legalReferenceLabels } from "../../utils/rule-selection";
import { AssessmentInteractionBar } from "../molecules/assessment-interaction-bar";
import { AssessmentScopeBanner } from "../molecules/assessment-scope-banner";
import { AssessmentRuntimeControls } from "../molecules/assessment-runtime-controls";
import { AssessmentConversation } from "./assessment-conversation";
import { AssessmentOutcomeSummary } from "./assessment-outcome-summary";
import {
  ASSESSMENT_WORKSPACE_TABS,
  AssessmentWorkspaceLayout,
  type AssessmentWorkspaceTab,
} from "./assessment-workspace-layout";
import { AssessmentProvenanceView } from "./assessment-provenance-view";
import { FindingList } from "./finding-list";
import { SourceEvidenceDetail } from "./source-evidence-detail";
import { InformationRequestsPanel } from "./information-requests-panel";
import { RULE_AUDIT_PICKER_MODES, RuleAuditPicker } from "./rule-audit-picker";

/**
 * The assessment page: ONE conversation with the Assessment Root plus a sticky interaction area.
 * Context (state, repository, rule set, usage, report) lives in the right sidebar, which never
 * repeats the chronology.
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
  const activeTab = location.tab;
  const view = location.view;
  const setActiveTab = (tab: AssessmentWorkspaceTab) => navigate({ tab });
  const setView = (next: AssessmentPageView) => navigate({ view: next });
  // A finding opened from the run cards ("Review result") is preselected in the findings list.
  const [focusRuleId, setFocusRuleId] = useState<string | null>(null);
  const ruleCatalog = useRuleAuditCatalogQuery(assessmentId);
  const openedActiveRun = useRef(false);
  // The conversation / live output sits under the information requests and is opened by "Preview live output".
  const [activityOpen, setActivityOpen] = useState(false);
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

  // Landing, once, when the URL names no place: a run in progress opens its progress page (Figma 77), and a run that
  // waits for the customer opens the Information requests tab, because that is where the question is answered.
  const latestRunStatus = ruleCatalog.data?.latestRequestStatus ?? null;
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
          : { view: ASSESSMENT_PAGE_VIEWS.PROGRESS },
      );
      return;
    }
    openedActiveRun.current = true;
    if (
      latestRunStatus === RULE_AUDIT_STATUSES.QUEUED ||
      latestRunStatus === RULE_AUDIT_STATUSES.RUNNING
    )
      land({ view: ASSESSMENT_PAGE_VIEWS.PROGRESS });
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
        {resolveAppMessage("pages.agenticAssessment.loading")}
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
  const decisionTurns = projection.turns.filter(
    (turn): turn is DecisionTurn =>
      turn.kind === CONVERSATION_TURN_KINDS.DECISION,
  );
  const applicableTurns = decisionTurns.filter(
    (turn) =>
      turn.record.decision.applicability ===
      RULE_DECISION_APPLICABILITIES.APPLICABLE,
  );
  const outcomeCounts = {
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
    needsInfo: openRequestsCount,
    notRequested: applicableTurns.filter(
      (turn) =>
        turn.record.decision.applicability ===
          RULE_DECISION_APPLICABILITIES.APPLICABLE &&
        turn.record.decision.compliance !==
          RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT &&
        turn.record.decision.compliance !==
          RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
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
  // Figma 78 subtitle: repository · selected source version · legal source version, skipping what is not known.
  const scopeSubtitle = [
    repositoryName,
    commitSha ? scopeMessage("scopeSubtitleSourceVersion") : null,
    legalSourceVersion
      ? scopeMessage("scopeSubtitleLegalSource").replace(
          "{version}",
          legalSourceVersion,
        )
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const ruleOutcomeSummary = ruleCatalog.data
    ? summarizePreviousResults(ruleCatalog.data.rules)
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
        needsInfo: ruleOutcomeSummary.needsInformation,
        notRequested: ruleOutcomeSummary.notRequested,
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
  // An interim report summarises results, so a customer-selected audit with no result yet cannot open one.
  const hasResults =
    !isCustomerSelected ||
    overviewCounts.compliant +
      overviewCounts.nonCompliant +
      overviewCounts.needsInfo >
      0;
  const interimReportAction = hasResults ? (
    <Button
      render={<Link href={`/assessments/${assessmentId}/report`} />}
      nativeButton={false}
    >
      {scopeMessage("viewInterimReport")}
    </Button>
  ) : (
    <Button type="button" disabled>
      {scopeMessage("viewInterimReport")}
    </Button>
  );
  // Figma 78 titles the findings page "Selected-rule audit"; 106 (Overview) and 83 (Information requests) use the assessment name.
  const findingsActive = activeTab === ASSESSMENT_WORKSPACE_TABS.findings;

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

  const selectionSurface = (
    mode:
      | typeof RULE_AUDIT_PICKER_MODES.SELECT
      | typeof RULE_AUDIT_PICKER_MODES.PROGRESS,
  ) => (
    <div
      data-surface="assessment-workspace"
      className="h-full min-h-0 overflow-y-auto px-4 py-6 sm:px-6"
    >
      <div className="flex w-full flex-col gap-4">
        {mode === RULE_AUDIT_PICKER_MODES.SELECT ? (
          <div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setView(ASSESSMENT_PAGE_VIEWS.WORKSPACE)}
            >
              <ArrowLeftIcon className="mr-1.5 size-4" aria-hidden="true" />
              {scopeMessage("backToFindings")}
            </Button>
          </div>
        ) : null}
        <RuleAuditPicker
          assessmentId={assessmentId}
          mode={mode}
          paused={state === CUSTOMER_ASSESSMENT_STATES.PAUSED}
          runtimeControls={runtimeControls}
          onRunStarted={() => setView(ASSESSMENT_PAGE_VIEWS.PROGRESS)}
          onViewFindings={(ruleId) => {
            setFocusRuleId(ruleId ?? null);
            navigate({ tab: ASSESSMENT_WORKSPACE_TABS.findings });
          }}
          onPreviewLiveOutput={() => setActivityOpen(true)}
        />
      </div>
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
      {(detail.data.localizationFallback ||
        requests.data?.localizationFallback) && (
        <Alert role="status">
          <AlertDescription>
            {resolveAppMessage(
              "pages.assessmentConversation.localizationFallback",
            )}
          </AlertDescription>
        </Alert>
      )}
      {/* Announces state changes and a new question, never the technical event stream. */}
      <p role="status" aria-live="polite" className="sr-only">
        {copy(`state.${state}`)}
        {state === CUSTOMER_ASSESSMENT_STATES.WAITING && openRequest
          ? ` ${openRequest.question}`
          : ""}
      </p>

      {isCustomerSelected && view === ASSESSMENT_PAGE_VIEWS.SELECT ? (
        selectionSurface(RULE_AUDIT_PICKER_MODES.SELECT)
      ) : isCustomerSelected && view === ASSESSMENT_PAGE_VIEWS.PROGRESS ? (
        selectionSurface(RULE_AUDIT_PICKER_MODES.PROGRESS)
      ) : (
        <AssessmentWorkspaceLayout
          title={
            isCustomerSelected && findingsActive
              ? scopeMessage("trackingTitle")
              : assessment.name
          }
          subtitle={scopeSubtitle || undefined}
          actions={
            !isCustomerSelected ? (
              <>
                {runtimeControls}
                {interimReportAction}
              </>
            ) : findingsActive ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setView(ASSESSMENT_PAGE_VIEWS.SELECT)}
                >
                  {scopeMessage("selectRules")}
                </Button>
                <Button
                  type="button"
                  disabled={!hasRun}
                  onClick={() => setView(ASSESSMENT_PAGE_VIEWS.PROGRESS)}
                >
                  {scopeMessage("reviewSelection")}
                </Button>
              </>
            ) : activeTab === ASSESSMENT_WORKSPACE_TABS.overview ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setView(ASSESSMENT_PAGE_VIEWS.SELECT)}
                >
                  {resolveAppMessage(
                    "pages.assessmentWorkspace.overview.auditSelectedRules",
                  )}
                </Button>
                {interimReportAction}
              </>
            ) : (
              interimReportAction
            )
          }
          banner={
            isCustomerSelected && ruleOutcomeSummary ? (
              <AssessmentScopeBanner summary={ruleOutcomeSummary} />
            ) : null
          }
          activeTab={activeTab}
          onTabChange={setActiveTab}
          openRequestsCount={openRequestsCount}
          // The sticky status bar carries Stop / Continue for a run in progress, so it follows the customer across every tab while
          // the run is active or waiting; once the run is finished it only stays on Information requests (Figma 78 has none).
          interactionBar={
            activeTab === ASSESSMENT_WORKSPACE_TABS.requests ||
            RUN_IN_PROGRESS_STATES.has(state) ? (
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
                  ? () => setView(ASSESSMENT_PAGE_VIEWS.SELECT)
                  : undefined
              }
            />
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
                    ? () =>
                        navigate({ tab: ASSESSMENT_WORKSPACE_TABS.findings })
                    : undefined
                }
                onViewProgress={
                  isCustomerSelected && RUN_IN_PROGRESS_STATES.has(state)
                    ? () => setView(ASSESSMENT_PAGE_VIEWS.PROGRESS)
                    : undefined
                }
              />
            </div>
          )}
        </AssessmentWorkspaceLayout>
      )}
      {/* Live output and the conversation open beside the page (from "Preview live output"), so the progress page keeps its place. */}
      <Sheet open={activityOpen} onOpenChange={setActivityOpen}>
        <SheetContent side="right" className="w-full gap-0 sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>
              {resolveAppMessage(
                "pages.assessmentWorkspace.requests.activityTitle",
              )}
            </SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <AssessmentConversation
              assessmentId={assessmentId}
              projection={projection}
              targetRequestId={targetRequestId}
              answerPending={answer.pending}
              answerFailed={answer.failed}
              answerStaleConflict={answer.staleConflict}
              submittingRequestId={answer.submittingRequestId}
              failedRequestId={answer.failedRequestId}
              staleConflictRequestId={answer.staleConflictRequestId}
              onAnswer={(value, req) => void answer.submit(value, req)}
              footer={
                requests.isError || events.isError ? (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {resolveAppMessage(
                        "pages.agenticAssessment.requestFailed",
                      )}{" "}
                      <Button
                        variant="outline"
                        onClick={() => {
                          void requests.refetch();
                          void events.refetch();
                        }}
                      >
                        {resolveAppMessage("pages.agenticAssessment.retry")}
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : null
              }
            />
          </div>
        </SheetContent>
      </Sheet>
    </main>
  );
}
