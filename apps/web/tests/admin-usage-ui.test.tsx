import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UsageMetricsProps } from "../src/features/admin/types/admin-usage.types.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});

for (const key of [
  "window",
  "self",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "HTMLButtonElement",
  "Node",
  "Event",
  "MouseEvent",
  "MutationObserver",
] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom.window : dom.window[key],
  });
}
for (const key of ["requestAnimationFrame", "cancelAnimationFrame"] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: dom.window[key].bind(dom.window),
  });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

const { setAppLocale } = await import("../src/lib/locale.ts");
setAppLocale("en");

const { AdminUsageMetrics } =
  await import("../src/features/admin/components/molecules/admin-usage-metrics.tsx");
const { AdminUsageInvocations } =
  await import("../src/features/admin/components/organisms/admin-usage-invocations.tsx");

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

function renderNode(node: ReturnType<typeof createElement>) {
  activeContainer = document.createElement("div");
  document.body.appendChild(activeContainer);
  activeRoot = createRoot(activeContainer);
  act(() => {
    activeRoot!.render(node);
  });
  return activeContainer;
}

afterEach(() => {
  if (activeRoot) {
    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
  }
  activeContainer?.remove();
  activeContainer = null;
});

it("coordinates legend focus with donut emphasis and delegates model drilldown", async () => {
  const { AdminUsageDonutChart } = await import("../src/features/admin/components/molecules/admin-usage-donut-chart.tsx");
  const { USAGE_ANALYTICS_DIMENSIONS } = await import("@lcsp/contracts/billing");
  const { USAGE_CHART_METRICS } = await import("../src/features/admin/config/admin-usage.config.ts");
  let selected = "";
  const container = renderNode(createElement(AdminUsageDonutChart, {
    rows: ["first", "second"].map((key) => ({ dimension: USAGE_ANALYTICS_DIMENSIONS.MODEL, key, summary: makeSummary() })),
    metric: USAGE_CHART_METRICS.tokens,
    title: "Models",
    onSelect: (key: string) => { selected = key; },
  }));
  const button = container.querySelector("button")!;
  act(() => { button.focus(); });
  assert.ok(container.querySelector('path[opacity="0.25"]'));
  act(() => { button.click(); });
  assert.equal(selected, "first");
  act(() => { button.blur(); });
  assert.equal(container.querySelector('path[opacity="0.25"]'), null);
});

function makeSummary(
  inputKnown = "960000",
  outputKnown = "280000",
): UsageMetricsProps["summary"] {
  const totalKnown = String(BigInt(inputKnown) + BigInt(outputKnown));
  return {
    calls: 84,
    successfulResponses: 82,
    failedAttempts: 2,
    unresolvedAttempts: 0,
    usageUnknownInvocations: 0,
    unpricedInvocations: 0,
    incompleteCostInvocations: 0,
    estimatedCostUsd: "12.40",
    knownEstimatedCostUsd: "12.40",
    tokens: {
      inputTokens: { known: inputKnown, unknownInvocations: 0 },
      outputTokens: { known: outputKnown, unknownInvocations: 0 },
      totalTokens: { known: totalKnown, unknownInvocations: 0 },
      inputTokensIncludingCache: { known: inputKnown, unknownInvocations: 0 },
      cachedInputTokens: { known: "0", unknownInvocations: 0 },
      cacheWriteTokens: { known: "0", unknownInvocations: 0 },
      cacheWrite5mTokens: { known: "0", unknownInvocations: 0 },
      cacheWrite1hTokens: { known: "0", unknownInvocations: 0 },
      visibleOutputTokens: { known: outputKnown, unknownInvocations: 0 },
      reasoningTokens: { known: "0", unknownInvocations: 0 },
    },
  };
}

