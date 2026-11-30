import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

export interface CaptureSpec {
  path: string;
  setup?: (page: Page) => Promise<void>;
  /** Runs after navigation settles, e.g. to open an overlay before the screenshot. */
  afterLoad?: (page: Page) => Promise<void>;
}

const mock = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../apps/web/src/public/assets/mocks/${name}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );

/** Serve a `{ ok: true, data }` envelope for one BFF path pattern. */
async function mockEnvelope(page: Page, pattern: string, data: unknown) {
  await page.route(pattern, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data }),
    }),
  );
}

/** Assessments list page with the tracking overview mocked. */
const ASSESSMENTS_LIST_CAPTURE: CaptureSpec = {
  path: "/assessments",
  setup: async (page) => {
    await mockEnvelope(
      page,
      "**/api/assessments/tracking/overview**",
      mock("customer-tracking").overview,
    );
  },
};

/** Assessment detail page (shell + tabs) with the selected-rule-audit mocks. */
const ASSESSMENT_DETAIL_CAPTURE: CaptureSpec = (() => {
  const catalog = mock("selected-rule-audit-catalog");
  const detail = mock("selected-rule-audit-detail");
  const id = catalog.assessmentId as string;
  return {
    path: `/assessments/${id}`,
    setup: async (page) => {
      await page.route(`**/api/assessments/${id}**`, (route) => {
        const url = new URL(route.request().url());
        const suffix = url.pathname.slice(`/api/assessments/${id}`.length);
        let data: unknown;
        if (suffix === "" || suffix === "/") data = detail;
        else if (suffix === "/rules")
          data = {
            ...catalog,
            latestRequestId: null,
            latestRequestStatus: null,
            auditRevision: 0,
            rules: catalog.rules,
          };
        else if (suffix === "/events")
          data = {
            assessmentId: id,
            events: [],
            hasMore: false,
            nextAfterSequence: null,
          };
        else if (suffix === "/provenance")
          data = mock("selected-rule-audit-provenance");
        else if (suffix === "/human-requests")
          data = { caseRevision: 1, requests: [] };
        else if (suffix === "/repository-setup")
          data = {
            assessmentId: id,
            lifecycle: detail.lifecycle,
            connection: null,
            snapshot: null,
            scanJob: null,
          };
        else return route.continue();
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data }),
        });
      });
    },
  };
})();

/** Assessment detail with one accepted decision, opened on the Findings tab (finding list rows). */
const FINDINGS_CAPTURE: CaptureSpec = (() => {
  const detail = mock("selected-rule-audit-ready-detail");
  const catalog = mock("selected-rule-audit-catalog");
  const id = catalog.assessmentId as string;
  return {
    path: `/assessments/${id}`,
    setup: async (page) => {
      await page.route(`**/api/assessments/${id}**`, (route) => {
        const url = new URL(route.request().url());
        const suffix = url.pathname.slice(`/api/assessments/${id}`.length);
        let data: unknown;
        if (suffix === "" || suffix === "/") data = detail;
        else if (suffix === "/rules")
          data = { ...catalog, latestRequestId: null, latestRequestStatus: null, auditRevision: 0, rules: catalog.rules };
        else if (suffix === "/events")
          data = mock("selected-rule-audit-ready-events");
        else if (suffix === "/provenance") data = mock("selected-rule-audit-provenance");
        else if (suffix === "/human-requests") data = { caseRevision: 1, requests: [] };
        else if (suffix === "/repository-setup")
          data = { assessmentId: id, lifecycle: detail.lifecycle, connection: null, snapshot: null, scanJob: null };
        else return route.continue();
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data }),
        });
      });
    },
    afterLoad: async (page) => {
      await page.getByRole("tab", { name: /findings/i }).first().click();
      await page.waitForTimeout(400);
    },
  };
})();

