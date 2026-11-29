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
};
