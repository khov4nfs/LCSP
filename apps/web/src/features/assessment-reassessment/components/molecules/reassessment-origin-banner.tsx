"use client";

import { ArrowRightIcon, GitBranchIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";

import { useAppLocale } from "@/components/providers/locale-provider";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { useReassessmentOriginQuery } from "@/lib/api/reassessment-queries";

import { REASSESSMENT_TRIGGER_MESSAGE_KEYS } from "../../config/reassessment.config";
import {
  formatReassessmentDay,
  reassessmentCopy,
} from "../../utils/reassessment-copy";
import { shortCommit } from "../../utils/reassessment-request";

/**
 * Business purpose: Let anyone reading a reassessment's report see which assessment it came from, what changed in the
 * code, and whether it was measured against an earlier legal version that does not describe today's position.
 * Business rules:
 * - Shown only for an assessment that was created as a reassessment; otherwise nothing is rendered.
 * - Changed repositories are listed with their short commits; the original report is one click away.
 * - An earlier legal version is called out with the same warning wording as the review screen.
 * - A failed or empty lookup never blocks the report: the banner is simply omitted.
 * Execution flow:
 * 1. Read the origin of this assessment. 2. Render the reason, date, commit changes and any historical-basis warning.
 * Failure cases:
 * - No origin, loading or error render nothing.
 * Side effects:
 * - Reads the BFF only.
 */
export function ReassessmentOriginBanner({
  assessmentId,
}: {
  assessmentId: string;
}) {
  const locale = useAppLocale();
  const origin = useReassessmentOriginQuery(assessmentId).data;
  if (!origin) return null;
  const changed = origin.repositories.filter((repository) => repository.changed);
  return (
    <section
      aria-labelledby="reassessment-origin-heading"
      className="space-y-3 rounded-lg border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2
            id="reassessment-origin-heading"
            className="flex items-center gap-2 text-sm font-semibold"
          >
            <GitBranchIcon aria-hidden="true" className="size-4" />
            {reassessmentCopy(locale, "assessment.reassessment.origin.heading")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {reassessmentCopy(locale, "assessment.reassessment.origin.description", {
              trigger: reassessmentCopy(
                locale,
                REASSESSMENT_TRIGGER_MESSAGE_KEYS[origin.triggerType],
              ),
              date: formatReassessmentDay(locale, origin.legalEvaluationDate),
            })}
          </p>
        </div>
        <Link
          href={`/assessments/${encodeURIComponent(origin.baseAssessmentId)}/report`}
          className={buttonVariants({ size: "sm", variant: "outline" })}
        >
          <ArrowRightIcon aria-hidden="true" />
          {reassessmentCopy(locale, "assessment.reassessment.origin.openOriginal")}
        </Link>
      </div>
      {changed.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {changed.map((repository) => (
            <li key={repository.repositoryKey} className="break-all">
              {reassessmentCopy(locale, "assessment.reassessment.origin.commitChange", {
                repository: repository.repositoryKey,
                previous: shortCommit(repository.previousCommit),
                target: shortCommit(repository.targetCommit),
              })}
            </li>
          ))}
        </ul>
      ) : null}
      {origin.historicalLegalBasis ? (
        <Alert>
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>
            {reassessmentCopy(locale, "assessment.reassessment.review.historicalTitle")}
          </AlertTitle>
          <AlertDescription>
            {reassessmentCopy(locale, "assessment.reassessment.review.historicalBody")}
          </AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}
