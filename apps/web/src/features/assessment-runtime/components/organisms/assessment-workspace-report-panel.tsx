"use client";

import Link from "next/link";
import { FileTextIcon } from "lucide-react";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_ARTIFACT_KINDS,
  type AssessmentDetail,
} from "@lcsp/contracts/assessment-domain";

import { buttonVariants } from "@/components/ui/button";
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
import { resolveAppMessage } from "@/lib/i18n";

import {
  CUSTOMER_ASSESSMENT_STATES,
  type CustomerAssessmentState,
} from "../../config/customer-assessment-states";
import { BAR_STATUS_TONES } from "../../config/runtime-bar-status";
import { copy } from "../../utils/conversation-copy";
import { BarStatus } from "../molecules/assessment-bar-status";
import { AssessmentReportView } from "./assessment-report-view";

/**
 * Business purpose: Render the dedicated Report tab inside the assessment workspace so users can read and download the final or interim compliance report in one consistent location.
 *
 * Business rules:
 * - Prefer the active FINAL_REPORT artifact when available and embed its full interactive view and download actions.
 * - When no final report artifact exists yet, show interim report access only if at least one rule evaluation result exists; otherwise show an empty state without triggering failed report fetches.
 *
 * Execution flow:
 * 1. Locate the active final-report artifact from the assessment summary list.
 * 2. When complete or an active artifact exists, render the completion status notice (if complete) and the embedded AssessmentReportView.
 * 3. Otherwise render either the interim report card (when partial results exist) or the localized pending empty state.
 *
 * Failure cases:
 * - Empty artifact arrays never issue report fetch requests or error alerts before completion.
 *
 * Side effects:
 * - Embedded AssessmentReportView fetches and displays authorized report data read-only; no assessment data is mutated.
 */
// Why: Report output and download buttons previously appeared only in the sticky footer of the Information requests tab and the header actions bar.
// How: Centralize final report rendering, completion notice, and interim preview access inside this workspace tab organism.
// Invariant: Canonical final report artifacts and customer permissions remain governed by upstream assessment queries.
export function AssessmentWorkspaceReportPanel({
  assessmentId,
  artifacts,
  hasResults,
  state,
}: {
  assessmentId: string;
  artifacts: NonNullable<AssessmentDetail["case"]>["artifacts"];
  hasResults: boolean;
  state: CustomerAssessmentState;
}) {
  const activeFinalReport = artifacts.find(
    (artifact) =>
      artifact.kind === ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT &&
      artifact.lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE,
  );

  if (activeFinalReport) {
    return (
      <div data-slot="workspace-report-panel" className="space-y-4">
        {state === CUSTOMER_ASSESSMENT_STATES.COMPLETE ? (
          <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-xs">
            <BarStatus tone={BAR_STATUS_TONES.success}>
              {copy("bar.complete")}
            </BarStatus>
          </div>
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
        <CardContent>
          <Link
            href={`/assessments/${encodeURIComponent(assessmentId)}/report`}
            className={buttonVariants({ size: "sm" })}
          >
            <FileTextIcon aria-hidden="true" />
            {resolveAppMessage(
              "pages.assessmentWorkspace.report.openInterimReport",
            )}
          </Link>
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
