import { resolveMessage } from "@lcsp/i18n";
import {
  DownloadIcon,
  FileTextIcon,
  RefreshCwIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
} from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { reassessmentHref } from "@/features/assessment-reassessment/utils/reassessment-href";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { cn } from "@/lib/utils";
import { copy } from "../../utils/conversation-copy";

/** Standalone download link for sanitized agent activity logs (inputs, outputs, timing, tokens, Q&A). */
export function AgentLogDownloadLink({
  assessmentId,
}: {
  assessmentId: string;
}) {
  const id = encodeURIComponent(assessmentId);
  return (
    <a
      href={`/api/assessments/${id}/agent-logs/download`}
      data-report-action="download-agent-log"
      className={buttonVariants({ size: "sm", variant: "outline" })}
    >
      <ScrollTextIcon aria-hidden="true" />
      {copy("completion.downloadAgentLog")}
    </a>
  );
}

/** View the report in the app, or download the stored artifact. Shown only when a report exists. */
export function AssessmentReportActions({
  assessmentId,
  artifactId,
  pdfSupported = true,
  agentLogSupported = false,
  reassessSupported = false,
  viewHref,
  className,
}: {
  assessmentId: string;
  artifactId: string;
  pdfSupported?: boolean;
  /** Expose the structured agent execution log export beside report downloads in full report views. */
  agentLogSupported?: boolean;
  /** Offer "Reassess" (a new assessment from this one). Only for finished assessments that have a report. */
  reassessSupported?: boolean;
  /** Optional override so list/gallery callers can route to `?tab=report` instead of the standalone report route. */
  viewHref?: string;
  className?: string;
}) {
  const id = encodeURIComponent(assessmentId);
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <Link
        href={
          viewHref ??
          `/assessments/${id}/report?artifactId=${encodeURIComponent(artifactId)}`
        }
        className={buttonVariants({ size: "sm" })}
        data-report-action="view"
      >
        <FileTextIcon aria-hidden="true" />
        {copy("completion.viewReport")}
      </Link>
      <Link
        href={`/assessments/${id}/provenance`}
        className={buttonVariants({ size: "sm", variant: "outline" })}
        data-report-action="provenance"
      >
        <ShieldCheckIcon aria-hidden="true" />
        {copy("completion.viewProvenance")}
      </Link>
      <a
        href={`/api/assessments/${id}/artifacts/${encodeURIComponent(artifactId)}/download`}
        data-artifact-id={artifactId}
        data-report-action="download"
        className={buttonVariants({ size: "sm", variant: "outline" })}
      >
        <DownloadIcon aria-hidden="true" />
        {copy("completion.downloadReport")}
      </a>
      {pdfSupported ? (
        <a
          href={`/api/assessments/${id}/artifacts/${encodeURIComponent(artifactId)}/report.pdf`}
          data-artifact-id={artifactId}
          data-report-action="download-pdf"
          className={buttonVariants({ size: "sm", variant: "outline" })}
        >
          <FileTextIcon aria-hidden="true" />
          {copy("completion.downloadPdf")}
        </a>
      ) : null}
      {agentLogSupported ? (
        <AgentLogDownloadLink assessmentId={assessmentId} />
      ) : null}
      {reassessSupported ? (
        <ReassessLink assessmentId={assessmentId} />
      ) : null}
    </div>
  );
}

/**
 * Entry point to the reassessment screen (a new assessment built from this one on a chosen code and legal version).
 * Standalone so it can also be offered for a failed or cancelled assessment that has no report to hang actions on.
 */
export function ReassessLink({ assessmentId }: { assessmentId: string }) {
  return (
    <Link
      href={reassessmentHref(assessmentId)}
      className={buttonVariants({ size: "sm", variant: "outline" })}
      data-report-action="reassess"
    >
      <RefreshCwIcon aria-hidden="true" />
      {resolveMessage(getAppLocaleSnapshot(), "assessment.reassessment.action.open")}
    </Link>
  );
}
