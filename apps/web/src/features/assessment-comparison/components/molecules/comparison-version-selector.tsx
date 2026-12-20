"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeftRight } from "lucide-react";
import { useAppLocale } from "@/components/providers/locale-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { reassessmentCopy } from "@/features/assessment-reassessment/utils/reassessment-copy";
import { useAssessmentHistoryQuery } from "@/lib/api/assessment-comparison-queries";
import { useCustomerTrackingOverviewQuery } from "@/lib/api/tracking-queries";
import { assessmentComparisonHref } from "../../utils/comparison-href";
import {
  buildComparisonSelectModel,
  resolveComparisonVersionOptions,
} from "../../utils/comparison-version-options";

/**
 * Business purpose: Allow customers to pick two assessment versions (scoped to the active assessment lineage when opened from an assessment)
 * and navigate directly to their rule-by-rule comparison.
 * Business rules:
 * - Both base and target assessments must be selected and distinct before navigating.
 * - When `initialBaseId` or `initialTargetId` is present, dropdown options strictly list versions of that assessment's connected reassessment lineage.
 * - When opened standalone without an anchor assessment ID, dropdown options fall back to the customer's tracking overview list.
 * - Selected trigger displays the assessment's human name rather than raw assessment UUIDs.
 * Execution flow:
 * 1. Load the connected reassessment history when an anchor ID exists, or the tracking overview list for standalone entry.
 * 2. Build Base UI select items and human label resolver so closed triggers display assessment names cleanly.
 * 3. Track base and target selections, allowing swap or direct submission to `/assessments/[baseId]/compare/[targetId]`.
 * Failure cases:
 * - Selecting the same assessment on both sides disables submission and shows an inline warning.
 * Side effects:
 * - Client-side route navigation on submit.
 */
export function ComparisonVersionSelector({
  initialBaseId = "",
  initialTargetId = "",
}: {
  initialBaseId?: string;
  initialTargetId?: string;
}) {
  const locale = useAppLocale();
  const router = useRouter();
  const copy = (
    key: Parameters<typeof reassessmentCopy>[1],
    values?: Record<string, string | number>,
  ) => reassessmentCopy(locale, key, values);

  // Why: Clicking Compare from an assessment should only present versions belonging to that assessment rather than every workspace assessment.
  // How: Derive `anchorId` from initial route/query selection; fetch its connected reassessment graph when anchored and disable global overview fetch.
  // Invariants: Both `Bản gốc` and `Bản đối chiếu` share the identical scoped version list while preserving standalone `/assessments/compare` behavior.
  const anchorId = initialBaseId || initialTargetId;
  const historyQuery = useAssessmentHistoryQuery(anchorId);
  const overviewQuery = useCustomerTrackingOverviewQuery("", 0, {
    enabled: !anchorId,
  });

  const isLoading = anchorId ? historyQuery.isPending : overviewQuery.isPending;
  const assessments = resolveComparisonVersionOptions({
    anchorAssessmentId: anchorId,
    history: historyQuery.data,
    overviewAssessments: overviewQuery.data?.assessments ?? [],
  });

  const placeholder = copy("assessment.comparison.selector.placeholder");
  const { items: selectItems, resolveLabel } = buildComparisonSelectModel(
    assessments,
    placeholder,
  );

  const [baseId, setBaseId] = useState(initialBaseId);
  const [targetId, setTargetId] = useState(initialTargetId);

  const sameSelected = Boolean(baseId && targetId && baseId === targetId);
  const canSubmit = Boolean(baseId && targetId && baseId !== targetId);

  function handleSwap() {
    setBaseId(targetId);
    setTargetId(baseId);
  }

  function handleCompare() {
    if (!canSubmit) return;
    // Mark the submitted pair so links that merely prefill the selector stay idle.
    router.push(`${assessmentComparisonHref(baseId, targetId)}?run=1`);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{copy("assessment.comparison.selector.heading")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!isLoading && assessments.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {copy("assessment.comparison.selector.emptyList")}
          </p>
        ) : (
          <>
            {/* Why: Wrap each Select in `.relative` inside `flex-col gap-1.5` instead of `space-y-1.5` so Base UI's trailing hidden `<input>` never injects 6px bottom margin below `SelectTrigger`.
                How: All four controls (`SelectTrigger`, icon `Button`, `SelectTrigger`, submit `Button`) share `h-8` and `md:items-end`, keeping controls vertically aligned on one baseline.
                Invariants: Swap and Compare buttons align flush with both Select triggers without horizontal overflow. */}
            <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] md:items-end">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="comparison-base-select">
                  {copy("assessment.comparison.selector.baseLabel")}
                </Label>
                <div className="relative">
                  <Select
                    items={selectItems}
                    value={baseId}
                    onValueChange={(value) => setBaseId(value ?? "")}
                  >
                    <SelectTrigger
                      id="comparison-base-select"
                      className="w-full"
                    >
                      <SelectValue placeholder={placeholder}>
                        {(selected: string | null) => resolveLabel(selected)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {assessments.map((item) => (
                        <SelectItem
                          key={item.assessmentId}
                          value={item.assessmentId}
                        >
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={copy("assessment.comparison.selector.swap")}
                onClick={handleSwap}
                disabled={!baseId && !targetId}
              >
                <ArrowLeftRight aria-hidden="true" />
              </Button>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="comparison-target-select">
                  {copy("assessment.comparison.selector.targetLabel")}
                </Label>
                <div className="relative">
                  <Select
                    items={selectItems}
                    value={targetId}
                    onValueChange={(value) => setTargetId(value ?? "")}
                  >
                    <SelectTrigger
                      id="comparison-target-select"
                      className="w-full"
                    >
                      <SelectValue placeholder={placeholder}>
                        {(selected: string | null) => resolveLabel(selected)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {assessments.map((item) => (
                        <SelectItem
                          key={item.assessmentId}
                          value={item.assessmentId}
                        >
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <Button
                type="button"
                onClick={handleCompare}
                disabled={!canSubmit}
              >
                {copy("assessment.comparison.selector.submit")}
              </Button>
            </div>
            {sameSelected ? (
              <p role="alert" className="text-sm text-destructive">
                {copy("assessment.comparison.selector.sameWarning")}
              </p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
