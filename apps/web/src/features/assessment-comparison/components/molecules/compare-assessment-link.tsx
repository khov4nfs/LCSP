"use client";

import Link from "next/link";
import { GitCompareArrowsIcon } from "lucide-react";
import { useAppLocale } from "@/components/providers/locale-provider";
import { buttonVariants } from "@/components/ui/button";
import { reassessmentCopy } from "@/features/assessment-reassessment/utils/reassessment-copy";
import { useReassessmentOriginQuery } from "@/lib/api/reassessment-queries";
import { assessmentComparisonHref } from "../../utils/comparison-href";

/**
 * Business purpose: Provide a one-click Compare action in the assessment workspace header across all tabs.
 * Business rules:
 * - When the assessment is a reassessment with a known origin, link directly to comparing its base against itself.
 * - Otherwise, link to the standalone comparison picker pre-filled with this assessment as the base.
 * Execution flow:
 * 1. Read optional reassessment origin metadata.
 * 2. Compute the target comparison URL and render an outline link button.
 * Failure cases:
 * - If origin lookup fails or is pending, fall back to the comparison picker URL without blocking the header.
 * Side effects:
 * - Read-only BFF query for reassessment origin.
 */
export function CompareAssessmentLink({
  assessmentId,
}: {
  assessmentId: string;
}) {
  const locale = useAppLocale();
  const origin = useReassessmentOriginQuery(assessmentId).data;
  // Why: A reassessment already has a natural base-to-target pair, while standalone assessments let the user pick the other side.
  const href = origin
    ? assessmentComparisonHref(origin.baseAssessmentId, assessmentId)
    : `/assessments/compare?baseId=${encodeURIComponent(assessmentId)}`;

  return (
    <Link href={href} className={buttonVariants({ variant: "outline" })}>
      <GitCompareArrowsIcon aria-hidden="true" />
      {reassessmentCopy(locale, "assessment.comparison.compareAction")}
    </Link>
  );
}
