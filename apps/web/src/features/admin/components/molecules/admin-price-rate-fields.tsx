"use client";

import { useFormContext, useWatch } from "react-hook-form";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import {
  AI_PRICE_FIELDS,
  AI_CACHE_TTL_PRICE_FIELDS,
} from "../../config/admin-ai-configuration.config";
import { AdminPriceRateInput } from "./admin-price-rate-input";
import { TOKEN_BUCKET_POLICY_LABEL_KEYS } from "../../config/admin-pricing.config";
import type { AdminModelPriceFormData } from "../../schemas/admin-model-price-form.schema";
import type { AdminPriceRateFieldsProps } from "../../types/admin-pricing.types";

// RHF context owns field state; the rate section renders exact decimal inputs and never mutates policy metadata.
export function AdminPriceRateFields({
  currentRates,
}: AdminPriceRateFieldsProps) {
  const { register, control } = useFormContext<AdminModelPriceFormData>();
  const ttlOverrides = useWatch({ control, name: "cacheWriteTtlOverrides" });
  const t = (key: string) =>
    resolveAppMessage(`pages.admin.aiConfiguration.${key}` as MessageKey);
  return (
    <fieldset className="min-w-0 space-y-3 border-t border-border pt-4">
      <legend className="px-0 text-base font-semibold">
        {t("tokenPrices")}
      </legend>
      <p className="text-sm text-muted-foreground">
        {resolveAppMessage("pages.admin.pricing.workbench.creditsPerMillion")}
      </p>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        {AI_PRICE_FIELDS.map((field) => (
          <AdminPriceRateInput key={field.name} field={field} />
        ))}
      </div>
      {/* Separate TTL rates are opt-in and visible; disabling them applies the common rate to all write usage. */}
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          {...register("cacheWriteTtlOverrides")}
        />
        {t("cacheWriteTtlOverrides")}
      </label>
      <p className="text-xs text-muted-foreground">{t("cacheWriteTtlHint")}</p>
      {ttlOverrides ? (
        <div className="grid items-start gap-4 sm:grid-cols-2">
          {AI_CACHE_TTL_PRICE_FIELDS.map((field) => (
            <AdminPriceRateInput key={field.name} field={field} />
          ))}
        </div>
      ) : null}
      {currentRates ? (
        <details className="rounded-md border border-border px-3 py-2 text-sm">
          <summary className="cursor-pointer font-medium focus-visible:outline-ring">
            {t("currentPolicies")}
          </summary>
          <p className="my-3 text-muted-foreground">{t("preservedPolicies")}</p>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">{t("cachePrice")}</dt>
              <dd>
                {resolveAppMessage(
                  TOKEN_BUCKET_POLICY_LABEL_KEYS[
                    currentRates.cachedInputPolicy
                  ],
                )}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("cacheWritePrice")}</dt>
              <dd>
                {resolveAppMessage(
                  TOKEN_BUCKET_POLICY_LABEL_KEYS[currentRates.cacheWritePolicy],
                )}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("reasoningPrice")}</dt>
              <dd>
                {resolveAppMessage(
                  TOKEN_BUCKET_POLICY_LABEL_KEYS[currentRates.reasoningPolicy],
                )}
              </dd>
            </div>
          </dl>
        </details>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("optionalRatesHint")}
        </p>
      )}
    </fieldset>
  );
}
