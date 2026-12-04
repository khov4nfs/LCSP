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
