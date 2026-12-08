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
  assert.equal(formatUsageLatency(1250,"en"), "1 sec");
  assert.equal(formatUsageErrorRate(0,0,"en"), "—");
  assert.equal(formatUsageErrorRate(100,5,"en"), "5%");
});

test("agent ranking keeps every supported role visible with zero calls in an empty interval", async () => {
  const React = await import("react");
  const {renderToString} = await import("react-dom/server");
  const {AdminUsageRanking} = await import("../src/features/admin/components/organisms/admin-usage-ranking.tsx");
  setAppLocale("en");
  const html = renderToString(React.createElement(AdminUsageRanking, {rows: [], dimension: USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE, metric: USAGE_CHART_METRICS.credits, title:"Agent consumption", onSelect:()=>{}}));
  assert.match(html, /data-testid="usage-donut-chart"/);
  assert.match(html, /Repository research/);
  assert.match(html, /Legal claim extraction/);
  assert.match(html, /0\.00 Credits debited/);
});

test("declared group completion preserves observed money, unknown settlement and custom identities", async () => {
  const {usageGroupsWithInventory} = await import("../src/features/admin/utils/admin-usage-groups.ts");
  const dimension=USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE;
  const observed={dimension,key:"custom-worker",summary:{...report.summary,debitedMicrocredits:undefined}};
  const all=usageGroupsWithInventory([observed],dimension);
  assert.equal(all.find(row=>row.key==="custom-worker"),observed);
  assert.equal(all.some(row=>row.key==="default"),false);
  assert.equal(all.find(row=>row.key==="assessment-root")?.summary.calls,0);
  const features=usageGroupsWithInventory([],USAGE_ANALYTICS_DIMENSIONS.FEATURE);
  assert.ok(features.some(row=>row.key==="SUMMARIZATION"));
  assert.ok(features.some(row=>row.key==="SOURCE_READER"));
  assert.ok(features.every(row=>row.summary.calls===0));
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
  assert.match(html,/Legal claim extraction: 0\.00 Credits debited/);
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

test("model analysis keeps operational detail beside the donut without a redundant lower breakdown", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { AdminUsageRanking } = await import("../src/features/admin/components/organisms/admin-usage-ranking.tsx");
  setAppLocale("en");
  const html = renderToString(React.createElement(AdminUsageRanking, {
    rows: [{ dimension: USAGE_ANALYTICS_DIMENSIONS.MODEL, key: "sample-model", summary: report.summary }],
    dimension: USAGE_ANALYTICS_DIMENSIONS.MODEL,
    metric: USAGE_CHART_METRICS.tokens,
    title: "Models",
    onSelect: () => {},
  }));
  assert.doesNotMatch(html, /usage-token-composition|Cache read/);
  assert.match(html, /Error rate/);
  assert.doesNotMatch(html, /<table/);
  assert.doesNotMatch(html, /NaN|Infinity/);
});

test("overview top users is a five-account list with exact totals and no invented rank changes", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { AdminUsageTopUsers } =
    await import("../src/features/admin/components/molecules/admin-usage-top-users.tsx");
  setAppLocale("en");
  const rows = Array.from({ length: 6 }, (_, index) => ({
    dimension: USAGE_ANALYTICS_DIMENSIONS.USER,
    key: String(index),
    label: "recorded@example.com",
    displayName: "Recorded Name",
    summary: report.summary,
  }));
  const html = renderToString(
    React.createElement(AdminUsageTopUsers, {
      rows,
      metric: USAGE_CHART_METRICS.tokens,
      title: "Top users",
      onSelect: () => {},
    }),
  );
  assert.equal((html.match(/<li>/g) ?? []).length, 5);
  assert.match(html, /Recorded Name/);
  assert.doesNotMatch(html, /recorded@example.com/);
  assert.match(html, /Total tokens/);
  assert.doesNotMatch(html, /usage-column-chart|NaN|Infinity/);
});

test("top user credits keep absent settlement unavailable and empty periods localized", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { AdminUsageTopUsers } =
    await import("../src/features/admin/components/molecules/admin-usage-top-users.tsx");
  setAppLocale("en");
  const row = {
    dimension: USAGE_ANALYTICS_DIMENSIONS.USER,
    key: "test",
    summary: { ...report.summary, debitedMicrocredits: undefined },
  };
  const html = renderToString(
    React.createElement(AdminUsageTopUsers, {
      rows: [row],
      metric: USAGE_CHART_METRICS.credits,
      title: "Top users",
      onSelect: () => {},
    }),
  );
  assert.match(html, /— Credits debited/);
  const empty = renderToString(
    React.createElement(AdminUsageTopUsers, {
      rows: [],
      metric: USAGE_CHART_METRICS.tokens,
      title: "Top users",
      onSelect: () => {},
    }),
  );
  assert.doesNotMatch(empty, /<ol/);
});

test("sample trend preserves all seven daily points, groups a month into weeks and a year into months", () => {
  const samples = JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-preview.json", import.meta.url), "utf8")).map((row: unknown) => adminUsageAnalyticsSchema.parse(row));
  const daily = usageTimeline(samples[0]);
  assert.equal(daily.length, 7);
  assert.ok(daily.some((point, index) => index > 0 && point.value! < daily[index - 1].value!));
  const weekly = usageTimeline(samples[1]);
  assert.equal(weekly.length, 5);
  const dailyTotal = samples[1].breakdowns.filter((row: { dimension: string }) => row.dimension === USAGE_ANALYTICS_DIMENSIONS.DAY).reduce((sum: bigint, row: {summary: {tokens: {totalTokens: {known: string}}}}) => sum + BigInt(row.summary.tokens.totalTokens.known), BigInt(0));
  assert.equal(weekly.reduce((sum, point) => sum + (point.value ?? BigInt(0)), BigInt(0)), dailyTotal);
  assert.equal(usageTimeline(samples[2]).length, 12);
});

