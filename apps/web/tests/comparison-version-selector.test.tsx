import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import type { AssessmentHistory } from "@lcsp/contracts/assessment-domain";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
// Next Link schedules prefetch through the browser global.
Object.defineProperty(globalThis, "self", {
  configurable: true,
  value: dom.window,
});

for (const key of [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "HTMLButtonElement",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "PointerEvent",
  "MutationObserver",
  "getComputedStyle",
] as const) {
  if (key in dom.window) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === "window" ? dom.window : dom.window[key],
    });
  }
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

const { ComparisonVersionSelector } =
  await import("../src/features/assessment-comparison/components/molecules/comparison-version-selector.tsx");
const { AssessmentComparisonView } =
  await import("../src/features/assessment-comparison/components/organisms/assessment-comparison-view.tsx");
const { trackingKeys } = await import("../src/lib/api/tracking-queries.ts");

const A_V1_ID = "11111111-1111-4111-8111-111111111101";
const A_V2_ID = "11111111-1111-4111-8111-111111111102";
const B_V1_ID = "22222222-2222-4222-8222-222222222201";

function buildOverviewItem(assessmentId: string, name: string) {
  return {
    assessmentId,
    name,
    lifecycleState: "COMPLETE",
    executionState: "SUCCEEDED",
    repository: {
      name: "repo",
      owner: "org",
      pinnedCommit: null,
      latestCommit: null,
      observedAt: null,
      freshnessStatus: "UNKNOWN",
      isStale: false,
    },
    repositories: [],
    ruleSet: {
      ruleSetVersionId: null,
      ruleSetName: null,
      ruleSetVersion: null,
      isCurrent: true,
    },
    trust: {
      isTrustworthy: true,
      trustStatus: "TRUSTWORTHY",
      reason: null,
    },
    compliance: {
      compliantCount: 1,
      nonCompliantCount: 0,
      notApplicableCount: 0,
      unresolvedCount: 0,
    },
    report: {
      hasFinalReport: true,
      finalReportArtifactId: assessmentId,
      finalReportCreatedAt: "2026-12-19T00:00:00.000Z",
      isReady: true,
    },
    pendingActionCount: 0,
    updatedAt: "2026-12-19T00:00:00.000Z",
  };
}

