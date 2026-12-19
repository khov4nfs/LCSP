"use client";

import Link from "next/link";
import { ArrowLeft, RefreshCw } from "lucide-react";
import {
  ASSESSMENT_COMPARISON_ERROR_CODES,
  type AssessmentComparison,
} from "@lcsp/contracts/assessment-domain";
import { useAppLocale } from "@/components/providers/locale-provider";
import { WorkspaceScrollFrame } from "@/components/organisms/workspace-scroll-frame";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ApiRequestError } from "@/lib/api/api-request";
import { useAssessmentComparisonQuery } from "@/lib/api/assessment-comparison-queries";
import { reassessmentCopy } from "@/features/assessment-reassessment/utils/reassessment-copy";
import type {
  ComparisonCopy,
  ComparisonPresentation,
} from "../../types/comparison.types";
import { ComparisonAttributionPanel } from "../molecules/comparison-attribution-panel";
import { ComparisonDigestFooter } from "../molecules/comparison-digest-footer";
import { ComparisonGroupBreakdown } from "../molecules/comparison-group-breakdown";
import { ComparisonProgressCard } from "../molecules/comparison-progress-card";
import { ComparisonScopeNotice } from "../molecules/comparison-scope-notice";
import { ComparisonSummaryStrip } from "../molecules/comparison-summary-strip";
import { ComparisonVersionSelector } from "../molecules/comparison-version-selector";
import { ComparisonRuleList } from "./comparison-rule-list";

// The data view accepts a validated comparison so all sections render from the same set of source pins.
export function AssessmentComparisonContent({
  comparison,
  copy,
  locale,
  onRefresh,
  isRefreshing = false,
}: ComparisonPresentation & {
  comparison: AssessmentComparison;
  onRefresh?: () => void;
  isRefreshing?: boolean;
}) {
  const total = comparison.summary.commonRuleCount;
  return (
    <>
      {comparison.isProvisional ? (
        <Alert className="flex flex-wrap items-center justify-between gap-3">
          <AlertDescription>
            {copy("assessment.comparison.provisionalNotice")}
          </AlertDescription>
          {onRefresh ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRefresh}
              disabled={isRefreshing}
            >
              <RefreshCw aria-hidden="true" />
              {copy("assessment.comparison.refresh")}
            </Button>
          ) : null}
        </Alert>
      ) : null}
      <ComparisonScopeNotice scope={comparison.scope} copy={copy} />
      <section className="space-y-3" aria-labelledby="comparison-progress">
        <h2 id="comparison-progress" className="font-semibold">
          {copy("assessment.comparison.progressHeading")}
        </h2>
        {!total ? (
          <p className="text-sm text-muted-foreground">
            {copy("assessment.comparison.emptyProgress")}
          </p>
        ) : null}
        <div className="grid gap-3 md:grid-cols-2">
          <ComparisonProgressCard
            side={comparison.base}
            counts={comparison.summary.base}
            label={copy("assessment.comparison.previousLabel")}
            total={total}
            locale={locale}
            copy={copy}
          />
          <ComparisonProgressCard
            side={comparison.target}
            counts={comparison.summary.target}
            label={copy("assessment.comparison.currentLabel")}
            total={total}
            locale={locale}
            copy={copy}
          />
        </div>
        <ComparisonSummaryStrip summary={comparison.summary} copy={copy} />
      </section>
      <ComparisonGroupBreakdown
        rules={comparison.rules}
        copy={copy}
        locale={locale}
      />
      <ComparisonRuleList
        key={comparison.comparisonDigest}
        rules={comparison.rules}
        copy={copy}
      />
      <ComparisonAttributionPanel
        attribution={comparison.attribution}
        copy={copy}
      />
      <ComparisonDigestFooter comparison={comparison} copy={copy} />
    </>
  );
}

// Share the wide scrolling frame with reassessment and keep report availability errors actionable.
export function AssessmentComparisonView({
  baseId,
  targetId,
}: {
  baseId: string;
  targetId: string;
}) {
  const locale = useAppLocale();
  const copy: ComparisonCopy = (key, values) =>
    reassessmentCopy(locale, key, values);
  const query = useAssessmentComparisonQuery(baseId, targetId);
  const unavailable =
    query.error instanceof ApiRequestError &&
    query.error.problemCode ===
      ASSESSMENT_COMPARISON_ERROR_CODES.REPORT_UNAVAILABLE;
  return (
    <WorkspaceScrollFrame>
      <header className="space-y-3">
        <Link
          href={`/assessments/${encodeURIComponent(baseId)}`}
          className={buttonVariants({ size: "sm", variant: "ghost" })}
        >
          <ArrowLeft aria-hidden="true" /> {copy("assessment.comparison.back")}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          {copy("assessment.comparison.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {copy("assessment.comparison.subtitle")}
        </p>
      </header>
      {/* Why: Keying by the ordered pair resets controlled selector state whenever the route pair updates. */}
      <ComparisonVersionSelector
        key={`${baseId}:${targetId}`}
        initialBaseId={baseId}
        initialTargetId={targetId}
      />
      {query.isPending ? (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Spinner aria-hidden="true" />
          {copy("assessment.comparison.loading")}
        </p>
      ) : null}
      {query.isError ? (
        <Alert
          variant={unavailable ? "default" : "destructive"}
          className="flex flex-wrap items-center justify-between gap-3"
        >
          <AlertDescription>
            {copy(
              unavailable
                ? "assessment.comparison.unavailable"
                : "assessment.comparison.loadError",
            )}
          </AlertDescription>
          {!unavailable ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
            >
              {copy("assessment.comparison.retry")}
            </Button>
          ) : null}
        </Alert>
      ) : null}
      {!query.isError && query.data ? (
        <AssessmentComparisonContent
          comparison={query.data}
          copy={copy}
          locale={locale}
          onRefresh={() => void query.refetch()}
          isRefreshing={query.isFetching}
        />
      ) : null}
    </WorkspaceScrollFrame>
  );
}
