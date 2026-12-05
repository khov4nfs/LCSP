"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { HUMAN_RESOLUTION_REQUEST_STATUSES } from "@lcsp/contracts/assessment";
import { assessmentHumanRequestsResultSchema } from "@lcsp/contracts/assessment-domain";

import { WorkspacePageContainer } from "@/components/atoms/workspace-page-container";
import { LoadingText } from "@/components/atoms/loading-text";
import { NextMetricCard } from "@/components/molecules/next-metric-card";
import { RequestDetail } from "@/components/molecules/request-detail";
import { ResponseForm } from "@/components/molecules/response-form";
import { NEXT_METRIC_VARIANTS } from "@/components/types/dashboard-primitives.types";
import { Button } from "@/components/ui/button";
import { LOCALES } from "@lcsp/contracts/shared";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { StructuredAnswerControl } from "@/features/assessment-runtime/components/molecules/structured-answer-control";
import { useStructuredAnswerSubmit } from "@/features/assessment-runtime/hooks/use-structured-answer-submit";
import { structuredAnswerMode } from "@/features/assessment-runtime/utils/structured-answer-mode";
import {
  assessmentDomainKeys,
  useAssessmentDetailQuery,
  useHumanRequestsQuery,
} from "@/lib/api/assessment-domain-queries";
import { apiValidated } from "@/lib/api/api-request";
import { useCustomerTrackingOverviewQuery } from "@/lib/api/tracking-queries";
import { appLocale, getAppLocaleSnapshot } from "@/lib/locale";
import { useWorkspaceBreadcrumbTrail } from "@/features/workspace/hooks/use-workspace-breadcrumb-trail";

import { trackingMessage } from "../../utils/tracking-display";
import { RequestCard } from "../molecules/request-card";
import { TrackingError } from "../molecules/tracking-error";
import {
  InformationRequestList,
  REQUEST_STATUS_FILTERS,
  type InformationRequestRow,
  type RequestStatusFilter,
} from "./information-request-list";
import { TrackingCompliancePage } from "./tracking-compliance-page";

const PAGE_LIMIT = 10;

const DASHBOARD_TABS = {
  requests: "requests",
  obligations: "obligations",
} as const;

type DashboardTab = (typeof DASHBOARD_TABS)[keyof typeof DASHBOARD_TABS];

/**
 * Business purpose: Render the Customer Follow-up Requests dashboard (Figma Frame 24 `1662:2162`) with action-first queue, KPI strip, filterable table, and inline response modal.
 * Business rules:
 * - Reads authoritative open requests from `useCustomerTrackingOverviewQuery`.
 * - Submitting an answer inside the modal uses M06's `useStructuredAnswerSubmit` and invalidates tracking caches on completion.
 * - Preserves access to the Legal obligations breakdown (`TrackingCompliancePage`) via a clean tab toggle on `/workspace/compliance`.
 * Execution flow:
 * 1. Load tracking overview data.
 * 2. Compute KPI counts (`Open requests`, `Answered`, `Total requests`, `Affected assessments`) and filterable rows.
 * 3. Render `RequestCard` for the top priority open request and `InformationRequestList` for the queue.
 * 4. Open `RequestDetailDialog` when answering or inspecting a row.
 * Failure cases:
 * - Query errors display `TrackingError` with retry; empty state renders when no requests match.
 * Side effects:
 * - Fetches tracking overview and selected assessment human requests; mutates request answers via `useStructuredAnswerSubmit`.
 */
