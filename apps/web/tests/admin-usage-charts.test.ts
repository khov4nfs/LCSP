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

test("operational timing and error rates distinguish missing evidence from measured zero", async () => {
  const {formatUsageLatency, formatUsageErrorRate} = await import("../src/features/admin/utils/admin-usage-display.ts");
  assert.equal(formatUsageLatency(null,"en"), "—");
  assert.equal(formatUsageLatency(0,"en"), "0 ms");
  assert.equal(formatUsageLatency(1250,"en"), "1.3 sec");
  assert.equal(formatUsageErrorRate(0,0,"en"), "—");
  assert.equal(formatUsageErrorRate(100,5,"en"), "5%");
});

test("agent ranking lists declared roles even when the period has no calls", async () => {
  const React = await import("react");
  const {renderToString} = await import("react-dom/server");
  const {AdminUsageRanking} = await import("../src/features/admin/components/organisms/admin-usage-ranking.tsx");
  setAppLocale("en");
  const html = renderToString(React.createElement(AdminUsageRanking, {rows: [], dimension: USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE, metric: USAGE_CHART_METRICS.credits, title:"Agent consumption", onSelect:()=>{}}));
  assert.match(html, /data-testid="usage-donut-chart"/);
  assert.match(html, /Repository research/);
  assert.match(html, /Assessment claims/);
});

test("declared group completion preserves observed money, unknown settlement and custom identities", async () => {
  const {completeUsageGroups} = await import("../src/features/admin/utils/admin-usage-groups.ts");
  const dimension=USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE;
  const observed={dimension,key:"custom-worker",summary:{...report.summary,debitedMicrocredits:undefined}};
  const all=completeUsageGroups([observed],dimension);
  assert.equal(all.find(row=>row.key==="custom-worker"),observed);
  assert.equal(all.some(row=>row.key==="default"),false);
  assert.equal(all.find(row=>row.key==="assessment-root")?.summary.calls,0);
  assert.equal(all.find(row=>row.key==="assessment-root")?.summary.debitedMicrocredits,"0");
  const features=completeUsageGroups([],USAGE_ANALYTICS_DIMENSIONS.FEATURE);
  assert.ok(features.some(row=>row.key==="SUMMARIZATION"));
  assert.ok(features.some(row=>row.key==="RESPONSE_TRANSFORM"));
});

test("donut comparisons keep unavailable charges distinct from zero-use categories", async () => {
  const React=await import("react");
  const {renderToString}=await import("react-dom/server");
  const {AdminUsageDonutChart}=await import("../src/features/admin/components/molecules/admin-usage-donut-chart.tsx");
  setAppLocale("en");
  const rows=[
    {dimension:USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE,key:"assessment-root",summary:{...report.summary,debitedMicrocredits:undefined}},
    {dimension:USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE,key:"claim-author",summary:{...report.summary,calls:0,debitedMicrocredits:"0"}},
  ];
  const html=renderToString(React.createElement(AdminUsageDonutChart,{rows,metric:USAGE_CHART_METRICS.credits,title:"Agent consumption",onSelect:()=>{}}));
  assert.match(html,/Assessment orchestration: — Credits debited/);
  assert.match(html,/Assessment claims: 0 Credits debited/);
  assert.equal((html.match(/<circle/g)??[]).length,1);
  assert.doesNotMatch(html,/NaN|Infinity/);
});

test("every analysis dimension has an English and Vietnamese label", async () => {
  const {resolveAppMessage}=await import("../src/lib/i18n.ts");
  for(const locale of ["en","vi"] as const) {
    setAppLocale(locale);
    for(const group of USAGE_MODEL_GROUPS) {
      const key=`pages.admin.usage.${group}` as import("@lcsp/i18n").MessageKey;
      assert.notEqual(resolveAppMessage(key),key);
    }
  }
});

test("user analysis keeps vertical columns instead of category donuts", async () => {
  const React=await import("react"); const {renderToString}=await import("react-dom/server");
  const {AdminUsageRanking}=await import("../src/features/admin/components/organisms/admin-usage-ranking.tsx");
  const html=renderToString(React.createElement(AdminUsageRanking,{rows:[],dimension:USAGE_ANALYTICS_DIMENSIONS.USER,metric:USAGE_CHART_METRICS.tokens,title:"Top users",onSelect:()=>{}}));
  assert.match(html,/data-testid="usage-column-chart"/);
  assert.doesNotMatch(html,/data-testid="usage-donut-chart"/);
});
