import type { MessageKey } from "@lcsp/i18n";
import { formatUsageCredits } from "@/features/billing/utils/customer-usage";
import { resolveAppMessage } from "@/lib/i18n";
import {
  PRICING_DETAIL_RATE_FIELDS,
  TOKEN_BUCKET_POLICY_LABEL_KEYS,
} from "../../config/admin-pricing.config";
import type { PricingRateScheduleProps } from "../../types/admin-pricing.types";

// Both views use the same immutable bucket values; only the presentation unit changes, with no floating-point conversion.
export function PricingRateSchedule({
  rates,
  locale,
  technical = false,
}: PricingRateScheduleProps) {
  return (
    <section
      data-testid={
        technical ? "pricing-detail-raw-rates" : "pricing-detail-rates"
      }
      className="space-y-2"
    >
      <h3 className="text-sm font-semibold">
        {resolveAppMessage(
          technical
            ? "pages.admin.pricing.dialog.rateScheduleHeading"
            : "pages.admin.pricing.dialog.priceDetails",
        )}
      </h3>
      {!technical ? (
        <p className="text-xs text-muted-foreground">
          {resolveAppMessage("pages.admin.pricing.workbench.creditsPerMillion")}
        </p>
      ) : null}
      <dl className="divide-y divide-border rounded-md border border-border px-3">
        {PRICING_DETAIL_RATE_FIELDS.map((field) => {
          const amount = rates[field.rate];
          return (
            <div
              key={field.rate}
              className="flex items-start justify-between gap-4 py-2.5"
            >
              <dt className="min-w-0 text-sm">
                {resolveAppMessage(
                  `pages.admin.pricing.dialog.fields.${field.label}` as MessageKey,
                )}
                {!technical && "policy" in field ? (
                  <span className="block text-xs text-muted-foreground">
                    {resolveAppMessage(
                      TOKEN_BUCKET_POLICY_LABEL_KEYS[rates[field.policy]],
                    )}
                  </span>
                ) : null}
              </dt>
              <dd className="min-w-0 break-words text-right text-sm font-semibold tabular-nums">
                {amount === null
                  ? resolveAppMessage("pages.admin.pricing.labels.none")
                  : technical
                    ? BigInt(amount).toLocaleString(locale)
                    : formatUsageCredits(amount, locale)}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
