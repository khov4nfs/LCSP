import { resolveMessage } from "@lcsp/i18n";

import {
  CUSTOMER_USAGE_LABELS,
  CUSTOMER_USAGE_SUMMARY_FIELDS,
  CUSTOMER_USAGE_VISIBLE_TOKENS,
} from "../../config/customer-usage.config";
import type { CustomerUsageSummaryProps } from "../../types/customer-usage.types";
import { formatUsageCount } from "../../utils/customer-usage";

/**
 * Business purpose: Summarize customer AI usage calls, outcomes and token totals in the Usage settings view.
 * Business rules:
 * - Call totals lead a compact activity strip; token buckets retain their original meanings; USD estimates are intentionally absent.
 * - Preserves unknown-token invocation counts without fabricating missing provider telemetry.
 * Execution flow:
 * 1. Render call totals and outcome counts together.
 * 2. Render the exact token buckets; each settled charge appears in the corresponding history row.
 * Failure cases:
 * - Unknown token counts fall back to localized unknown labels.
 * Side effects:
 * - Pure presentational component; no mutations or network calls.
 */
export function CustomerUsageSummary({
  summary,
  locale,
}: CustomerUsageSummaryProps) {
  return (
    <div className="space-y-5" data-component="CustomerUsageSummary">
      {/* One activity strip makes call outcomes comparable without repeating four dashboard cards or their context labels. */}
      <dl className="grid grid-cols-3 gap-x-3 gap-y-2 rounded-xl border border-border bg-muted/30 p-3 @md:gap-x-5 @md:p-5">
        {CUSTOMER_USAGE_SUMMARY_FIELDS.map((field) => (
          <div
            key={field}
            className="row-span-2 grid min-w-0 grid-rows-subgrid"
          >
            <dt className="text-xs leading-snug text-muted-foreground @md:text-sm">
              {resolveMessage(locale, CUSTOMER_USAGE_LABELS[field])}
            </dt>
            <dd
              className={`wrap-anywhere text-2xl font-semibold tracking-tight tabular-nums ${field === "calls" ? "text-primary" : "text-foreground"}`}
            >
              {formatUsageCount(summary[field], locale)}
            </dd>
          </div>
        ))}
      </dl>
      {/* A shared, quiet surface makes the three token buckets comparable without giving each one the weight of a primary KPI. */}
      <div className="grid divide-y divide-border rounded-xl border border-border bg-card @xl:grid-cols-3 @xl:divide-x @xl:divide-y-0">
        {CUSTOMER_USAGE_VISIBLE_TOKENS.map((field) => {
          const metric = summary.tokens[field];
          return (
            <div key={field} className="min-w-0 p-3 @md:p-5">
              <dl className="grid grid-cols-2 items-start gap-x-2 @xl:block">
                <dt className="text-sm text-muted-foreground">
                  {resolveMessage(locale, CUSTOMER_USAGE_LABELS[field])}
                </dt>
                <dd className="wrap-anywhere text-right text-base font-semibold tracking-tight tabular-nums @xl:mt-2 @xl:text-left @xl:text-xl">
                  {metric.unknownInvocations === summary.calls &&
                  summary.calls > 0
                    ? resolveMessage(
                        locale,
                        "pages.workspace.settingsHub.usage.unknown",
                      )
                    : formatUsageCount(metric.known, locale)}
                </dd>
                {metric.unknownInvocations > 0 ? (
                  <dd className="col-span-2 mt-1 text-xs text-muted-foreground">
                    {resolveMessage(
                      locale,
                      "pages.workspace.settingsHub.usage.unknownInvocations",
                    )}
                    : {formatUsageCount(metric.unknownInvocations, locale)}
                  </dd>
                ) : null}
              </dl>
            </div>
          );
        })}
      </div>
    </div>
  );
}
