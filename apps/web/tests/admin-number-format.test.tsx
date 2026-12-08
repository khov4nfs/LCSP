import "./support/dom.ts";
import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { USAGE_ANALYTICS_DIMENSIONS } from "@lcsp/contracts/billing";

import { setAppLocale } from "../src/lib/locale.ts";
import { USAGE_CHART_METRICS } from "../src/features/admin/config/admin-usage.config.ts";
import {
  formatUsageErrorRate,
  formatUsageLatency,
  formatUsagePeakCredits,
} from "../src/features/admin/utils/admin-usage-display.ts";
import { billingPaymentSuccessRate } from "../src/features/admin/utils/admin-billing-presentation.ts";
import { AdminUsageMetrics } from "../src/features/admin/components/molecules/admin-usage-metrics.tsx";
import {
  AdminUsageBarChart,
  AdminUsageTrend,
} from "../src/features/admin/components/molecules/admin-usage-chart.tsx";
import { AdminUsageDonutChart } from "../src/features/admin/components/molecules/admin-usage-donut-chart.tsx";
import { AdminBillingTrendCard } from "../src/features/admin/components/molecules/admin-billing-trend-card.tsx";
import { AdminUsageSummary } from "../src/features/admin/components/organisms/admin-usage-summary.tsx";
import type { UsageMetricsProps } from "../src/features/admin/types/admin-usage.types.ts";

function makeSummary(
  overrides: Partial<UsageMetricsProps["summary"]> = {},
): UsageMetricsProps["summary"] {
  return {
    calls: 3,
    successfulResponses: 2,
    failedAttempts: 1,
    unresolvedAttempts: 0,
    usageUnknownInvocations: 0,
    unpricedInvocations: 0,
    incompleteCostInvocations: 0,
    estimatedCostUsd: "1.234",
    knownEstimatedCostUsd: "1.234",
    averageDurationMs: 1250,
    p95DurationMs: 1800,
    debitedMicrocredits: "123456789",
    tokens: {
      inputTokens: { known: "1000", unknownInvocations: 0 },
      outputTokens: { known: "540", unknownInvocations: 0 },
      totalTokens: { known: "1540", unknownInvocations: 0 },
      inputTokensIncludingCache: { known: "1000", unknownInvocations: 0 },
      cachedInputTokens: { known: "0", unknownInvocations: 0 },
      cacheWriteTokens: { known: "0", unknownInvocations: 0 },
      cacheWrite5mTokens: { known: "0", unknownInvocations: 0 },
      cacheWrite1hTokens: { known: "0", unknownInvocations: 0 },
      visibleOutputTokens: { known: "540", unknownInvocations: 0 },
      reasoningTokens: { known: "0", unknownInvocations: 0 },
    },
    ...overrides,
  };
}

test("LCSP-440 Admin statistical metrics (tokens, error rate, shares, latency) round to whole numbers with zero decimals", () => {
  setAppLocale("en");
  // Latency and percentages must render zero fractional digits.
  assert.equal(formatUsageLatency(1250, "en"), "1 sec");
  assert.equal(formatUsageErrorRate(3, 1, "en"), "33%");
  assert.equal(billingPaymentSuccessRate(1, 3), "33%");

  // Token BarChart compact bar labels must omit fractional digits (e.g. 1540 -> 2K, not 1.5K).
  const barHtml = renderToStaticMarkup(
    React.createElement(AdminUsageBarChart, {
      rows: [
        {
          dimension: USAGE_ANALYTICS_DIMENSIONS.USER,
          key: "u-1",
          displayName: "Alice",
          summary: makeSummary(),
        },
      ],
      metric: USAGE_CHART_METRICS.tokens,
      title: "Users",
      onSelect: () => {},
    }),
  );
  const barDoc = new JSDOM(barHtml).window.document;
  assert.doesNotMatch(barDoc.body.textContent ?? "", /1[.,]5/);
  assert.match(barDoc.body.textContent ?? "", /2K/);

  // Donut share percentages must show 33%, 67% with zero fractional digits.
  const donutHtml = renderToStaticMarkup(
    React.createElement(AdminUsageDonutChart, {
      rows: [
        {
          dimension: USAGE_ANALYTICS_DIMENSIONS.MODEL,
          key: "model-a",
          summary: makeSummary(),
        },
        {
          dimension: USAGE_ANALYTICS_DIMENSIONS.MODEL,
          key: "model-b",
          summary: makeSummary({
            tokens: {
              ...makeSummary().tokens,
              totalTokens: { known: "3080", unknownInvocations: 0 },
            },
          }),
        },
      ],
      metric: USAGE_CHART_METRICS.tokens,
      title: "Models",
      onSelect: () => {},
    }),
  );
  const donutDoc = new JSDOM(donutHtml).window.document;
  const shareButtons = [...donutDoc.querySelectorAll('button[aria-label]')];
  assert.equal(shareButtons.length, 2);
  for (const button of shareButtons) {
    assert.doesNotMatch(
      button.getAttribute("aria-label") ?? "",
      /\d[.,]\d+\s*%/,
    );
  }
  assert.match(donutDoc.body.textContent ?? "", /33%/);
  assert.match(donutDoc.body.textContent ?? "", /67%/);
});

