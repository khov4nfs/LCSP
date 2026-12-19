"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useAppLocale } from "@/components/providers/locale-provider";
import { WorkspaceScrollFrame } from "@/components/organisms/workspace-scroll-frame";
import { buttonVariants } from "@/components/ui/button";
import { reassessmentCopy } from "@/features/assessment-reassessment/utils/reassessment-copy";
import { ComparisonVersionSelector } from "../molecules/comparison-version-selector";

/**
 * Business purpose: Provide a standalone workspace entry point where customers can choose any two assessments
 * to compare—even before a final report is published.
 * Business rules:
 * - Pre-populates base/target IDs when provided via URL query parameters.
 * Execution flow:
 * 1. Render header with back link to `/assessments`.
 * 2. Render `ComparisonVersionSelector` with optional initial IDs.
 * Failure cases:
 * - None; selector handles empty or loading assessment lists.
 * Side effects:
 * - None.
 */
export function ComparisonPickerView({
  initialBaseId = "",
  initialTargetId = "",
}: {
  initialBaseId?: string;
  initialTargetId?: string;
}) {
  const locale = useAppLocale();
  const copy = (key: Parameters<typeof reassessmentCopy>[1]) =>
    reassessmentCopy(locale, key);

  return (
    <WorkspaceScrollFrame>
      <header className="space-y-3">
        <Link
          href="/assessments"
          className={buttonVariants({ size: "sm", variant: "ghost" })}
        >
          <ArrowLeft aria-hidden="true" /> {copy("assessment.comparison.back")}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          {copy("assessment.comparison.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {copy("assessment.comparison.selector.pickerSubtitle")}
        </p>
      </header>
      <ComparisonVersionSelector
        initialBaseId={initialBaseId}
        initialTargetId={initialTargetId}
      />
    </WorkspaceScrollFrame>
  );
}