describe("Admin AI Usage UI components (Frame 56)", () => {
  it("removes reference USD estimates from the operational overview", () => {
    const el = renderNode(
      createElement(AdminUsageMetrics, { summary: makeSummary() }),
    );
    assert.doesNotMatch(
      el.textContent ?? "",
      /USD|\$|Known subtotal|Incomplete total/,
    );
  });

  it("renders four compact operational metrics with localized exact totals", () => {
    const el = renderNode(
      createElement(AdminUsageMetrics, { summary: makeSummary() }),
    );
    assert.equal(el.querySelectorAll("[data-usage-total]").length, 4);
    assert.doesNotMatch(el.textContent ?? "", /1[.,]240[.,]000|Cache read|P95/);
    assert.match(el.textContent ?? "", /Average response time/);
    assert.match(el.textContent ?? "", /%/);
  });

  it("omits token composition bar when known input + output is zero", () => {
    const el = renderNode(
      createElement(AdminUsageMetrics, { summary: makeSummary("0", "0") }),
    );
    assert.equal(el.querySelectorAll("[data-usage-total]").length, 4);
    assert.doesNotMatch(el.textContent ?? "", /NaN|Infinity/);
  });

  it("omits duplicate token disclosures from the compact overview", () => {
    const el = renderNode(
      createElement(AdminUsageMetrics, { summary: makeSummary() }),
    );
    assert.equal(el.querySelector("details"), null);
  });

  it("keeps settled VND charges through response parsing and distinguishes missing settlement", async () => {
    const { readFileSync } = await import("node:fs");
    const { adminUsageAnalyticsSchema } =
      await import("@lcsp/contracts/billing");
    const payload = JSON.parse(
      readFileSync(
        new URL("../src/public/assets/mocks/admin-usage.json", import.meta.url),
        "utf8",
      ),
    );
    payload.items[0].debitedMicrocredits = "123456789";
    payload.items[0].userLabel = "Nguyen Anh";
    payload.items[1].debitedMicrocredits = null;
    const report = adminUsageAnalyticsSchema.parse(payload);
    assert.equal(report.items[0].debitedMicrocredits, "123456789");
    assert.equal(report.items[0].userEmail, "qa-1@example.com");
    assert.equal(report.items[0].assessmentName, "Demo assessment");
    const el = renderNode(
      createElement(AdminUsageInvocations, { items: report.items }),
    );
    assert.match(el.textContent ?? "", /123[,.]456789/);
    assert.doesNotMatch(el.querySelector("thead")?.textContent ?? "", /Input|Cache|Output/);
    assert.match(el.querySelector("tbody")?.textContent ?? "", /Demo assessment/);
    assert.match(el.querySelector("tbody")?.textContent ?? "", /Nguyen Anh/);
    assert.doesNotMatch(el.querySelector("tbody")?.textContent ?? "", /qa-1@example.com/);
    assert.doesNotMatch(el.textContent ?? "", /USD|\$|₫|VND/);
  });

  it("renders AdminUsageInvocations empty state", () => {
    const el = renderNode(createElement(AdminUsageInvocations, { items: [] }));
    assert.equal(el.querySelectorAll("tbody tr").length, 0);
  });
});

it("error-rate action delegates one explicit investigation click", () => {
  setAppLocale("en");
  let clicks = 0;
  const el = renderNode(createElement(AdminUsageMetrics,{summary:{...makeSummary(),failedAttempts:2},onViewErrors:()=>{clicks+=1;}}));
  const button = [...el.querySelectorAll("button")].find((node)=>node.textContent?.includes("View failed calls"));
  assert.ok(button);
  act(()=>button.click());
  assert.equal(clicks,1);
});