test("weekly buckets retain unknown evidence as a gap", () => {
  const sample = adminUsageAnalyticsSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-preview.json", import.meta.url), "utf8"))[1]);
  const row = sample.breakdowns.find((row) => row.dimension === USAGE_ANALYTICS_DIMENSIONS.DAY)!;
  row.summary.tokens.totalTokens.unknownInvocations = row.summary.calls;
  assert.equal(usageTimeline(sample)[0].value, null);
});

test("trend line has seven full-height inspection areas and persistent point markers", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { AdminUsageTrend } = await import("../src/features/admin/components/molecules/admin-usage-chart.tsx");
  const sample = adminUsageAnalyticsSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-preview.json", import.meta.url), "utf8"))[0]);
  const html = renderToString(React.createElement(AdminUsageTrend, { report: sample }));
  assert.equal((html.match(/cursor-crosshair/g) ?? []).length, 7);
  assert.match(html, /group-hover:opacity-100/);
  assert.equal((html.match(/data-testid="usage-trend-point"/g) ?? []).length, 7);
  assert.doesNotMatch(html, /data-testid="usage-trend-point"[^>]*opacity-0/);
  assert.match(html, /Thu/);
  assert.match(html, /Wed/);
  assert.doesNotMatch(html, /<select|strokeDasharray|NaN|Infinity/);
});

test("trend labels use weekdays, bounded week ranges and localized calendar month names", async () => {
  const { usageTimeLabel } = await import("../src/features/admin/utils/admin-usage-charts.ts");
  const samples = JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-preview.json", import.meta.url), "utf8")).map((row: unknown) => adminUsageAnalyticsSchema.parse(row));
  assert.equal(usageTimeLabel(samples[0], "2026-01-01", "en"), "Thu");
  assert.equal(usageTimeLabel(samples[1], "2026-01-01", "en"), "01–07");
  assert.equal(usageTimeLabel(samples[1], "2026-01-29", "en"), "29–30");
  assert.equal(usageTimeLabel(samples[2], "2026-02", "en"), "Feb");
  assert.notEqual(usageTimeLabel(samples[2], "2026-02", "vi"), "Feb");
  assert.match(usageTimeLabel(samples[0], "2026-01-01", "en", true), /2026/);
});


test("line reveal is a single short pass and disables itself for reduced motion", () => {
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  assert.match(css, /usage-line-reveal 350ms/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /animation: none/);
  assert.doesNotMatch(css.slice(css.indexOf("/* Reveal only the measured line")), /infinite/);
});

test("sample preview exposes an intraday option with twenty-four measured hourly buckets", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { AdminUsagePreview } = await import("../src/features/admin/components/organisms/admin-usage-preview.tsx");
  setAppLocale("en");
  const samples = JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-preview.json", import.meta.url), "utf8")).map((row: unknown) => adminUsageAnalyticsSchema.parse(row));
  const html = renderToString(React.createElement(AdminUsagePreview, {reports: samples}));
  assert.match(html, /24 hours/);
  const hourly = samples.find((sample: typeof report) => Date.parse(sample.to) - Date.parse(sample.from) <= 86400000);
  assert.ok(hourly);
  const points = usageTimeline(hourly);
  assert.equal(points.length, 24);
  assert.ok(points.some((point) => (point.value ?? BigInt(0)) > BigInt(0)));
});

test("the subtle trend fill preserves missing-evidence gaps", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { AdminUsageTrend } = await import("../src/features/admin/components/molecules/admin-usage-chart.tsx");
  const sample = adminUsageAnalyticsSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-preview.json", import.meta.url), "utf8"))[0]);
  const middle = sample.breakdowns.filter((row) => row.dimension === USAGE_ANALYTICS_DIMENSIONS.DAY)[3];
  middle.summary.tokens.totalTokens.unknownInvocations = middle.summary.calls;
  const html = renderToString(React.createElement(AdminUsageTrend, { report: sample }));
  assert.equal((html.match(/data-testid="usage-trend-area"/g) ?? []).length, 2);
  assert.match(html, /linearGradient/);
  assert.match(html, /stop-opacity="0.14"/);
  assert.match(html, /stop-opacity="0.01"/);
});

test("peak label identifies the selected metric and bucket interval with readable credit precision", async () => {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { AdminUsageTrend } = await import("../src/features/admin/components/molecules/admin-usage-chart.tsx");
  setAppLocale("en");
  const sample = adminUsageAnalyticsSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-preview.json", import.meta.url), "utf8"))[0]);
  sample.breakdowns.filter((row) => row.dimension === USAGE_ANALYTICS_DIMENSIONS.DAY).forEach((row) => {row.summary.debitedMicrocredits = "317691966438";});
  const html = renderToString(React.createElement(AdminUsageTrend, {report: sample, metric: USAGE_CHART_METRICS.credits}));
  assert.match(html, /317,691.97/);
  // Read visible text with an HTML parser; regex comment removal is not an HTML parser or sanitizer.
  const { JSDOM } = await import("jsdom");
  const document = new JSDOM(html).window.document;
  assert.match(document.body.textContent ?? "", /credits\/day/);
});
