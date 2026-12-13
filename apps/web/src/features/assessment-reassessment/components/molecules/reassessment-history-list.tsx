"use client";

import Link from "next/link";

import { useAppLocale } from "@/components/providers/locale-provider";
import { buttonVariants } from "@/components/ui/button";
import { useReassessmentChildrenQuery } from "@/lib/api/reassessment-queries";

import { REASSESSMENT_TRIGGER_MESSAGE_KEYS } from "../../config/reassessment.config";
import {
  formatReassessmentDay,
  reassessmentCopy,
} from "../../utils/reassessment-copy";

/**
 * Business purpose: Show the reassessments made from an assessment, so a history that branches (several reruns from
 * one original) stays traceable from the original report.
 * Business rules:
 * - Newest first as served; each entry says why it was made and when, and opens the new assessment.
 * - An assessment with no reassessments, or a failed lookup, renders nothing.
 * Execution flow:
 * 1. Read the lineage children. 2. List each with its reason, date and an open link.
 * Failure cases:
 * - Loading, error or an empty list render nothing.
 * Side effects:
 * - Reads the BFF only.
 */
export function ReassessmentHistoryList({
  assessmentId,
}: {
  assessmentId: string;
}) {
  const locale = useAppLocale();
  const children = useReassessmentChildrenQuery(assessmentId).data;
  const created = children?.filter((entry) => entry.targetAssessmentId) ?? [];
  if (created.length === 0) return null;
  return (
    <section
      aria-labelledby="reassessment-history-heading"
      className="space-y-3 rounded-lg border border-border bg-card p-4"
    >
      <h2 id="reassessment-history-heading" className="text-sm font-semibold">
        {reassessmentCopy(locale, "assessment.reassessment.origin.historyHeading")}
      </h2>
      <ul className="space-y-2">
        {created.map((entry) => (
          <li
            key={entry.reassessmentId}
            className="flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <span>
              {reassessmentCopy(locale, "assessment.reassessment.origin.historyItem", {
                trigger: reassessmentCopy(
                  locale,
                  REASSESSMENT_TRIGGER_MESSAGE_KEYS[entry.triggerType],
                ),
                date: formatReassessmentDay(locale, entry.createdAt),
              })}
            </span>
            <Link
              href={`/assessments/${encodeURIComponent(entry.targetAssessmentId!)}`}
              className={buttonVariants({ size: "sm", variant: "outline" })}
            >
              {reassessmentCopy(locale, "assessment.reassessment.origin.historyOpen")}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