/** Assessment detail in repository setup (PREPARING) with a saved repository, so the setup status rows render. */
const SETUP_STATUS_CAPTURE: CaptureSpec = (() => {
  const fixture = mock("lcsp-426-setup-status");
  const id = fixture.setup.assessmentId as string;
  return {
    path: `/assessments/${id}`,
    setup: async (page) => {
      await page.route(`**/api/assessments/${id}**`, (route) => {
        const url = new URL(route.request().url());
        const suffix = url.pathname.slice(`/api/assessments/${id}`.length);
        let data: unknown;
        if (suffix === "" || suffix === "/") data = fixture.detail;
        else if (suffix === "/repository-setup") data = fixture.setup;
        else if (suffix === "/human-requests") data = { caseRevision: 1, requests: [] };
        else return route.continue();
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data }),
        });
      });
    },
  };
})();

/** Assessment detail with the Figma-sized eight-rule catalog (rule selection step, nothing selected yet). */
function selectionCapture(afterLoad?: CaptureSpec["afterLoad"]): CaptureSpec {
  const fixture = mock("lcsp-426-rule-selection");
  const detail = mock("selected-rule-audit-detail");
  const id = fixture.assessmentId as string;
  return {
    path: `/assessments/${id}`,
    setup: async (page) => {
      await page.route(`**/api/assessments/${id}**`, (route) => {
        const url = new URL(route.request().url());
        const suffix = url.pathname.slice(`/api/assessments/${id}`.length);
        let data: unknown;
        if (suffix === "" || suffix === "/") data = detail;
        else if (suffix === "/rules") data = fixture;
        else if (suffix === "/events")
          data = { assessmentId: id, events: [], hasMore: false, nextAfterSequence: null };
        else if (suffix === "/provenance") data = mock("selected-rule-audit-provenance");
        else if (suffix === "/human-requests") data = { caseRevision: 1, requests: [] };
        else if (suffix === "/repository-setup")
          data = { assessmentId: id, lifecycle: detail.lifecycle, connection: null, snapshot: null, scanJob: null };
        else return route.continue();
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data }),
        });
      });
    },
    afterLoad,
  };
}

/** Tick the two selectable rows (Figma frame 76 shows two selected). */
async function openSelectionTab(page: Page) {
  await page.getByRole("tab", { name: /information requests/i }).first().click();
  await page.getByRole("checkbox").first().waitFor();
}

async function selectTwoRules(page: Page) {
  await openSelectionTab(page);
  await page.getByRole("checkbox", { name: /Account-log retention/ }).click();
  await page.getByRole("checkbox", { name: /Removal requests/ }).click();
  await page.waitForTimeout(300);
}

/**
 * Selected-rule audit in progress (Figma frames 77 / 77A): the eight-rule catalog with a two-rule request,
 * "Account-log retention" ready and "Removal requests" still running (or paused when `paused`).
 */
function progressCapture(paused: boolean): CaptureSpec {
  const fixture = mock("lcsp-426-rule-selection");
  const ready = mock("selected-rule-audit-ready-request");
  const readyDetail = mock("selected-rule-audit-ready-detail");
  const id = fixture.assessmentId as string;
  const request = {
    ...ready,
    // Pausing is a lifecycle/runtime state of the assessment; the audit request itself stays RUNNING.
    status: "RUNNING",
    rules: [
      { ...ready.rules[0], assessmentRuleId: "Rule-1" },
      { ...ready.rules[1], assessmentRuleId: "Rule-5" },
    ],
  };
  const detail = {
    ...readyDetail,
    lifecycle: { ...readyDetail.lifecycle, state: paused ? "PAUSED" : "ACTIVE" },
    runtime: { ...readyDetail.runtime, executionState: paused ? "PAUSED" : "RUNNING" },
  };
  const catalog = {
    ...fixture,
    auditRevision: 1,
    latestRequestId: ready.requestId,
    latestRequestStatus: "RUNNING",
    rules: fixture.rules.map((rule: { assessmentRuleId: string }) => {
      const item = request.rules.find(
        (entry: { assessmentRuleId: string }) => entry.assessmentRuleId === rule.assessmentRuleId,
      );
      return item ? { ...rule, progress: item.progress, decisionId: item.decisionId } : rule;
    }),
  };
  return {
    path: `/assessments/${id}`,
    setup: async (page) => {
      await page.route(`**/api/assessments/${id}**`, (route) => {
        const url = new URL(route.request().url());
        const suffix = url.pathname.slice(`/api/assessments/${id}`.length);
        let data: unknown;
        if (suffix === "" || suffix === "/") data = detail;
        else if (suffix === "/rules") data = catalog;
        else if (suffix === `/rule-audits/${ready.requestId}`) data = request;
        else if (suffix === "/events") data = mock("selected-rule-audit-ready-events");
        else if (suffix === "/provenance") data = mock("selected-rule-audit-provenance");
        else if (suffix === "/human-requests") data = { caseRevision: 1, requests: [] };
        else if (suffix === "/repository-setup")
          data = { assessmentId: id, lifecycle: detail.lifecycle, connection: null, snapshot: null, scanJob: null };
        else return route.continue();
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data }),
        });
      });
    },
    afterLoad: async (page) => {
      await page.getByRole("tab", { name: /information requests/i }).first().click();
      await page.waitForTimeout(800);
    },
  };
}

