"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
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
import { cn } from "@/lib/utils";
import { ApiRequestError } from "@/lib/api/api-request";
import { useAssessmentComparisonQuery } from "@/lib/api/assessment-comparison-queries";
import { reassessmentCopy } from "@/features/assessment-reassessment/utils/reassessment-copy";
import type {
  ComparisonCopy,
  ComparisonPresentation,
} from "../../types/comparison.types";
import { ComparisonAttributionPanel } from "../molecules/comparison-attribution-panel";
import { ComparisonDigestFooter } from "../molecules/comparison-digest-footer";
import { ComparisonProgressCard } from "../molecules/comparison-progress-card";
import { ComparisonScopeNotice } from "../molecules/comparison-scope-notice";
import { ComparisonSummaryStrip } from "../molecules/comparison-summary-strip";
import { ComparisonVersionSelector } from "../molecules/comparison-version-selector";
import { ComparisonRuleList } from "./comparison-rule-list";
import { comparisonRuleKey } from "../../utils/comparison-view";

// The data view accepts a validated comparison so all sections render from the same set of source pins.
export function AssessmentComparisonContent({
  comparison,
  copy,
  locale,
  onRefresh,
  isRefreshing = false,
  selectedRuleKey = null,
  onSelectRule = () => {},
}: ComparisonPresentation & {
  comparison: AssessmentComparison;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  selectedRuleKey?: string | null;
  onSelectRule?: (key: string | null) => void;
}) {
  const total = comparison.summary.commonRuleCount;
  const overviewClassName = selectedRuleKey ? "hidden lg:contents" : "contents";
  return (
    <>
      {/* The mobile detail replaces the overview while desktop keeps the surrounding comparison. */}
      <div className={overviewClassName}>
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
          <ComparisonSummaryStrip
            summary={comparison.summary}
            rules={comparison.rules}
            copy={copy}
          />
        </section>
      </div>
      {/* Group navigation and the verdict rows share the same pinned comparison. */}
      <ComparisonRuleList
        key={`${comparison.base.assessmentId}:${comparison.target.assessmentId}`}
        rules={comparison.rules}
        reports={comparison}
        copy={copy}
        locale={locale}
        selectedRuleKey={selectedRuleKey}
        onSelectRule={onSelectRule}
      />
      <div className={overviewClassName}>
        <ComparisonAttributionPanel
          attribution={comparison.attribution}
          copy={copy}
        />
        <ComparisonDigestFooter comparison={comparison} copy={copy} />
      </div>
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
  const searchParams = useSearchParams();
  // Prefilled pairs can have cached data; show and load results only on the submitted URL.
  const submitted = searchParams.get("run") === "1";
  const query = useAssessmentComparisonQuery(baseId, targetId, submitted);
  const requestedRule = searchParams.get("rule");
  const selectedRuleKey =
    submitted &&
    query.data?.rules.some((rule) => comparisonRuleKey(rule) === requestedRule)
      ? requestedRule
      : null;
  const lastSelectedRule = useRef<string | null>(null);
  const listScrollTop = useRef<number | null>(null);
  useEffect(() => {
    // Returning from mobile detail restores focus to the same, still-mounted rule choice.
    const previous = lastSelectedRule.current;
    lastSelectedRule.current = selectedRuleKey;
    if (
      previous &&
      !selectedRuleKey &&
      !window.matchMedia("(min-width: 1024px)").matches
    ) {
      const choice = document.querySelector<HTMLButtonElement>(
        `[data-comparison-rule="${CSS.escape(previous)}"]`,
      );
      const frame = choice?.closest<HTMLElement>(
        '[data-surface="assessment-workspace"]',
      );
      if (frame && listScrollTop.current !== null) {
        choice?.focus({ preventScroll: true });
        frame.scrollTop = listScrollTop.current;
      } else {
        choice?.focus();
      }
      listScrollTop.current = null;
    }
  }, [selectedRuleKey]);
  const unavailable =
    query.error instanceof ApiRequestError &&
    query.error.problemCode ===
      ASSESSMENT_COMPARISON_ERROR_CODES.REPORT_UNAVAILABLE;
  return (
    <WorkspaceScrollFrame>
      <div className={cn("contents", selectedRuleKey && "max-lg:hidden")}>
        <header className="space-y-3">
          <Link
            href={`/assessments/${encodeURIComponent(baseId)}`}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            <ArrowLeft aria-hidden="true" />{" "}
            {copy("assessment.comparison.back")}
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
      </div>
      {submitted && query.isPending ? (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Spinner aria-hidden="true" />
          {copy("assessment.comparison.loading")}
        </p>
      ) : null}
      {submitted && query.isError ? (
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
      {submitted && !query.isError && query.data ? (
        <AssessmentComparisonContent
          comparison={query.data}
          copy={copy}
          locale={locale}
          onRefresh={() => void query.refetch()}
          isRefreshing={query.isFetching}
          selectedRuleKey={selectedRuleKey}
          onSelectRule={(key) => {
            // Next tracks native history updates without reloading the assessment pair or remounting the sidebar.
            const url = new URL(window.location.href);
            if (key) url.searchParams.set("rule", key);
            else url.searchParams.delete("rule");
            if (key === selectedRuleKey) return;
            // On mobile the same workspace scroller hosts the list and the detail page in turn.
            if (
              key &&
              !selectedRuleKey &&
              !window.matchMedia("(min-width: 1024px)").matches
            ) {
              const frame = document
                .getElementById("comparison-rules")
                ?.closest<HTMLElement>('[data-surface="assessment-workspace"]');
              listScrollTop.current = frame?.scrollTop ?? null;
            }
            if (key) window.history.pushState(null, "", url);
            else window.history.replaceState(null, "", url);
          }}
        />
      ) : null}
    </WorkspaceScrollFrame>
  );
}