it("opens structured invocation details with visible failure evidence and copyable references", async () => {
  const { readFileSync } = await import("node:fs");
  const { adminUsageAnalyticsSchema } = await import("@lcsp/contracts/billing");
  const report = adminUsageAnalyticsSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-failure-preview.json", import.meta.url), "utf8")));
  const item = report.items[0];
  const el = renderNode(createElement(AdminUsageInvocations, { items: [item] }));
  assert.match(el.querySelector("thead")?.textContent ?? "", /Total tokens/);
  // Headers remain readable in full while row values stay bounded.
  for (const header of el.querySelectorAll("th")) {
    assert.equal(header.querySelector(".truncate"), null);
    const isDuration = header.textContent === "Response time" || header.textContent === "Attempt time (UTC)" || header.textContent === "Credits debited";
    assert.ok(header.querySelector(isDuration ? ".whitespace-nowrap" : ".whitespace-normal"));
  }
  for (const cell of el.querySelectorAll("tbody td")) assert.ok(cell.classList.contains("overflow-hidden"));
  const inspect = el.querySelector<HTMLButtonElement>('button[aria-label^="Invocation details"]');
  assert.ok(inspect);
  await act(async () => { inspect.click(); });
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.match(dialog.textContent ?? "", /Execution context/);
  assert.match(dialog.textContent ?? "", /Token breakdown/);
  assert.ok(dialog.textContent?.includes(item.failureClass!));
  const disclosure = dialog.querySelector("details");
  assert.equal(disclosure?.open, false);
  assert.ok(dialog.textContent?.includes(item.invocationId));
  let copied = "";
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { copied = value; } } });
  const copy = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Copy");
  assert.ok(copy);
  await act(async () => { copy.click(); });
  assert.equal(copied, item.invocationId);
  assert.match(dialog.textContent ?? "", /Copied/);
});

// Fixed inventories must be selectable and long assessment lists must be searchable.
it("renders selectable usage dimensions and assessment search", async () => {
  const { AdminUsageFiltersForm } = await import("../src/features/admin/components/molecules/admin-usage-filters");
  const el = renderNode(createElement(AdminUsageFiltersForm, { onApply: () => {}, assessments: Array.from({length:1000}, (_, i) => ({key:`assessment-${i}`,label:`Assessment ${i}`})) }));
  assert.ok(el.querySelector('select[name="operationType"]'));
  assert.ok(el.querySelector('select[name="provider"]'));
  assert.ok(el.querySelector('input[type="search"]'));
  assert.equal(el.querySelectorAll('select[name="assessmentId"] option').length, 21);
});

it("groups usage filters and bounds latency before submission", async () => {
  const { AdminUsageFiltersForm } = await import("../src/features/admin/components/molecules/admin-usage-filters");
  const el = renderNode(createElement(AdminUsageFiltersForm, { onApply: () => {} }));
  assert.equal(el.querySelectorAll("fieldset").length, 3);
  for (const name of ["minDurationMs", "maxDurationMs"]) {
    const input = el.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    assert.ok(input);
    assert.equal(input.min, "0");
    assert.equal(input.step, "1");
    input.value = "0";
    input.stepDown();
    assert.equal(input.value, "0");
    input.value = "-1";
    assert.equal(input.validity.rangeUnderflow, true);
    input.value = "0.5";
    assert.equal(input.validity.stepMismatch, true);
  }
});

it("rejects negative and fractional latency and identifies the inverted range field", async () => {
  const { adminUsageFiltersSchema, toUsageFilterDefaults } = await import("../src/features/admin/schemas/admin-usage.schema");
  const defaults = toUsageFilterDefaults();
  for (const value of ["-1", "0.5"]) assert.equal(adminUsageFiltersSchema.safeParse({...defaults,minDurationMs:value}).success, false);
  assert.equal(adminUsageFiltersSchema.safeParse({...defaults,minDurationMs:"0",maxDurationMs:"0"}).success, true);
  const inverted = adminUsageFiltersSchema.safeParse({...defaults,minDurationMs:"20",maxDurationMs:"10"});
  assert.equal(inverted.success, false);
  if (!inverted.success) assert.ok(inverted.error.issues.some((issue) => issue.path[0] === "maxDurationMs"));
});

