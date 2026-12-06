"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeftIcon, ChevronRightIcon } from "lucide-react";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  TRACKING_FRESHNESS_STATUSES,
  TRACKING_RULE_OUTCOMES,
  type CustomerTrackingAssessmentItem,
  type RuleCatalogGroupId,
  type TrackingFreshnessStatus,
  type TrackingRuleOutcome,
} from "@lcsp/contracts/assessment-domain";
import { LOCALES } from "@lcsp/contracts/shared";
import { WorkspacePageContainer } from "@/components/atoms/workspace-page-container";
import { CoverageDonut } from "@/components/molecules/coverage-donut";
import { OutcomeLegend } from "@/components/molecules/outcome-legend";
import { DASHBOARD_SURFACES } from "@/components/types/dashboard-primitives.types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { appLocale } from "@/lib/locale";
import {
  useCustomerTrackingObligationsQuery,
  useCustomerTrackingOverviewQuery,
} from "@/lib/api/tracking-queries";
import { TrackingSection } from "../molecules/tracking-section";
import { TrackingError } from "../molecules/tracking-error";
import {
  TrackingFreshnessBadge,
  TrackingOutcomeBadge,
  TrackingTrustBadge,
} from "../molecules/tracking-status-badge";
import { TrackingEmptyState } from "../molecules/tracking-empty-state";
import { TrackingFilterSelect } from "../molecules/tracking-filter-select";
import { TrackingPagination } from "../molecules/tracking-pagination";
import { trackingMessage } from "../../utils/tracking-display";
import { useWorkspaceBreadcrumbTrail } from "@/features/workspace/hooks/use-workspace-breadcrumb-trail";

function resolveMainGroupLabel(mainGroup: string | null): string | null {
  if (!mainGroup) return null;
  const definition =
    RULE_CATALOG_GROUP_DEFINITIONS[mainGroup as RuleCatalogGroupId];
  if (!definition) return mainGroup;
  return appLocale === LOCALES[1] ? definition.nameVi : definition.nameEn;
}

/**
 * Business purpose: Present compliance obligations organized assessment-first so users inspect
 * assessment summaries before drilling into paginated rule obligations with qualifier,
 * investigation goals, and main group details.
 * Business rules:
 * - Default view aggregates compliance outcomes per assessment; clicking an assessment loads
 *   paginated obligations scoped to that assessment.
 * - Changing filters resets obligation pagination to offset 0.
 * Execution flow:
 * 1. Load owner-scoped assessment summaries when no assessment is selected.
 * 2. Load assessment-scoped obligations (10 per page) when an assessment is selected.
 * Failure cases:
 * - Query errors render TrackingError with retry without fabricating compliance counts.
 * Side effects:
 * - Read-only BFF queries.
 */
