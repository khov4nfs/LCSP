import type { ReactNode } from "react";
import {
  STATUS_BADGE_TONES,
  StatusBadge,
} from "@/components/atoms/status-badge";
import { resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";

import type { PreviousResultSummary } from "../../utils/previous-result";

/** One outcome column of the banner: label key, count and the semantic colour shared by its number and its bar segment. */
interface ScopeMetric {
  key: string;
  labelKey: string;
  count: number;
  color: string;
}

/**
 * Business purpose: Render the dark `Assessment scope` banner so the customer sees how many evaluated rules already have a compliance result and how all selected rules split across outcomes.
 * Business rules:
 * - Counts come only from the supplied rule summary; the banner never infers a verdict for a rule without one.
 * - The headline displays only the count of rules that already have a result (never an `a / b` ratio).
 * - `Needs information` is flagged beside the headline only when at least one rule is waiting on the customer.
 * - An optional runtime-control slot uses the caller’s existing execution permissions.
 * - With zero rules the banner shows `0` and an empty bar instead of dividing by zero.
 * Execution flow:
 * 1. Show `summary.withResult` as the headline count beside `scopeBannerLabel`.
 * 2. Show compliant, non-compliant, insufficient-evidence (only when present), other-results (only when present), needs-information and pending-results counts in separate columns.
 * 3. Draw one proportional bar segment per non-empty outcome.
 * Failure cases:
 * - A zero total renders no bar segments.
 * Side effects:
 * - None; pure presentational molecule.
 */
export function AssessmentScopeBanner({
  summary,
  controls,
}: {
  summary: PreviousResultSummary;
  controls?: ReactNode;
}) {
  const label = (key: string) =>
    resolveAppMessage(
      `pages.assessmentWorkspace.selectedAudit.${key}` as Parameters<
        typeof resolveAppMessage
      >[0],
    );
  const metrics: ScopeMetric[] = [
    {
      key: "compliant",
      labelKey: "previousCompliant",
      count: summary.compliant,
      color: "var(--outcome-compliant)",
    },
    {
      key: "nonCompliant",
      labelKey: "previousNonCompliant",
      count: summary.nonCompliant,
      color: "var(--outcome-non-compliant)",
    },
    // Why: Always surface "Chưa đủ chứng cứ" (insufficientEvidence) and "Không áp dụng" (otherResults when tracked)
    // as explicit outcome columns instead of hiding insufficientEvidence at 0 or grouping under "Kết quả khác".
    {
      key: "insufficientEvidence",
      labelKey: "previousInsufficientEvidence",
      count: summary.insufficientEvidence,
      color: "var(--outcome-unresolved)",
    },
    ...(summary.otherResults !== undefined
      ? [
          {
            key: "otherResults",
            labelKey: "otherResults",
            count: summary.otherResults,
            color: "var(--status-draft)",
          },
        ]
      : []),
    {
      key: "needsInformation",
      labelKey: "previousNeedsInformation",
      count: summary.needsInformation,
      color: "var(--outcome-unresolved)",
    },
    {
      key: "notRequested",
      labelKey: "pendingResults",
      count: summary.notRequested,
      color: "var(--status-draft)",
    },
  ];

  return (
    <section
      aria-label={resolveAppMessage(
        "pages.assessmentWorkspace.findings.scopeBannerAria",
      )}
      data-slot="assessment-scope-banner"
      className="space-y-4 overflow-hidden rounded-2xl bg-linear-to-r from-bento-from to-bento-to px-5 py-4 text-bento-foreground shadow-xs"
    >
      <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
        <div className="min-w-44 shrink-0">
          <div className="flex items-center gap-3">
            {/* Why: The label already reads "rules with an assessment result", so show the exact ready count rather than an a/b denominator ratio. */}
            <p className="text-3xl leading-tight font-semibold text-bento-heading">
              {summary.withResult.toLocaleString(appLocale)}
            </p>
            {summary.needsInformation > 0 ? (
              <StatusBadge tone={STATUS_BADGE_TONES.warning}>
                {label("previousNeedsInformation")}
              </StatusBadge>
            ) : null}
          </div>
          <p className="text-sm">
            {resolveAppMessage(
              "pages.assessmentWorkspace.findings.scopeBannerLabel",
            )}
          </p>
        </div>
        <dl className="grid min-w-0 flex-1 grid-cols-2 gap-y-3 sm:grid-cols-4">
          {metrics.map((metric, index) => (
            <div
              key={metric.key}
              className={
                index === 0 ? "px-5" : "border-l border-bento-border px-5"
              }
            >
              <dd
                className="text-3xl leading-tight font-semibold"
                style={{ color: metric.color }}
              >
                {metric.count.toLocaleString(appLocale)}
              </dd>
              <dt className="text-sm">{label(metric.labelKey)}</dt>
            </div>
          ))}
        </dl>
        {/* Host the run controls beside the shared assessment metrics. */}
        {controls ? <div className="shrink-0">{controls}</div> : null}
      </div>
      <div aria-hidden="true" className="flex h-2.5 w-full gap-0.5">
        {summary.total > 0
          ? metrics.map((metric) =>
              metric.count > 0 ? (
                <span
                  key={metric.key}
                  className="h-full rounded-xs"
                  style={{
                    flexGrow: metric.count,
                    flexBasis: 0,
                    backgroundColor: metric.color,
                  }}
                />
              ) : null,
            )
          : null}
      </div>
    </section>
  );
}
