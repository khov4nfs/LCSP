"use client";

import Link from "next/link";

import { useAppLocale } from "@/components/providers/locale-provider";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useReassessmentChildrenQuery } from "@/lib/api/reassessment-queries";
import { assessmentComparisonHref } from "@/features/assessment-comparison/utils/comparison-href";

import { REASSESSMENT_TRIGGER_MESSAGE_KEYS } from "../../config/reassessment.config";
import {
  formatReassessmentDay,
  reassessmentCopy,
} from "../../utils/reassessment-copy";

/**
 * Business purpose: Show the reassessments made from an assessment, so a history that branches (several reruns from
 * one original) stays traceable from the original report.
 * Business rules:
 * - Newest first as served; each entry opens the new assessment and offers comparison from the parent.
 * - An assessment with no reassessments, or a failed lookup, renders nothing.
 * Execution flow:
 * 1. Read the lineage children. 2. List each with its reason, date and links to open or compare it.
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
    <section aria-labelledby="reassessment-history-heading">
      <Card size="sm">
        <CardHeader>
          <CardTitle>
            <h2 id="reassessment-history-heading">
              {reassessmentCopy(
                locale,
                "assessment.reassessment.origin.historyHeading",
              )}
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2">
            {created.map((entry) => (
              <li
                key={entry.reassessmentId}
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <span>
                  {reassessmentCopy(
                    locale,
                    "assessment.reassessment.origin.historyItem",
                    {
                      trigger: reassessmentCopy(
                        locale,
                        REASSESSMENT_TRIGGER_MESSAGE_KEYS[entry.triggerType],
                      ),
                      date: formatReassessmentDay(locale, entry.createdAt),
                    },
                  )}
                </span>
                <div className="flex flex-wrap gap-2">
                  {/* Keep the selected reassessment as the current side, even when several branches exist. */}
                  <Link
                    href={assessmentComparisonHref(
                      assessmentId,
                      entry.targetAssessmentId!,
                    )}
                    className={buttonVariants({
                      size: "sm",
                      variant: "outline",
                    })}
                  >
                    {reassessmentCopy(
                      locale,
                      "assessment.comparison.compareAction",
                    )}
                  </Link>
                  <Link
                    href={`/assessments/${encodeURIComponent(entry.targetAssessmentId!)}`}
                    className={buttonVariants({
                      size: "sm",
                      variant: "outline",
                    })}
                  >
                    {reassessmentCopy(
                      locale,
                      "assessment.reassessment.origin.historyOpen",
                    )}
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  );
}
