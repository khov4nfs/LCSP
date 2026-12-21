"use client";

import { FileTextIcon, RefreshCwIcon } from "lucide-react";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_ARTIFACT_KINDS,
  type AssessmentDetail,
} from "@lcsp/contracts/assessment-domain";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { AgentLogDownloadLink } from "../molecules/assessment-report-actions";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { useGenerateAssessmentFinalReportMutation } from "@/lib/api/assessment-domain-queries";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";

import {
  CUSTOMER_ASSESSMENT_STATES,
  type CustomerAssessmentState,
} from "../../config/customer-assessment-states";
import { AssessmentReportView } from "./assessment-report-view";

/**
 * Business purpose: Render the dedicated Report tab inside the assessment workspace so users can generate, refresh, read, and download the compliance report as soon as evaluated rules exist.
 *
 * Business rules:
 * - Prefer the active FINAL_REPORT artifact when available and embed its full interactive view and PDF/JSON download actions.
 * - Allow generating or refreshing a schema-valid FINAL_REPORT whenever at least one rule decision exists, without waiting for every pinned or selected rule to finish.
 * - When an assessment is not yet COMPLETE and already has an active report, provide a partial-coverage notice and a refresh trigger so users can recompile after more rules resolve.
 * - When no rule decisions exist yet, render a localized empty state without triggering report requests.
 *
 * Execution flow:
 * 1. Locate the active final-report artifact from the assessment summary list.
 * 2. When an active artifact exists, render an optional partial-coverage refresh bar (if not COMPLETE) and the embedded AssessmentReportView.
 * 3. When no active artifact exists but partial results are available, render the Generate Report card bound to `useGenerateAssessmentFinalReportMutation`.
 * 4. Otherwise render the localized empty state.
 *
 * Failure cases:
 * - Mutation failures surface an inline localized error alert without clearing existing report results or throwing unhandled rejections.
 *
 * Side effects:
 * - Triggering Generate / Update Report invokes `POST /api/assessments/:id/final-report` and invalidates detail/report caches on success.
 */
// Why: Customers evaluating a subset of rules or pausing mid-run previously could only open a broken interim link when full completion had not finished.
// How: Bind `useGenerateAssessmentFinalReportMutation` inside the Report tab to generate and refresh an ACTIVE FINAL_REPORT directly from evaluated rules.
// Invariant: Canonical artifact verification, storage provenance, and PDF rendering continue to run through `AssessmentReportView` and backend endpoints.
export function AssessmentWorkspaceReportPanel({
  assessmentId,
  artifacts,
  hasResults,
  state,
}: {
  assessmentId: string;
  artifacts: NonNullable<AssessmentDetail["case"]>["artifacts"];
  hasResults: boolean;
  state?: CustomerAssessmentState;
}) {
  const generateReport = useGenerateAssessmentFinalReportMutation(assessmentId);
  const activeFinalReport = artifacts.find(
    (artifact) =>
      artifact.kind === ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT &&
      artifact.lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE,
  );

  if (activeFinalReport) {
    // Why: Customers who run additional rules or refresh after an earlier partial/complete run need the
    // Update Report action available whenever evaluated results exist, not hidden behind `state !== COMPLETE`.
    const canRefresh = hasResults;
    const needsReviewCount = generateReport.data?.needsReviewCount ?? 0;
    return (
      <div data-slot="workspace-report-panel" className="space-y-4">
        {canRefresh ? (
          <Alert className="flex flex-wrap items-center justify-between gap-3">
            <AlertDescription className="flex-1 text-sm">
              {resolveAppMessage("pages.assessmentWorkspace.report.partialNotice")}
            </AlertDescription>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={generateReport.isPending}
              onClick={() => generateReport.mutate()}
              data-report-action="refresh-partial"
            >
              <RefreshCwIcon
                className={generateReport.isPending ? "animate-spin" : undefined}
                aria-hidden="true"
              />
              {resolveAppMessage(
                generateReport.isPending
                  ? "pages.assessmentWorkspace.report.generatingReport"
                  : "pages.assessmentWorkspace.report.refreshReport",
              )}
            </Button>
          </Alert>
        ) : null}
        {generateReport.isSuccess && needsReviewCount > 0 ? (
          <Alert data-report-notice="needs-review">
            <AlertDescription className="text-sm">
              {formatAppMessage(
                "pages.assessmentWorkspace.report.needsReviewNotice",
                {
                  evaluated: generateReport.data.evaluatedRulesCount,
                  needsReview: needsReviewCount,
                },
              )}
            </AlertDescription>
          </Alert>
        ) : null}
        {generateReport.isError ? (
          <Alert variant="destructive">
            <AlertDescription>
              {resolveAppMessage("pages.assessmentWorkspace.report.generateFailed")}
            </AlertDescription>
          </Alert>
        ) : null}
        <AssessmentReportView
          assessmentId={assessmentId}
          artifactId={activeFinalReport.artifactId}
          embedded
        />
      </div>
    );
  }

  if (hasResults) {
    return (
      <Card data-slot="workspace-report-panel">
        <CardHeader>
          <CardTitle>
            {resolveAppMessage("pages.assessmentWorkspace.report.interimTitle")}
          </CardTitle>
          <CardDescription>
            {resolveAppMessage("pages.assessmentWorkspace.report.interimBody")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={generateReport.isPending}
              onClick={() => generateReport.mutate()}
              data-report-action="generate-partial"
            >
              <FileTextIcon aria-hidden="true" />
              {resolveAppMessage(
                generateReport.isPending
                  ? "pages.assessmentWorkspace.report.generatingReport"
                  : "pages.assessmentWorkspace.report.generateReport",
              )}
            </Button>
            {/* Allow exporting recorded agent activity alongside interim report generation. */}
            <AgentLogDownloadLink assessmentId={assessmentId} />
          </div>
          {generateReport.isError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {resolveAppMessage(
                  "pages.assessmentWorkspace.report.generateFailed",
                )}
              </AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  return (
    <Empty
      data-slot="workspace-report-panel"
      className="rounded-xl border border-border bg-card p-8"
    >
      <EmptyHeader>
        <FileTextIcon
          className="size-8 text-muted-foreground"
          aria-hidden="true"
        />
        <EmptyTitle>
          {resolveAppMessage("pages.assessmentWorkspace.report.emptyTitle")}
        </EmptyTitle>
        <EmptyDescription>
          {resolveAppMessage("pages.assessmentWorkspace.report.emptyBody")}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
