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
 * 2. Render exact token buckets; actual wallet charges remain in Billing.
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
      <dl className="grid grid-cols-2 gap-5 rounded-xl border bg-muted/30 p-4 sm:grid-cols-3 sm:p-5">
        {CUSTOMER_USAGE_SUMMARY_FIELDS.map((field) => (
          <div key={field} className="min-w-0 space-y-2">
            <dt className="text-sm leading-snug text-muted-foreground">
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
      <div className="grid divide-y rounded-xl border bg-card sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {CUSTOMER_USAGE_VISIBLE_TOKENS.map((field) => {
          const metric = summary.tokens[field];
          return (
            <div key={field} className="min-w-0 p-4 sm:p-5">
              <dl>
                <dt className="text-sm text-muted-foreground">
                  {resolveMessage(locale, CUSTOMER_USAGE_LABELS[field])}
                </dt>
                <dd className="mt-2 wrap-anywhere text-xl font-semibold tracking-tight tabular-nums">
                  {metric.unknownInvocations === summary.calls &&
                  summary.calls > 0
                    ? resolveMessage(
                        locale,
                        "pages.workspace.settingsHub.usage.unknown",
                      )
                    : formatUsageCount(metric.known, locale)}
                </dd>
                {metric.unknownInvocations > 0 ? (
                  <dd className="mt-1 text-xs text-muted-foreground">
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