export function InformationRequestsDashboard() {
  const [activeTab, setActiveTab] = useState<DashboardTab>(
    DASHBOARD_TABS.requests,
  );
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<RequestStatusFilter>(
    REQUEST_STATUS_FILTERS.all,
  );
  const [offset, setOffset] = useState(0);
  const [selectedRow, setSelectedRow] = useState<InformationRequestRow | null>(
    null,
  );

  const overviewQuery = useCustomerTrackingOverviewQuery("", 0);
  const overview = overviewQuery.data;

  // Why: overview.actions only returns OPEN requests, leaving answered/resolved history empty.
  // How: fetch each assessment's full human-requests list in parallel so "Lịch sử yêu cầu"
  // displays all OPEN and RESOLVED requests across the user's assessments.
  const assessmentRequestsQueries = useQueries({
    queries: (overview?.assessments ?? []).map((assessment) => ({
      queryKey: [
        ...assessmentDomainKeys.requests(assessment.assessmentId),
        appLocale,
      ],
      queryFn: () =>
        apiValidated(
          `/api/assessments/${encodeURIComponent(assessment.assessmentId)}/human-requests`,
          assessmentHumanRequestsResultSchema,
          {
            headers: {
              "x-lcsp-locale": getAppLocaleSnapshot(),
            },
          },
        ),
    })),
  });

  const allRows: InformationRequestRow[] = useMemo(() => {
    if (!overview) return [];
    const byRequestId = new Map<string, InformationRequestRow>();

    // Seed with open actions first so open requests appear immediately while per-assessment
    // history queries are still loading.
    for (const item of overview.actions) {
      byRequestId.set(item.requestId, {
        requestId: item.requestId,
        assessmentId: item.assessmentId,
        assessmentName: item.assessmentName,
        assessmentRuleId: item.assessmentRuleId,
        question: item.question,
        unresolvedFact: item.unresolvedFact,
        createdAt: item.createdAt,
        open: true,
        destinationUrl: item.destinationUrl,
      });
    }

    overview.assessments.forEach((assessment, index) => {
      const requests = assessmentRequestsQueries[index]?.data?.requests;
      if (!requests) return;
      for (const req of requests) {
        const existing = byRequestId.get(req.requestId);
        const isOpen = req.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN;
        const timestamp =
          existing?.createdAt ??
          req.answers.at(-1)?.answeredAt ??
          assessment.updatedAt;
        byRequestId.set(req.requestId, {
          requestId: req.requestId,
          assessmentId: assessment.assessmentId,
          assessmentName: assessment.name,
          assessmentRuleId: req.assessmentRuleId,
          question: req.question,
          unresolvedFact: req.unresolvedFact,
          createdAt: timestamp,
          open: isOpen,
          destinationUrl:
            existing?.destinationUrl ??
            `/assessments/${encodeURIComponent(assessment.assessmentId)}?requestId=${encodeURIComponent(req.requestId)}`,
        });
      }
    });

    return Array.from(byRequestId.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }, [overview, assessmentRequestsQueries]);

  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return allRows.filter((row) => {
      if (statusFilter === REQUEST_STATUS_FILTERS.open && !row.open) {
        return false;
      }
      if (statusFilter === REQUEST_STATUS_FILTERS.resolved && row.open) {
        return false;
      }
      if (!query) return true;
      return (
        row.question.toLowerCase().includes(query) ||
        row.unresolvedFact.toLowerCase().includes(query) ||
        row.assessmentName.toLowerCase().includes(query)
      );
    });
  }, [allRows, search, statusFilter]);

  const pagedRows = filteredRows.slice(offset, offset + PAGE_LIMIT);
  const topOpenRequest = allRows.find((row) => row.open) ?? null;

  const openRequestsCount = allRows.filter((row) => row.open).length;
  const affectedAssessmentsCount = new Set(
    allRows.filter((row) => row.open).map((row) => row.assessmentId),
  ).size;
  const answeredCount = allRows.filter((row) => !row.open).length;
  const totalRequestsCount = allRows.length;

  useWorkspaceBreadcrumbTrail(10, [
    {
      key: "compliance-tab",
      label: trackingMessage(
        activeTab === DASHBOARD_TABS.requests
          ? "requestsTabRequests"
          : "requestsTabObligations",
      ),
      siblings: [
        {
          key: DASHBOARD_TABS.requests,
          label: trackingMessage("requestsTabRequests"),
          active: activeTab === DASHBOARD_TABS.requests,
          onSelect: () => setActiveTab(DASHBOARD_TABS.requests),
        },
        {
          key: DASHBOARD_TABS.obligations,
          label: trackingMessage("requestsTabObligations"),
          active: activeTab === DASHBOARD_TABS.obligations,
          onSelect: () => setActiveTab(DASHBOARD_TABS.obligations),
        },
      ],
    },
  ]);

  // Why: both tabs must share the exact same WorkspacePageContainer and header layout so
  // switching tabs never jumps the tab bar or changes the page chrome.
  return (
    <WorkspacePageContainer>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
            {trackingMessage(
              activeTab === DASHBOARD_TABS.requests
                ? "requestsPageTitle"
                : "obligationsTitle",
            )}
          </h1>
          <p className="text-sm text-muted-foreground">
            {trackingMessage(
              activeTab === DASHBOARD_TABS.requests
                ? "requestsPageSubtitle"
                : "obligationsDescription",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-card p-1">
            <Button
              type="button"
              variant={
                activeTab === DASHBOARD_TABS.requests ? "secondary" : "ghost"
              }
              size="sm"
              onClick={() => setActiveTab(DASHBOARD_TABS.requests)}
            >
              {trackingMessage("requestsTabRequests")}
            </Button>
            <Button
              type="button"
              variant={
                activeTab === DASHBOARD_TABS.obligations ? "secondary" : "ghost"
              }
              size="sm"
              onClick={() => setActiveTab(DASHBOARD_TABS.obligations)}
            >
              {trackingMessage("requestsTabObligations")}
            </Button>
          </div>

          <Button
            render={<Link href="/assessments" />}
            nativeButton={false}
            variant="outline"
            size="sm"
          >
            {trackingMessage("requestsAllAssessments")}
          </Button>
        </div>
      </header>

      {activeTab === DASHBOARD_TABS.obligations ? (
        <TrackingCompliancePage embedded />
      ) : (
        <>

      <section
        aria-label={trackingMessage("requestsPageTitle")}
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        {/* Keep the open count highlighted while matching the adjacent card layout. */}
        <NextMetricCard
          label={trackingMessage("openRequestsMetricLabel")}
          value={openRequestsCount.toLocaleString(appLocale)}
          context={trackingMessage("openRequestsMetricContext")}
          variant={NEXT_METRIC_VARIANTS.attention}
          stacked
        />
        <NextMetricCard
          label={trackingMessage("requestsAnsweredMetricLabel")}
          value={answeredCount.toLocaleString(appLocale)}
          context={trackingMessage("requestsAnsweredMetricContext")}
        />
        <NextMetricCard
          label={trackingMessage("requestsTotalMetricLabel")}
          value={totalRequestsCount.toLocaleString(appLocale)}
          context={trackingMessage("requestsTotalMetricContext")}
        />
        <NextMetricCard
          label={trackingMessage("requestsAffectedMetricLabel")}
          value={affectedAssessmentsCount.toLocaleString(appLocale)}
          context={trackingMessage("requestsAffectedMetricContext")}
        />
      </section>

      {overviewQuery.isError ? (
        <TrackingError onRetry={() => void overviewQuery.refetch()} />
      ) : null}

      {overviewQuery.isPending ? <Skeleton className="h-72" /> : null}

      {!overviewQuery.isPending && !overviewQuery.isError ? (
        <>
          {topOpenRequest ? (
            <RequestCard
              title={topOpenRequest.question}
              subtitle={`${topOpenRequest.assessmentName} · ${topOpenRequest.unresolvedFact}`}
              onAnswer={() => setSelectedRow(topOpenRequest)}
            />
          ) : null}

          <InformationRequestList
            rows={pagedRows}
            totalCount={filteredRows.length}
            search={search}
            onSearchChange={(value) => {
              setSearch(value);
              setOffset(0);
            }}
            statusFilter={statusFilter}
            onStatusFilterChange={(value) => {
              setStatusFilter(value);
              setOffset(0);
            }}
            onViewAll={() => {
              setSearch("");
              setStatusFilter(REQUEST_STATUS_FILTERS.all);
              setOffset(0);
            }}
            offset={offset}
            limit={PAGE_LIMIT}
            onPageChange={setOffset}
            onSelectRequest={(row) => setSelectedRow(row)}
          />
        </>
      ) : null}
        </>
      )}

      {selectedRow ? (
        <RequestDetailDialog
          row={selectedRow}
          onClose={() => setSelectedRow(null)}
        />
      ) : null}
    </WorkspacePageContainer>
  );
}

/**
 * Business purpose: Display the shared `RequestDetail` and `ResponseForm` inside a modal for an individually selected request on Frame 24.
 * Business rules:
 * - Loads authoritative `AssessmentHumanRequestView` and `caseRevision` from the assessment's endpoints before allowing inline submission.
 * - Invalidates tracking overview queries after successful submission so the queue updates immediately.
 * Execution flow:
 * 1. Fetch `useHumanRequestsQuery` and `useAssessmentDetailQuery` for the selected assessment.
 * 2. Render `RequestDetail` and, when open, `ResponseForm` + `StructuredAnswerControl`.
 * Failure cases:
 * - Loading or missing structured controls falls back to an `Open in assessment` link.
 * Side effects:
 * - Calls `useStructuredAnswerSubmit` and invalidates `trackingKeys.all`.
 */
function RequestDetailDialog({
  row,
  onClose,
}: {
  row: InformationRequestRow;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const requestsQuery = useHumanRequestsQuery(row.assessmentId);
  const detailQuery = useAssessmentDetailQuery(row.assessmentId);

  const matchingRequest = requestsQuery.data?.requests.find(
    (item) => item.requestId === row.requestId,
  );
  const caseRevision =
    requestsQuery.data?.caseRevision ?? detailQuery.data?.case?.caseRevision;

  const answerSubmit = useStructuredAnswerSubmit(
    row.assessmentId,
    matchingRequest,
    caseRevision,
  );

  const isOpen = matchingRequest
    ? matchingRequest.status.toLowerCase() === "open"
    : row.open;

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{trackingMessage("requestsDetailTitle")}</DialogTitle>
        </DialogHeader>

        {/* Why: DialogContent has no padding of its own; wrapping the body in DialogBody restores
            consistent horizontal/vertical inset and contains vertical scrolling for long details. */}
        <DialogBody className="max-h-[75dvh] overflow-y-auto">
          {requestsQuery.isPending ? (
            <p className="py-4 text-sm text-muted-foreground" role="status">
              <LoadingText text={trackingMessage("requestsLoadingDetail")} />
            </p>
          ) : (
            <div className="space-y-4">
              <RequestDetail
                question={matchingRequest?.question ?? row.question}
                open={isOpen}
                assessmentName={row.assessmentName}
                assessmentHref={`/assessments/${encodeURIComponent(row.assessmentId)}?requestId=${encodeURIComponent(row.requestId)}`}
                assessmentId={row.assessmentId}
                unresolvedFact={
                  matchingRequest?.unresolvedFact ?? row.unresolvedFact
                }
                decisionImpact={matchingRequest?.decisionImpact}
                resolutionAttempts={matchingRequest?.resolutionAttempts}
                legalCitations={matchingRequest?.legalCitations}
                defaultExpanded={!isOpen ? false : true}
              />

              {matchingRequest && isOpen && caseRevision !== undefined ? (
                <ResponseForm
                  failed={
                    answerSubmit.failedRequestId === matchingRequest.requestId
                  }
                  staleConflict={
                    answerSubmit.staleConflictRequestId ===
                    matchingRequest.requestId
                  }
                >
                  <StructuredAnswerControl
                    mode={structuredAnswerMode(matchingRequest)}
                    choices={matchingRequest.choices}
                    idBase={`dashboard-answer-${matchingRequest.requestId}`}
                    pending={
                      answerSubmit.submittingRequestId ===
                      matchingRequest.requestId
                    }
                    failed={
                      answerSubmit.failedRequestId === matchingRequest.requestId
                    }
                    staleConflict={
                      answerSubmit.staleConflictRequestId ===
                      matchingRequest.requestId
                    }
                    onSubmit={async (answer) => {
                      await answerSubmit.submit(answer, matchingRequest);
                      await queryClient.invalidateQueries({
                        queryKey: ["tracking"],
                      });
                    }}
                  />
                </ResponseForm>
              ) : !isOpen && matchingRequest?.answers.length ? (
                <div className="space-y-2 rounded-lg border border-border/70 bg-muted/30 p-3.5 text-sm">
                  <p className="font-semibold text-foreground">
                    {appLocale === LOCALES[1] ? "Câu trả lời đã gửi" : "Submitted answer"}
                  </p>
                  <div className="space-y-2">
                    {matchingRequest.answers.map((ans, idx) => (
                      <div
                        key={idx}
                        className="border-t border-border/60 pt-2 first:border-0 first:pt-0"
                      >
                        <p className="text-foreground">
                          {ans.doesNotKnow
                            ? appLocale === LOCALES[1]
                              ? "Đã đánh dấu chưa có thông tin"
                              : "Marked as unknown"
                            : ans.answer}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {new Date(ans.answeredAt).toLocaleString(appLocale)}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : isOpen ? (
                <p className="text-xs text-muted-foreground">
                  {trackingMessage("requestsNoStructuredControl")}
                </p>
              ) : null}
            </div>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