/**
 * Assessment runtime state (Figma P04* full-page states and R01-R09 interaction-bar states): the
 * selected-rule assessment with its lifecycle, execution state, runtime-control acknowledgement and
 * event history swapped for one state of `lcsp-426-runtime-states`; opened on the conversation tab.
 */
function runtimeStateCapture(stateKey: string): CaptureSpec {
  const fixture = mock("lcsp-426-runtime-states");
  const entry = fixture.states[stateKey];
  const ready = mock("selected-rule-audit-ready-detail");
  const catalog = mock("lcsp-426-rule-selection");
  const id = fixture.assessmentId as string;
  const detail = {
    ...ready,
    lifecycle: { ...ready.lifecycle, ...entry.lifecycle },
    runtime: { ...ready.runtime, executionState: entry.executionState },
  };
  return {
    path: `/assessments/${id}`,
    setup: async (page) => {
      await page.route(`**/api/assessments/${id}**`, (route) => {
        const url = new URL(route.request().url());
        const suffix = url.pathname.slice(`/api/assessments/${id}`.length);
        let data: unknown;
        if (suffix === "" || suffix === "/") data = detail;
        else if (suffix === "/rules")
          data = { ...catalog, latestRequestId: null, latestRequestStatus: null, auditRevision: 0 };
        else if (suffix === "/runtime/control") data = entry.control;
        else if (suffix === "/events")
          data = { assessmentId: id, events: entry.events, hasMore: false, nextAfterSequence: null };
        else if (suffix === "/provenance") data = mock("selected-rule-audit-provenance");
        else if (suffix === "/human-requests") data = { caseRevision: 1, requests: [] };
        else if (suffix === "/repository-setup")
          data = { assessmentId: id, lifecycle: detail.lifecycle, connection: null, snapshot: null, scanJob: null };
        else return route.continue();
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data }),
        });
      });
    },
    afterLoad: async (page) => {
      await page.getByRole("tab", { name: /information requests/i }).first().click();
      await page.waitForTimeout(800);
    },
  };
}

/** Reports library switched to its list view (report table rows). */
const REPORTS_LIST_CAPTURE: CaptureSpec = {
  path: "/workspace/reports",
  setup: async (page) => {
    await mockEnvelope(page, "**/api/assessments/tracking/reports**", mock("customer-tracking").reports);
  },
  afterLoad: async (page) => {
    await page.getByRole("button", { name: /^list$/i }).click();
    await page.waitForTimeout(300);
  },
};

/** Information requests dashboard (request history rows) fed by the tracking overview. */
const REQUESTS_CAPTURE: CaptureSpec = {
  path: "/workspace/compliance",
  setup: async (page) => {
    await mockEnvelope(page, "**/api/assessments/tracking/overview**", mock("customer-tracking").overview);
  },
};

/** Open the selection step, then run `step` (filter overlays 1737:13992 / 1737:14015 / 1737:14036). */
function filterCapture(step: (page: Page) => Promise<void>): CaptureSpec {
  return selectionCapture(async (page) => {
    await openSelectionTab(page);
    await step(page);
    await page.waitForTimeout(400);
  });
}