describe("ComparisonVersionSelector", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    root = null;
    container = null;
  });

  function renderSelector(
    props: {
      initialBaseId?: string;
      initialTargetId?: string;
    },
    showWorkspace = false,
  ) {
    const navigations: string[] = [];
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: Infinity },
      },
    });

    queryClient.setQueryData([...trackingKeys.overview(""), 0], {
      actions: [],
      changes: [],
      complianceSummary: {
        applicableRules: 1,
        compliant: 1,
        nonCompliant: 0,
        notApplicable: 0,
        unresolved: 0,
        unassessed: 0,
      },
      assessments: [
        buildOverviewItem(A_V1_ID, "Series A - v1"),
        buildOverviewItem(A_V2_ID, "Series A - v2"),
        buildOverviewItem(B_V1_ID, "Unrelated Series B - v1"),
      ],
      pagination: { total: 3, limit: 50, offset: 0, hasMore: false },
      correlationId: "corr-1",
      generatedAt: "2026-12-19T00:00:00.000Z",
    });

    const history: AssessmentHistory = {
      rootAssessmentId: A_V1_ID,
      nodes: [
        {
          assessmentId: A_V1_ID,
          name: "Series A - v1",
          createdAt: "2026-12-18T00:00:00.000Z",
          lifecycleState: "COMPLETE",
          ruleSetVersion: "v3",
          reportDigest: null,
        },
        {
          assessmentId: A_V2_ID,
          name: "Series A - v2",
          createdAt: "2026-12-19T00:00:00.000Z",
          lifecycleState: "COMPLETE",
          ruleSetVersion: "v3",
          reportDigest: null,
        },
      ],
      edges: [
        {
          reassessmentId: "33333333-3333-4333-8333-333333333301",
          baseAssessmentId: A_V1_ID,
          targetAssessmentId: A_V2_ID,
          triggerType: "MANUAL_CODE_REASSESSMENT",
          createdAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    };

    queryClient.setQueryData(
      ["assessment", A_V1_ID, "reassessment-history"],
      history,
    );
    queryClient.setQueryData(
      ["assessment", A_V2_ID, "reassessment-history"],
      history,
    );

    const router = {
      back: () => {},
      forward: () => {},
      refresh: () => {},
      push: (href: string) => {
        navigations.push(href);
      },
      replace: () => {},
      prefetch: () => {},
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const renderRoute = (search = "") =>
      act(() => {
        root!.render(
          createElement(
            AppRouterContext.Provider,
            { value: router as never },
            createElement(
              QueryClientProvider,
              { client: queryClient },
              createElement(
                SearchParamsContext.Provider,
                { value: new URLSearchParams(search) },
                showWorkspace
                  ? createElement(AssessmentComparisonView, {
                      baseId: A_V1_ID,
                      targetId: A_V2_ID,
                    })
                  : createElement(ComparisonVersionSelector, props),
              ),
            ),
          ),
        );
      });

    renderRoute();
    return { container, queryClient, navigations, renderRoute };
  }

  it("opens a preselected pair without fetching until the customer submits", () => {
    const {
      container: host,
      queryClient,
      navigations,
      renderRoute,
    } = renderSelector({}, true);
    const key = ["assessment-comparison", A_V1_ID, A_V2_ID];
    // Loading a pair URL prefills the controls but does not start the result query.
    assert.equal(queryClient.getQueryState(key)?.fetchStatus, "idle");
    const submit = [...host.querySelectorAll("button")].find((button) =>
      /compare|so sánh/i.test(button.textContent ?? ""),
    );
    assert(submit);
    act(() => submit.click());
    assert.deepEqual(navigations, [
      `/assessments/${A_V1_ID}/compare/${A_V2_ID}?run=1`,
    ]);
    renderRoute(new URL(navigations[0], "http://localhost").search);
    assert.equal(queryClient.getQueryState(key)?.fetchStatus, "fetching");
  });

  it("displays selected assessment names rather than raw UUIDs", () => {
    const { container: host } = renderSelector({
      initialBaseId: A_V1_ID,
      initialTargetId: A_V2_ID,
    });

    const baseTrigger = host.querySelector("#comparison-base-select");
    const targetTrigger = host.querySelector("#comparison-target-select");
    assert(baseTrigger, "base select trigger must exist");
    assert(targetTrigger, "target select trigger must exist");

    assert.equal(baseTrigger.textContent?.includes("Series A - v1"), true);
    assert.equal(baseTrigger.textContent?.includes(A_V1_ID), false);

    assert.equal(targetTrigger.textContent?.includes("Series A - v2"), true);
    assert.equal(targetTrigger.textContent?.includes(A_V2_ID), false);
  });

  it("keeps SelectTrigger unshifted by space-y-* margins on hidden Base UI input", () => {
    const { container: host } = renderSelector({
      initialBaseId: A_V1_ID,
      initialTargetId: A_V2_ID,
    });

    const baseTrigger = host.querySelector("#comparison-base-select");
    assert(baseTrigger?.parentElement);
    // space-y-* adds bottom margin to every child before Base UI's trailing hidden <input>.
    assert.equal(
      baseTrigger.parentElement.className.includes("space-y-"),
      false,
    );
  });

  it("scopes selectable versions strictly to the anchored assessment lineage", () => {
    const { container: host } = renderSelector({
      initialBaseId: A_V1_ID,
    });

    const baseTrigger = host.querySelector(
      "#comparison-base-select",
    ) as HTMLElement;
    assert(baseTrigger);

    act(() => {
      baseTrigger.click();
    });

    const options = Array.from(
      document.body.querySelectorAll('[role="option"]'),
    ).map((node) => node.textContent?.trim() ?? "");

    assert.equal(options.includes("Series A - v1"), true);
    assert.equal(options.includes("Series A - v2"), true);
    assert.equal(options.includes("Unrelated Series B - v1"), false);
  });

  it("preserves assessment names after clicking Swap", () => {
    const { container: host } = renderSelector({
      initialBaseId: A_V1_ID,
      initialTargetId: A_V2_ID,
    });

    const buttons = Array.from(host.querySelectorAll("button"));
    const swapButton = buttons.find((btn) =>
      btn.querySelector("svg.lucide-arrow-left-right"),
    );
    assert(swapButton, "swap button must exist");

    act(() => {
      swapButton.click();
    });

    const baseTrigger = host.querySelector("#comparison-base-select");
    const targetTrigger = host.querySelector("#comparison-target-select");
    assert.equal(baseTrigger?.textContent?.includes("Series A - v2"), true);
    assert.equal(targetTrigger?.textContent?.includes("Series A - v1"), true);
  });

  it("shows full overview list when opened standalone without an anchor assessment", () => {
    const { container: host } = renderSelector({});

    const baseTrigger = host.querySelector(
      "#comparison-base-select",
    ) as HTMLElement;
    act(() => {
      baseTrigger.click();
    });

    const options = Array.from(
      document.body.querySelectorAll('[role="option"]'),
    ).map((node) => node.textContent?.trim() ?? "");

    assert.equal(options.includes("Series A - v1"), true);
    assert.equal(options.includes("Unrelated Series B - v1"), true);
  });
});