export function TrackingCompliancePage({
  embedded = false,
}: {
  /** Omit the outer WorkspacePageContainer and duplicate H1 when rendered inside a parent tab shell. */
  embedded?: boolean;
} = {}) {
  const [selectedAssessment, setSelectedAssessment] =
    useState<CustomerTrackingAssessmentItem | null>(null);
  const [assessmentOffset, setAssessmentOffset] = useState(0);
  const [outcome, setOutcome] = useState<TrackingRuleOutcome>();
  const [freshness, setFreshness] = useState<TrackingFreshnessStatus>();
  const [obligationOffset, setObligationOffset] = useState(0);

  useWorkspaceBreadcrumbTrail(
    20,
    selectedAssessment
      ? [{ key: "selected-assessment", label: selectedAssessment.name }]
      : null,
  );

  const overviewQuery = useCustomerTrackingOverviewQuery("", assessmentOffset);
  const obligationsQuery = useCustomerTrackingObligationsQuery({
    assessmentId: selectedAssessment?.assessmentId,
    limit: 10,
    offset: obligationOffset,
    outcome,
    freshness,
  });

  if (!selectedAssessment) {
    const overview = overviewQuery.data;
    const summary = overview?.complianceSummary;
    const denominator = summary
      ? summary.compliantCount +
        summary.nonCompliantCount +
        summary.unresolvedCount +
        summary.notApplicableCount
      : 0;
    const segments = summary
      ? [
          {
            key: TRACKING_RULE_OUTCOMES.COMPLIANT,
            label: trackingMessage("outcome.COMPLIANT"),
            count: summary.compliantCount,
            color: "var(--status-completed)",
          },
          {
            key: TRACKING_RULE_OUTCOMES.NON_COMPLIANT,
            label: trackingMessage("outcome.NON_COMPLIANT"),
            count: summary.nonCompliantCount,
            color: "var(--status-danger)",
          },
          {
            key: TRACKING_RULE_OUTCOMES.UNRESOLVED,
            label: trackingMessage("outcome.UNRESOLVED"),
            count: summary.unresolvedCount,
            color: "var(--status-warning)",
          },
          {
            key: TRACKING_RULE_OUTCOMES.NOT_APPLICABLE,
            label: trackingMessage("outcome.NOT_APPLICABLE"),
            count: summary.notApplicableCount,
            color: "var(--status-draft)",
          },
        ]
      : [];

    const assessmentListContent = (
      <>
        {!embedded ? (
          <header className="space-y-1">
            <h1 className="font-heading text-2xl font-semibold">
              {trackingMessage("obligationsTitle")}
            </h1>
            <p className="text-sm text-muted-foreground">
              {trackingMessage("obligationsDescription")}
            </p>
          </header>
        ) : null}

        {overviewQuery.isError ? (
          <TrackingError onRetry={() => void overviewQuery.refetch()} />
        ) : null}
        {overviewQuery.isPending ? <Skeleton className="h-72" /> : null}

        {overview && denominator > 0 ? (
          <TrackingSection
            title={trackingMessage("complianceBreakdownTitle")}
            description={trackingMessage("complianceBreakdownSubtitle")}
          >
            <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-center">
              <CoverageDonut
                segments={segments}
                total={denominator}
                centerValue={(
                  summary!.compliantCount + summary!.nonCompliantCount
                ).toLocaleString(appLocale)}
                centerLabel={trackingMessage("coverageResultsReady")}
                size={148}
                strokeWidth={18}
                surface={DASHBOARD_SURFACES.light}
              />
              <div className="w-full min-w-0 flex-1">
                <OutcomeLegend
                  items={segments}
                  denominator={denominator}
                  surface={DASHBOARD_SURFACES.light}
                  locale={appLocale}
                />
              </div>
            </div>
          </TrackingSection>
        ) : null}

        {overview ? (
          <TrackingSection
            title={trackingMessage("assessmentsTitle")}
            description={trackingMessage("assessmentsDescription")}
          >
            {overview.assessments.length ? (
              <>
                <div className="flex flex-col divide-y divide-border/70">
                  {overview.assessments.map((assessment) => (
                    <button
                      key={assessment.assessmentId}
                      type="button"
                      onClick={() => {
                        setSelectedAssessment(assessment);
                        setObligationOffset(0);
                        setOutcome(undefined);
                        setFreshness(undefined);
                      }}
                      className="group flex w-full flex-col gap-3 py-4 text-left transition-colors first:pt-0 last:pb-0 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground group-hover:text-primary">
                            {assessment.name}
                          </span>
                          {assessment.ruleSet.ruleSetVersion ? (
                            <span className="text-xs text-muted-foreground">
                              {trackingMessage("ruleSet")}:{" "}
                              {assessment.ruleSet.ruleSetVersion}
                            </span>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <TrackingFreshnessBadge
                            status={assessment.repository.freshnessStatus}
                          />
                          <TrackingTrustBadge
                            status={assessment.trust.trustStatus}
                          />
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-3">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                          <span>
                            {trackingMessage("outcome.COMPLIANT")}:{" "}
                            <strong className="text-foreground">
                              {assessment.compliance.compliantCount}
                            </strong>
                          </span>
                          <span>·</span>
                          <span>
                            {trackingMessage("outcome.NON_COMPLIANT")}:{" "}
                            <strong className="text-foreground">
                              {assessment.compliance.nonCompliantCount}
                            </strong>
                          </span>
                          <span>·</span>
                          <span>
                            {trackingMessage("outcome.UNRESOLVED")}:{" "}
                            <strong className="text-foreground">
                              {assessment.compliance.unresolvedCount}
                            </strong>
                          </span>
                          <span>·</span>
                          <span>
                            {trackingMessage("outcome.NOT_APPLICABLE")}:{" "}
                            <strong className="text-foreground">
                              {assessment.compliance.notApplicableCount}
                            </strong>
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                          {trackingMessage("viewObligations")}
                          <ChevronRightIcon
                            className="size-4 transition-transform group-hover:translate-x-0.5"
                            aria-hidden="true"
                          />
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
                <div className="mt-4 border-t border-border/70 pt-4">
                  <TrackingPagination
                    total={overview.pagination.total}
                    limit={overview.pagination.limit}
                    offset={assessmentOffset}
                    hasMore={overview.pagination.hasMore}
                    onOffsetChange={setAssessmentOffset}
                    showTotal
                  />
                </div>
              </>
            ) : (
              <TrackingEmptyState className="py-6">
                {trackingMessage("noAssessments")}
              </TrackingEmptyState>
            )}
          </TrackingSection>
        ) : null}
      </>
    );

    return embedded ? (
      <div className="flex flex-col gap-6">{assessmentListContent}</div>
    ) : (
      <WorkspacePageContainer>{assessmentListContent}</WorkspacePageContainer>
    );
  }

  const data = obligationsQuery.data;

  const obligationsContent = (
    <>
      <header className="space-y-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 h-8 gap-1.5 text-muted-foreground hover:text-foreground"
          onClick={() => {
            setSelectedAssessment(null);
            setObligationOffset(0);
          }}
        >
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
          {trackingMessage("backToAssessments")}
        </Button>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h1 className="font-heading text-2xl font-semibold">
              {selectedAssessment.name}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {selectedAssessment.ruleSet.ruleSetVersion ? (
                <span>
                  {trackingMessage("ruleSet")}:{" "}
                  {selectedAssessment.ruleSet.ruleSetVersion}
                </span>
              ) : null}
              <TrackingFreshnessBadge
                status={selectedAssessment.repository.freshnessStatus}
              />
              <TrackingTrustBadge
                status={selectedAssessment.trust.trustStatus}
              />
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            render={
              <Link
                href={`/assessments/${encodeURIComponent(selectedAssessment.assessmentId)}`}
              />
            }
            nativeButton={false}
          >
            {trackingMessage("openAssessment")}
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap gap-3">
        <TrackingFilterSelect
          id="tracking-compliance-outcome"
          label={trackingMessage("filterOutcome")}
          placeholder={trackingMessage("allOutcomes")}
          value={outcome ?? ""}
          options={Object.values(TRACKING_RULE_OUTCOMES).map((value) => ({
            value,
            label: trackingMessage(`outcome.${value}`),
          }))}
          onValueChange={(value) => {
            setOutcome(value ? (value as TrackingRuleOutcome) : undefined);
            setObligationOffset(0);
          }}
          className="min-w-48"
        />
        <TrackingFilterSelect
          id="tracking-compliance-freshness"
          label={trackingMessage("freshness")}
          placeholder={trackingMessage("allFreshness")}
          value={freshness ?? ""}
          options={Object.values(TRACKING_FRESHNESS_STATUSES).map((value) => ({
            value,
            label: trackingMessage(`freshnessState.${value}`),
          }))}
          onValueChange={(value) => {
            setFreshness(
              value ? (value as TrackingFreshnessStatus) : undefined,
            );
            setObligationOffset(0);
          }}
          className="min-w-52"
        />
      </div>

      {obligationsQuery.isError ? (
        <TrackingError onRetry={() => void obligationsQuery.refetch()} />
      ) : null}
      {obligationsQuery.isPending ? <Skeleton className="h-72" /> : null}

      {data ? (
        <TrackingSection
          title={trackingMessage("obligationsForAssessment")}
          description={`${trackingMessage("portfolioCount")}: ${data.pagination.total.toLocaleString(appLocale)}`}
        >
          {data.items.length ? (
            <>
              <div className="flex flex-col divide-y divide-border/70">
                {data.items.map((item) => {
                  const mainGroupLabel = resolveMainGroupLabel(item.mainGroup);
                  return (
                    <article
                      key={`${item.ruleSetVersionId}-${item.assessmentRuleId}`}
                      className="flex flex-col gap-3 py-5 first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <h2 className="text-sm leading-snug font-semibold text-foreground">
                            {item.concept}
                          </h2>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            {mainGroupLabel ? (
                              <Badge variant="secondary" className="font-normal">
                                {trackingMessage("mainGroupLabel")}:{" "}
                                {mainGroupLabel}
                              </Badge>
                            ) : null}
                            <span>
                              {trackingMessage("ruleSet")}:{" "}
                              {item.ruleSetVersion ?? item.ruleSetVersionId}
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-wrap gap-1.5">
                          {item.compliantCount > 0 ? (
                            <TrackingOutcomeBadge
                              outcome={TRACKING_RULE_OUTCOMES.COMPLIANT}
                            />
                          ) : null}
                          {item.nonCompliantCount > 0 ? (
                            <TrackingOutcomeBadge
                              outcome={TRACKING_RULE_OUTCOMES.NON_COMPLIANT}
                            />
                          ) : null}
                          {item.notApplicableCount > 0 ? (
                            <TrackingOutcomeBadge
                              outcome={TRACKING_RULE_OUTCOMES.NOT_APPLICABLE}
                            />
                          ) : null}
                          {item.unresolvedCount > 0 ? (
                            <TrackingOutcomeBadge
                              outcome={TRACKING_RULE_OUTCOMES.UNRESOLVED}
                            />
                          ) : null}
                        </div>
                      </div>

                      {item.qualifiers.length > 0 ||
                      item.investigationGoals.length > 0 ? (
                        <div className="grid gap-3 rounded-lg border border-border/60 bg-muted/30 p-3.5 text-xs md:grid-cols-2">
                          <div>
                            <p className="font-semibold text-foreground">
                              {trackingMessage("qualifiersLabel")}
                            </p>
                            {item.qualifiers.length > 0 ? (
                              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-muted-foreground">
                                {item.qualifiers.map((qualifier, idx) => (
                                  <li key={idx}>{qualifier}</li>
                                ))}
                              </ul>
                            ) : (
                              <p className="mt-1 text-muted-foreground">—</p>
                            )}
                          </div>
                          <div>
                            <p className="font-semibold text-foreground">
                              {trackingMessage("investigationGoalsLabel")}
                            </p>
                            {item.investigationGoals.length > 0 ? (
                              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-muted-foreground">
                                {item.investigationGoals.map((goal, idx) => (
                                  <li key={idx}>{goal}</li>
                                ))}
                              </ul>
                            ) : (
                              <p className="mt-1 text-muted-foreground">—</p>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
              <div className="mt-5 border-t border-border/70 pt-4">
                <TrackingPagination
                  total={data.pagination.total}
                  limit={data.pagination.limit}
                  offset={obligationOffset}
                  hasMore={data.pagination.hasMore}
                  onOffsetChange={setObligationOffset}
                  showTotal
                />
              </div>
            </>
          ) : (
            <TrackingEmptyState className="py-6">
              {trackingMessage("noObligations")}
            </TrackingEmptyState>
          )}
        </TrackingSection>
      ) : null}
    </>
  );

  return embedded ? (
    <div className="flex flex-col gap-6">{obligationsContent}</div>
  ) : (
    <WorkspacePageContainer>{obligationsContent}</WorkspacePageContainer>
  );
}
