import test from "node:test";
import assert from "node:assert/strict";
import { AI_PROVIDER_QUOTA_UNITS } from "@lcsp/contracts/shared";
import { formatAdminProviderQuotaRemaining } from "./admin-number-format";

test("formatAdminProviderQuotaRemaining formats USD and CNY balances without BigInt errors", () => {
  const usd = formatAdminProviderQuotaRemaining(
    {
      unit: AI_PROVIDER_QUOTA_UNITS.currencyUsd,
      total: null,
      used: null,
      remaining: "14.52",
      usedPercent: null,
    },
    "en",
  );
  assert.equal(usd, "$14.52");

  const cny = formatAdminProviderQuotaRemaining(
    {
      unit: AI_PROVIDER_QUOTA_UNITS.currencyCny,
      total: null,
      used: null,
      remaining: "0.00",
      usedPercent: null,
    },
    "en",
  );
  assert.equal(cny, "CN¥0.00");
});

test("formatAdminProviderQuotaRemaining keeps BigInt integer formatting for token credits and returns null when missing", () => {
  const credits = formatAdminProviderQuotaRemaining(
    {
      unit: AI_PROVIDER_QUOTA_UNITS.providerTokenCredits,
      total: "1000000",
      used: "250000",
      remaining: "750000",
      usedPercent: 25,
    },
    "en",
  );
  assert.equal(credits, "750,000");

  assert.equal(formatAdminProviderQuotaRemaining(null, "en"), null);
  assert.equal(
    formatAdminProviderQuotaRemaining(
      {
        unit: AI_PROVIDER_QUOTA_UNITS.currencyUsd,
        total: null,
        used: null,
        remaining: null,
        usedPercent: null,
      },
      "en",
    ),
    null,
  );
});
