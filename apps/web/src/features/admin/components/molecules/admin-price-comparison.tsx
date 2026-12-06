"use client";
import {
  formatMicrocreditsToDecimal,
  TOKEN_BUCKET_POLICIES,
} from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { formatLocaleDateTimeWithYear } from "@/lib/date-format";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { TOKEN_BUCKET_POLICY_LABEL_KEYS } from "../../config/admin-pricing.config";
import { AI_PRICE_COMPARISON_FIELDS } from "../../config/admin-ai-configuration.config";
import type { AdminPriceComparisonProps } from "../../types/admin-pricing.types";

/**
 * Business purpose: Review a captured price draft before publishing, distinguishing free buckets from absent historical coverage.
 * Business rules:
 * - New blank TTL rates are intentionally not charged; historical absence of a price remains unknown.
 * - Review uses the captured validated draft rather than later edits or live configuration.
 * Execution flow:
 * 1. Show existing and proposed per-bucket prices and policy labels side by side.
 * Failure cases:
 * - Missing previous coverage retains an unknown label and never implies an old free tariff.
 * Side effects:
 * - Read-only rendering; no publication or wallet mutation.
 */
export function AdminPriceComparison({
  currentRates,
  draft,
  newRates,
}: AdminPriceComparisonProps) {
  const t = (key: string) =>
    resolveAppMessage(`pages.admin.aiConfiguration.${key}` as MessageKey);
  const scheduledTime = draft.effectiveFrom
    ? new Date(draft.effectiveFrom)
    : null;
  return (
    <section
      data-testid="pricing-price-comparison"
      className="space-y-3 rounded-md border border-border bg-muted/20 p-3"
    >
      <p className="text-xs text-muted-foreground">
        {resolveAppMessage("pages.admin.pricing.workbench.creditsPerMillion")}
      </p>
      {!currentRates ? (
        <p className="text-sm text-muted-foreground">{t("firstPrice")}</p>
      ) : null}
      <table className="w-full table-fixed text-sm">
        <caption className="sr-only">
          {resolveAppMessage("pages.admin.pricing.workbench.creditsPerMillion")}
        </caption>
        <thead>
          <tr>
            <th scope="col" className="w-2/5 py-1 text-left">
              {t("tokenPrices")}
            </th>
            <th scope="col" className="py-1 text-right">
              {t("currentPrice")}
            </th>
            <th scope="col" className="py-1 text-right">
              {t("newPrice")}
            </th>
          </tr>
        </thead>
        <tbody>
          {AI_PRICE_COMPARISON_FIELDS.map((field) => (
            <tr key={field.name} className="border-t border-border/60">
              <th scope="row" className="py-2 pr-2 text-left font-normal">
                {t(field.label)}
              </th>
              <td className="break-words px-2 py-2 text-right text-xs tabular-nums text-muted-foreground">
                {currentRates?.[field.rate] != null
                  ? formatMicrocreditsToDecimal(
                      BigInt(currentRates[field.rate]!),
                    )
                  : currentRates &&
                      "policy" in field &&
                      (currentRates[field.policy] ===
                        TOKEN_BUCKET_POLICIES.useOutputRate ||
                        currentRates[field.policy] ===
                          TOKEN_BUCKET_POLICIES.includedInOutput)
                    ? resolveAppMessage(
                        TOKEN_BUCKET_POLICY_LABEL_KEYS[
                          currentRates[field.policy]
                        ],
                      )
                    : currentRates
                      ? resolveAppMessage(
                          "pages.admin.pricing.bucketPolicies.UNSUPPORTED",
                        )
                      : t("notSet")}
              </td>
              <td className="break-words py-2 text-right font-medium tabular-nums">
                {newRates[field.rate] != null
                  ? formatMicrocreditsToDecimal(BigInt(newRates[field.rate]!))
                  : "policy" in field &&
                      (newRates[field.policy] ===
                        TOKEN_BUCKET_POLICIES.useOutputRate ||
                        newRates[field.policy] ===
                          TOKEN_BUCKET_POLICIES.includedInOutput)
                    ? resolveAppMessage(
                        TOKEN_BUCKET_POLICY_LABEL_KEYS[
                          newRates[field.policy] ??
                            TOKEN_BUCKET_POLICIES.unsupported
                        ],
                      )
                    : resolveAppMessage(
                        "pages.admin.pricing.bucketPolicies.UNSUPPORTED",
                      )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-sm text-muted-foreground">
        {draft.applyImmediately
          ? t("immediateTime")
          : scheduledTime && Number.isFinite(scheduledTime.getTime())
            ? formatLocaleDateTimeWithYear(
                scheduledTime.toISOString(),
                getAppLocaleSnapshot(),
              )
            : t("timeError")}
      </p>
    </section>
  );
}