// Filled per phase: one entry per matrix row that renders in the app.
export const CAPTURES: Record<string, CaptureSpec> = {
  // R019 "18 Assessments list"
  R019: ASSESSMENTS_LIST_CAPTURE,
  // R142 "Visual foundation · LCSP Light" (tokens are visible on the same list page)
  R142: ASSESSMENTS_LIST_CAPTURE,
  // R017 "Prototype overlay / Customer navigation" (nav list rendered by the shell sidebar)
  R017: {
    ...ASSESSMENTS_LIST_CAPTURE,
    // Below the lg breakpoint the sidebar is the "Customer navigation" overlay opened from the header trigger.
    afterLoad: async (page) => {
      if ((page.viewportSize()?.width ?? 0) >= 1024) return;
      await page.getByRole("button", { name: "Toggle workspace navigation" }).first().click();
      await page.getByRole("dialog").waitFor();
      await page.waitForTimeout(400);
    },
  },
  // R143 "LCSP Shell / Customer / Assessments"
  R143: ASSESSMENTS_LIST_CAPTURE,
  // R144 "LCSP Shell / Customer / Assessments / Tall" (same sidebar on the assessment detail page)
  R144: ASSESSMENT_DETAIL_CAPTURE,
  // R145 "LCSP Shell / Header / 1220"
  R145: ASSESSMENTS_LIST_CAPTURE,
  // R146 "LCSP Shell / Header / 1380" (width variant of the same header)
  R146: ASSESSMENT_DETAIL_CAPTURE,
  // R147 "LCSP shadcn / Assessment tabs"
  R147: ASSESSMENT_DETAIL_CAPTURE,
  // R148 "LCSP Data / Finding list row"
  R148: FINDINGS_CAPTURE,
  // R149 "LCSP Data / Setup status row"
  R149: SETUP_STATUS_CAPTURE,
  // R058 "76 Selection" (two selectable rows ticked), R059 "95 Empty selection" (nothing ticked)
  R058: selectionCapture(selectTwoRules),
  R059: selectionCapture(openSelectionTab),
  // R066 "Selection filter 1" (search): the production search is free text, typed here.
  R066: filterCapture(async (page) => {
    await page.getByRole("searchbox", { name: /search assessment rules/i }).fill("consent");
  }),
  // R067 "Selection filter 2" (legal source) and R068 "Selection filter 3" (outcome): the select popups opened.
  R067: filterCapture(async (page) => {
    await page.getByRole("combobox", { name: /filter by legal source/i }).click();
    await page.getByRole("option").first().waitFor();
  }),
  R068: filterCapture(async (page) => {
    await page.getByRole("combobox", { name: /filter by result/i }).click();
    await page.getByRole("option").first().waitFor();
  }),
  // R060 "77 Request & Progress" (running), R062 "77A Pause / Resume" (paused), R061 "78 Result Detail" (Findings tab)
  R060: progressCapture(false),
  R062: progressCapture(true),
  R061: FINDINGS_CAPTURE,
  // Runtime states: R117-R121 (P04P/F/B/X/C), R127-R135 (R01-R09)
  R117: runtimeStateCapture("PAUSED"),
  R118: runtimeStateCapture("FINALIZING"),
  R119: runtimeStateCapture("BLOCKED"),
  R120: runtimeStateCapture("FAILED"),
  R121: runtimeStateCapture("CANCELLED"),
  R127: runtimeStateCapture("WORKING"),
  R128: runtimeStateCapture("STOPPING"),
  R129: runtimeStateCapture("PAUSED"),
  R130: runtimeStateCapture("CONTINUING"),
  R131: runtimeStateCapture("WAITING"),
  R132: runtimeStateCapture("COMPLETE"),
  R133: runtimeStateCapture("BLOCKED"),
  R134: runtimeStateCapture("FAILED"),
  R135: runtimeStateCapture("CANCELLED"),
  // R150 "LCSP Data / Selectable rule row" (SelectableRuleList is not mounted by any production page; see isolated-render)
  // R151 "LCSP Data / Assessment table"
  R151: ASSESSMENTS_LIST_CAPTURE,
  // R152 "LCSP Data / Assessment list row"
  R152: ASSESSMENTS_LIST_CAPTURE,
  // R153 "LCSP Data / Table row / reports"
  R153: REPORTS_LIST_CAPTURE,
  // R154 "LCSP Data / Table row / requests"
  R154: REQUESTS_CAPTURE,
};
