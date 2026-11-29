import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

export interface CaptureSpec {
  path: string;
  setup?: (page: Page) => Promise<void>;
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

// Filled per phase: one entry per matrix row that renders in the app.
export const CAPTURES: Record<string, CaptureSpec> = {
  // R019 "18 Assessments list"
  R019: {
    path: "/assessments",
    setup: async (page) => {
      await mockEnvelope(
        page,
        "**/api/assessments/tracking/overview**",
        mock("customer-tracking").overview,
      );
    },
  },
};