test("LCSP-440 Admin money displays (credits and VND) render exactly 2 decimal digits", () => {
  setAppLocale("en");
  // Credits always round half-up to 2 decimal places (even exact integers like 1.00 or 0.00).
  assert.equal(formatUsagePeakCredits(BigInt("123456789"), "en"), "123.46");
  assert.equal(formatUsagePeakCredits(BigInt("1000000"), "en"), "1.00");
  assert.equal(formatUsagePeakCredits(BigInt(0), "en"), "0.00");

  // AdminUsageMetrics credits card formats debitedMicrocredits with 2 decimals, calls/error/latency with 0 decimals.
  const metricsHtml = renderToStaticMarkup(
    React.createElement(AdminUsageMetrics, {
      summary: makeSummary({ debitedMicrocredits: "123456789" }),
    }),
  );
  const metricsDoc = new JSDOM(metricsHtml).window.document;
  const text = metricsDoc.body.textContent ?? "";
  assert.match(text, /123\.46/);
  assert.doesNotMatch(text, /123\.456789/);
  assert.match(text, /33%/);
  assert.match(text, /1 sec/);

  // AdminBillingTrendCard formats VND money with 2 decimals.
  const billingTrendHtml = renderToStaticMarkup(
    React.createElement(AdminBillingTrendCard, {
      trend: [
        { day: "2026-11-23", amountVnd: "0" },
        { day: "2026-11-24", amountVnd: "2200000" },
      ],
    }),
  );
  const billingDoc = new JSDOM(billingTrendHtml).window.document;
  assert.match(billingDoc.body.textContent ?? "", /2,200,000\.00/);

  // AdminUsageSummary formats creditSpend30d with 2 decimals.
  const userUsageHtml = renderToStaticMarkup(
    React.createElement(AdminUsageSummary, {
      usageSummary: {
        assessments30d: 5,
        lastAssessmentAt: "2026-03-15T14:30:00.000Z",
        creditSpend30d: 120.5,
        openFindingsCount: 2,
      },
    }),
  );
  const userDoc = new JSDOM(userUsageHtml).window.document;
  assert.match(userDoc.body.textContent ?? "", /120\.50/);

  // AdminUsageTrend (tokens axis integer, credits total 2 decimals).
  const trendHtml = renderToStaticMarkup(
    React.createElement(AdminUsageTrend, {
      report: {
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-02T23:59:59.999Z",
        totalCount: 0,
        page: 1,
        pageSize: 20,
        items: [],
        breakdowns: [
          {
            dimension: USAGE_ANALYTICS_DIMENSIONS.DAY,
            key: "2026-12-01",
            summary: makeSummary(),
          },
          {
            dimension: USAGE_ANALYTICS_DIMENSIONS.DAY,
            key: "2026-12-02",
            summary: makeSummary(),
          },
        ],
        summary: makeSummary({
          debitedMicrocredits: "1000000",
          tokens: {
            ...makeSummary().tokens,
            totalTokens: { known: "1540", unknownInvocations: 0 },
          },
        }),
      },
      metric: USAGE_CHART_METRICS.credits,
    }),
  );
  const trendDoc = new JSDOM(trendHtml).window.document;
  assert.match(trendDoc.body.textContent ?? "", /1\.00/);
});
