import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DEFAULT_USAGE_ALERT_SETTINGS, usageAlertSettingsSchema, USAGE_ALERT_KINDS, adminUsageAnalyticsSchema, adminUsageQuerySchema } from "@lcsp/contracts/billing";
import { usageWarnings } from "../src/features/admin/utils/admin-usage-alerts.ts";
import { usageTimeline } from "../src/features/admin/utils/admin-usage-charts.ts";
import { USAGE_CHART_METRICS, USAGE_TIME_GRAINS } from "../src/features/admin/config/admin-usage.config.ts";
const report = adminUsageAnalyticsSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage.json", import.meta.url), "utf8")));
test("warning policy is disabled by default and zero budgets never block or warn", () => {
  assert.deepEqual(usageWarnings(DEFAULT_USAGE_ALERT_SETTINGS, report.summary), []);
  assert.deepEqual(usageWarnings({ ...DEFAULT_USAGE_ALERT_SETTINGS, enabled: true, errorRateLimit: 0 }, report.summary), []);
});
test("credit warnings compare exact microcredits at threshold and ignore reference estimates", () => {
  const policy = { ...DEFAULT_USAGE_ALERT_SETTINGS, enabled: true, dailyCreditLimit: "1.25", errorRateLimit: 0 };
  assert.deepEqual(usageWarnings(policy, { ...report.summary, debitedMicrocredits: "999999" }), []);
  assert.deepEqual(usageWarnings(policy, { ...report.summary, debitedMicrocredits: "1000000" }), [USAGE_ALERT_KINDS.credits]);
  assert.deepEqual(usageWarnings(policy, { ...report.summary, debitedMicrocredits: undefined }), []);
});
test("error warnings require minimum traffic and token warnings respect exact budget threshold", () => {
  const policy = { ...DEFAULT_USAGE_ALERT_SETTINGS, enabled: true, dailyTokenLimit: "1000", minimumRequests: 20, errorRateLimit: 10 };
  const summary = { ...report.summary, calls: 19, failedAttempts: 19, tokens: { ...report.summary.tokens, totalTokens: { known: "800", unknownInvocations: 0 } } };
  assert.deepEqual(usageWarnings(policy, summary), [USAGE_ALERT_KINDS.tokens]);
  assert.deepEqual(usageWarnings(policy, { ...summary, calls: 20, failedAttempts: 2 }), [USAGE_ALERT_KINDS.tokens, USAGE_ALERT_KINDS.errors]);
});
test("invalid policies and inverted latency filters are rejected", () => {
  assert.equal(usageAlertSettingsSchema.safeParse({ ...DEFAULT_USAGE_ALERT_SETTINGS, warningPercent: 101 }).success, false);
  assert.equal(adminUsageQuerySchema.safeParse({ minDurationMs: 200, maxDurationMs: 100 }).success, false);
});
test("monthly credit trends preserve missing-settlement gaps", () => {
  const data = { ...report, from: "2026-11-01T00:00:00Z", to: "2026-12-04T00:00:00Z", breakdowns: [{ dimension: "MONTH" as const, key: "2026-11", summary: { ...report.summary, debitedMicrocredits: "0", missingSettlementInvocations: report.summary.calls } }] };
  assert.deepEqual(usageTimeline(data, USAGE_CHART_METRICS.credits, USAGE_TIME_GRAINS.month).map((row) => row.value), [null, BigInt(0)]);
});

test("seeded daily scenario renders a 12% warning with the production component", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { usageAlertOverviewSchema } = await import("@lcsp/contracts/billing");
  const { setAppLocale } = await import("../src/lib/locale.ts");
  const { AdminUsageWarnings } = await import("../src/features/admin/components/molecules/admin-usage-warnings.tsx");
  const sample = usageAlertOverviewSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-alert-preview.json", import.meta.url), "utf8")));
  assert.equal(sample.today.calls,100);
  assert.equal(sample.today.failedAttempts,12);
  assert.deepEqual(usageWarnings(sample.settings,sample.today),[USAGE_ALERT_KINDS.errors]);
  for (const locale of ["en", "vi"] as const) {
    setAppLocale(locale);
    const html = renderToString(React.createElement(AdminUsageWarnings,sample));
    assert.match(html,/12%/);
    assert.match(html,/role="status"/);
    assert.doesNotMatch(html,/pages\.admin\.usage/);
  }
  const healthy = renderToString(React.createElement(AdminUsageWarnings,{...sample,today:{...sample.today,failedAttempts:9}}));
  assert.equal(healthy,"");
  setAppLocale("en");
});

test("error-rate KPI highlights daily threshold breaches without replacing filtered-period totals", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { usageAlertOverviewSchema } = await import("@lcsp/contracts/billing");
  const { AdminUsageMetrics } = await import("../src/features/admin/components/molecules/admin-usage-metrics.tsx");
  const sample = usageAlertOverviewSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-alert-preview.json", import.meta.url),"utf8")));
  const html = renderToString(React.createElement(AdminUsageMetrics,{summary:{...sample.today,calls:100,failedAttempts:5},alerts:sample}));
  assert.match(html,/data-error-warning="true"/);
  assert.match(html,/5%/);
  assert.match(html,/12%/);
  assert.match(html,/10%/);
});

test("daily error drilldown clears unrelated scopes and retains the server-owned UTC interval", async () => {
  const { failedUsageQuery } = await import("../src/features/admin/utils/admin-usage-alerts.ts");
  const { MODEL_ATTEMPT_STATUSES } = await import("@lcsp/contracts/billing");
  const query = adminUsageQuerySchema.parse({userEmail:"test@example.com",model:"old-model",minDurationMs:500,from:"2026-01-01T00:00:00Z",to:"2026-01-08T00:00:00Z",page:4,pageSize:20});
  const period = {from:"2026-01-09T00:00:00Z",to:"2026-01-09T12:00:00Z"};
  const result = failedUsageQuery(query,period);
  assert.equal(result.attemptStatus,MODEL_ATTEMPT_STATUSES.FAILED);
  assert.equal(result.from,period.from);
  assert.equal(result.to,period.to);
  assert.equal(result.page,1);
  assert.equal(result.userEmail,undefined);
  assert.equal(result.model,undefined);
  assert.equal(result.minDurationMs,undefined);
  const filtered = failedUsageQuery(query);
  assert.equal(filtered.userEmail,query.userEmail);
  assert.equal(filtered.model,query.model);
});
