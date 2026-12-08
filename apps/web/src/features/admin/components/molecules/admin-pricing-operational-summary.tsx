import { resolveAppMessage } from "@/lib/i18n";
import { PRICING_SUMMARY_FIELDS } from "../../config/admin-pricing.config";
import type { AdminPricingSummaryProps } from "../../types/admin-pricing.types";

/**
 * Business purpose: Show the loaded pricing inventory compactly while emphasizing missing prices.
 * Business rules:
 * - Counts come directly from the overview; only a nonzero coverage gap uses warning emphasis.
 * Execution flow: 1. Read each configured metric. 2. Render its localized label and count. 3. Emphasize missing coverage.
 * Failure cases:
 * - Zero gaps remain a neutral recorded zero and never imply that model connectivity was tested.
 * Side effects:
 * - Read-only presentation; no network request, price change or wallet mutation.
 */
export function AdminPricingOperationalSummary(
  props: AdminPricingSummaryProps,
) {
  // A neutral inline inventory leaves alert color for the actionable missing-price count.
  return (
    <dl
      data-testid="pricing-operational-summary"
      className="flex flex-wrap items-center gap-x-6 gap-y-3 border-y border-border py-4 text-sm"
    >
      {PRICING_SUMMARY_FIELDS.map((field) => (
        <div key={field.key} className="flex items-baseline gap-2">
          <dt className="text-muted-foreground">
            {resolveAppMessage(field.label)}
          </dt>
          <dd
            className={
              field.key === "gaps" && props.gaps > 0
                ? "text-lg font-semibold tabular-nums text-amber-800 dark:text-amber-300"
                : "text-lg font-semibold tabular-nums"
            }
          >
            {props[field.key].toLocaleString()}
          </dd>
        </div>
      ))}
    </dl>
  );
}
