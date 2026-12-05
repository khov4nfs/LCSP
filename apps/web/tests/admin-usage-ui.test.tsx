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
