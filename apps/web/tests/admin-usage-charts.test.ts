import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  adminUsageAnalyticsSchema,
  USAGE_ANALYTICS_DIMENSIONS,
} from "@lcsp/contracts/billing";
import {
  rankUsage,
  usageTimeline,
} from "../src/features/admin/utils/admin-usage-charts.ts";
import { USAGE_MODEL_GROUPS, USAGE_CHART_METRICS } from "../src/features/admin/config/admin-usage.config.ts";
import { usageAgentLabel, usageGroupLabel } from "../src/features/admin/utils/admin-usage-labels.ts";
import { setAppLocale } from "../src/lib/locale.ts";
const report = adminUsageAnalyticsSchema.parse(
  JSON.parse(
    readFileSync(
      new URL("../src/public/assets/mocks/admin-usage.json", import.meta.url),
      "utf8",
    ),
  ),
);
test("ranking uses full aggregates rather than visible invocation rows and preserves exact ordering", () => {
  const rows = ["9007199254740993", "9007199254740992"].map((value, index) => ({
    dimension: USAGE_ANALYTICS_DIMENSIONS.USER,
    key: String(index),
    summary: {
      ...report.summary,
      tokens: {
        ...report.summary.tokens,
        totalTokens: { known: value, unknownInvocations: 0 },
      },
    },
  }));
  assert.equal(
    rankUsage(
      rows,
      USAGE_ANALYTICS_DIMENSIONS.USER,
      USAGE_CHART_METRICS.tokens,
    )[0]?.key,
    "0",
  );
});
test("time series fills quiet hours as zero and leaves missing evidence as a gap", () => {
  const data = {
    ...report,
    from: "2026-12-04T00:00:00Z",
    to: "2026-12-04T02:00:00Z",
    breakdowns: [
      {
        dimension: USAGE_ANALYTICS_DIMENSIONS.HOUR,
        key: "2026-12-04T01:00:00Z",
        summary: {
          ...report.summary,
          calls: 1,
          tokens: {
            ...report.summary.tokens,
            totalTokens: { known: "0", unknownInvocations: 1 },
          },
        },
      },
    ],
  };
  assert.deepEqual(
    usageTimeline(data).map((p) => p.value),
    [BigInt(0), null, BigInt(0)],
  );
});

test("usage analysis exposes agent roles independently from features", () => {
  assert.ok(USAGE_MODEL_GROUPS.some((group) => String(group) === USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE));
});

test("agent display labels match configuration while features remain a different axis", () => {
  setAppLocale("en");
  assert.equal(usageAgentLabel("assessment-root"), "Assessment orchestration");
  assert.equal(usageGroupLabel({dimension: USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE, key: "repository-researcher"}), "Repository research");
  assert.equal(usageGroupLabel({dimension: USAGE_ANALYTICS_DIMENSIONS.FEATURE, key: "ASSESSMENT"}), "Compliance assessment");
  assert.equal(usageAgentLabel("UNKNOWN"), "Unknown");
  assert.equal(usageAgentLabel("custom-worker"), "custom-worker");
  assert.equal(usageAgentLabel("__proto__"), "__proto__");
});
