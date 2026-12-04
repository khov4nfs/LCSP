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
import { USAGE_CHART_METRICS } from "../src/features/admin/config/admin-usage.config.ts";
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
