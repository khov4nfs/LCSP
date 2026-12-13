"use client";

import { useAppLocale } from "@/components/providers/locale-provider";

import { reassessmentCopy } from "../../utils/reassessment-copy";

/**
 * Business purpose: Make clear that a reassessment is always a full run, so no one expects earlier decisions to be
 * silently reused across legal versions.
 * Business rules:
 * - Informational only; the run type is not a choice in this version.
 * Execution flow:
 * 1. Show the run type and what it means.
 * Failure cases:
 * - None.
 * Side effects:
 * - Presentational only.
 */
export function ReassessmentExecutionNote() {
  const locale = useAppLocale();
  return (
    <section
      aria-labelledby="reassessment-execution-heading"
      className="rounded-lg border border-border bg-muted/40 p-4"
    >
      <h2 id="reassessment-execution-heading" className="text-sm font-semibold">
        {reassessmentCopy(locale, "assessment.reassessment.execution.heading")}
      </h2>
      <p className="mt-1 text-sm font-medium">
        {reassessmentCopy(locale, "assessment.reassessment.execution.full")}
      </p>
      <p className="mt-0.5 text-sm text-muted-foreground">
        {reassessmentCopy(locale, "assessment.reassessment.execution.fullHint")}
      </p>
    </section>
  );
}
