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
import { useCustomerTrackingOverviewQuery } from "@/lib/api/tracking-queries";
import { assessmentComparisonHref } from "../../utils/comparison-href";

/**
 * Business purpose: Allow customers to pick any two owned assessments (with or without a published final report)
 * and navigate directly to their rule-by-rule comparison.
 * Business rules:
 * - Both base and target assessments must be selected and distinct before navigating.
 * - Assessments without a final report remain selectable because comparison supports live rule decisions.
 * Execution flow:
 * 1. Load the customer's assessments from the tracking overview query.
 * 2. Track base and target selections, allowing swap or direct submission.
 * 3. Navigate to `/assessments/[baseId]/compare/[targetId]` on submit.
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

  const overviewQuery = useCustomerTrackingOverviewQuery("", 0);
  const assessments = overviewQuery.data?.assessments ?? [];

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
    router.push(assessmentComparisonHref(baseId, targetId));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{copy("assessment.comparison.selector.heading")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!overviewQuery.isPending && assessments.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {copy("assessment.comparison.selector.emptyList")}
          </p>
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-[1fr_auto_1fr_auto] md:items-end">
              <div className="space-y-1.5">
                <Label htmlFor="comparison-base-select">
                  {copy("assessment.comparison.selector.baseLabel")}
                </Label>
                <Select
                  value={baseId}
                  onValueChange={(value) => setBaseId(value ?? "")}
                >
                  <SelectTrigger id="comparison-base-select" className="w-full">
                    <SelectValue
                      placeholder={copy(
                        "assessment.comparison.selector.placeholder",
                      )}
                    />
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

              <div className="space-y-1.5">
                <Label htmlFor="comparison-target-select">
                  {copy("assessment.comparison.selector.targetLabel")}
                </Label>
                <Select
                  value={targetId}
                  onValueChange={(value) => setTargetId(value ?? "")}
                >
                  <SelectTrigger
                    id="comparison-target-select"
                    className="w-full"
                  >
                    <SelectValue
                      placeholder={copy(
                        "assessment.comparison.selector.placeholder",
                      )}
                    />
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