it("keeps filter inputs and selects visually consistent without implying required fields", async () => {
  const { AdminUsageFiltersForm } = await import("../src/features/admin/components/molecules/admin-usage-filters");
  const el = renderNode(createElement(AdminUsageFiltersForm, {onApply: () => {}}));
  assert.doesNotMatch(el.textContent ?? "", /Response time \(optional\)/);
  for (const control of el.querySelectorAll("input, select")) {
    for (const token of ["h-11", "sm:h-10", "rounded-lg", "bg-transparent", "px-3", "focus-visible:ring-3"]) assert.ok(control.classList.contains(token), `${control.getAttribute("name") ?? "search"} missing ${token}`);
    assert.equal(control.hasAttribute("required"), false);
  }
});

it("shows the selected assessment as a named removable chip", async () => {
  const { AdminUsageAssessmentChip } = await import("../src/features/admin/components/molecules/admin-usage-assessment-chip");
  let cleared = 0;
  const el = renderNode(createElement(AdminUsageAssessmentChip, {name:"Demo assessment",onClear:()=>{cleared += 1;}}));
  const button = el.querySelector("button");
  assert.ok(button);
  assert.match(button.textContent ?? "", /Demo assessment/);
  assert.match(button.getAttribute("aria-label") ?? "", /Remove assessment filter/);
  act(() => button.click());
  assert.equal(cleared, 1);
});

for (const action of ["click", "Enter", " "]) {
  it(`opens invocation details from the table row using ${action}`, async () => {
    const { readFileSync } = await import("node:fs");
    const { adminUsageAnalyticsSchema } = await import("@lcsp/contracts/billing");
    const report = adminUsageAnalyticsSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-failure-preview.json", import.meta.url), "utf8")));
    const el = renderNode(createElement(AdminUsageInvocations, {items:[report.items[0]]}));
    assert.equal(el.querySelectorAll("thead th").length, 8);
    const row = el.querySelector<HTMLTableRowElement>("tbody tr");
    assert.ok(row);
    assert.equal(row.tabIndex, 0);
    await act(async () => {
      if (action === "click") row.click();
      else row.dispatchEvent(new dom.window.KeyboardEvent("keydown", {key:action,bubbles:true,cancelable:true}));
    });
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.ok(dialog.textContent?.includes(report.items[0].invocationId));
  });
}

it("shows cost and output configuration warnings separately from completed attempt status", async () => {
  const {readFileSync} = await import("node:fs");
  const {adminUsageAnalyticsSchema,MODEL_USAGE_OPERATIONAL_WARNINGS} = await import("@lcsp/contracts/billing");
  const report=adminUsageAnalyticsSchema.parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/admin-usage-failure-preview.json",import.meta.url),"utf8")));
  const item={...report.items[0],attemptStatus:"COMPLETED" as const, failureClass:null,operationalWarnings:[MODEL_USAGE_OPERATIONAL_WARNINGS.costAboveEstimate,MODEL_USAGE_OPERATIONAL_WARNINGS.outputLimitReached],expectedCostMicrocredits:"1000000",calculatedMicrocredits:"2000000",debitedMicrocredits:"2000000",outputTokenLimit:100};
  const el=renderNode(createElement(AdminUsageInvocations,{items:[item]}));
  assert.ok(el.querySelector('[data-operational-warning]'));
  const row=el.querySelector<HTMLTableRowElement>("tbody tr")!;
  await act(async()=>row.click());
  const dialog=document.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.match(dialog.textContent!,/Configuration warnings/);
  assert.match(dialog.textContent!,/Actual cost exceeded the estimate/);
  assert.match(dialog.textContent!,/Output limit reached/);
  assert.match(dialog.textContent!,/Estimated cost \(credits\)/);
  assert.match(dialog.textContent!,/Actual cost \(credits\)/);
  assert.doesNotMatch(dialog.textContent!,/Confirm no usage|INTEGRITY_REVIEW/);
});
