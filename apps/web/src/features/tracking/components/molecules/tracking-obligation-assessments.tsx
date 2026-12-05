"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { appLocale } from "@/lib/locale";
import { useCustomerTrackingObligationAssessmentsPages } from "@/lib/api/tracking-queries";
import {
  formatTrackingDate,
  trackingMessage,
} from "../../utils/tracking-display";
import type { TrackingObligationAssessmentsProps } from "../../types/tracking-ui.types";
import {
  TrackingFreshnessBadge,
  TrackingOutcomeBadge,
  TrackingTrustBadge,
} from "./tracking-status-badge";

export function TrackingObligationAssessments({
  ruleSetVersionId,
  assessmentRuleId,
  assessments,
  affectedAssessmentCount,
  outcome,
  freshness,
}: TrackingObligationAssessmentsProps) {
  const [expanded, setExpanded] = useState(false);
  const query = useCustomerTrackingObligationAssessmentsPages(
    { ruleSetVersionId, assessmentRuleId, outcome, freshness, limit: 20 },
    assessments.length,
    expanded,
  );
  const additionalAssessments =
    query.data?.pages.flatMap((page) => page.items) ?? [];
  const visibleAssessments = [...assessments, ...additionalAssessments];
  const hasMore =
    query.data?.pages.at(-1)?.pagination.hasMore ??
    visibleAssessments.length < affectedAssessmentCount;

  return (
    <div className="flex flex-col gap-2 lg:min-w-88">
      {visibleAssessments.map((assessment) => (
        <Link
          key={assessment.assessmentId}
          href={`/assessments/${encodeURIComponent(assessment.assessmentId)}`}
          className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-card px-3.5 py-2.5 text-sm transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="min-w-0">
            <span className="block truncate font-medium text-foreground">
              {assessment.assessmentName}
            </span>
            {assessment.observedAt ? (
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {trackingMessage("observedAt")}:{" "}
                {formatTrackingDate(assessment.observedAt)}
              </span>
            ) : null}
          </span>
          <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            <TrackingOutcomeBadge outcome={assessment.outcome} />
            <TrackingFreshnessBadge status={assessment.freshnessStatus} />
            <TrackingTrustBadge status={assessment.trustStatus} />
          </span>
        </Link>
      ))}
      {hasMore ? (
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => {
              if (!expanded) setExpanded(true);
              else void query.fetchNextPage();
            }}
          >
            {query.isFetchingNextPage
              ? trackingMessage("loading")
              : trackingMessage("loadMoreAssessments")}
          </Button>
          <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
            {visibleAssessments.length.toLocaleString(appLocale)} /{" "}
            {affectedAssessmentCount.toLocaleString(appLocale)}
          </p>
        </div>
      ) : null}
      {query.isError ? (
        <p className="text-sm text-destructive" role="alert">
          {trackingMessage("errorDescription")}
        </p>
      ) : null}
    </div>
  );
}
