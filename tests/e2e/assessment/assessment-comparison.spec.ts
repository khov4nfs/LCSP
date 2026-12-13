import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { assessmentComparisonSchema } from "@lcsp/contracts/assessment-domain";
// Use the emitted ESM extension so the root NodeNext typecheck resolves the fixture.
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

const fixture = assessmentComparisonSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../../../apps/web/src/public/assets/mocks/assessment-comparison.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const baseId = fixture.base.assessmentId;
const targetId = fixture.target.assessmentId;
const route = "/assessments/" + baseId + "/compare/" + targetId;
const api = "**/api/assessments/" + baseId + "/comparison/" + targetId;

test.beforeEach(async ({ page }) => {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.customer);
});

test("renders the report comparison on mobile, keeps split members together and downloads JSON", async ({
  page,
}) => {
  // Windows can cold-compile the workspace page and BFF routes separately.
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 360, height: 740 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const warmed = await page.request.get(
    "/api/assessments/" + baseId + "/comparison/" + targetId,
  );
  expect(warmed.ok()).toBe(true);
  await page.goto(route);
  await expect(
    page.getByRole("heading", { name: "Assessment comparison" }),
  ).toBeVisible();
  await expect(page.getByText("60%", { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("80%", { exact: true })).toBeVisible();
  await expect(
    page.getByText("The assessments use different rule sets."),
  ).toBeVisible();
  await expect(
    page.getByText("Rule links awaiting administrator review: 1."),
  ).toBeAttached();
  const split = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "Rule split" }) })
    .last();
  await expect(
    split.getByText("Combined logging control", { exact: false }),
  ).toBeAttached();
  await expect(
    split.getByText("Infrastructure logging control", { exact: false }),
  ).toBeAttached();
  await expect(page.getByText("Control 30", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText("Control 30", { exact: true })).toBeAttached();
  const frame = page.locator('[data-surface="assessment-workspace"]').first();
  expect(
    await frame.evaluate((node) => ({
      scrolls: node.scrollHeight > node.clientHeight,
      fits: node.scrollWidth <= node.clientWidth,
    })),
  ).toEqual({ scrolls: true, fits: true });
  const downloaded = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download JSON" }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe("comparison.json");
  expect(
    assessmentComparisonSchema.parse(
      JSON.parse(readFileSync((await file.path())!, "utf8")),
    ).comparisonDigest,
  ).toBe(fixture.comparisonDigest);
  expect(errors).toEqual([]);
});

test("omits the different-scope notice for a same-version equivalent comparison", async ({
  page,
}) => {
  const same = structuredClone(fixture);
  same.target.ruleSetVersionId = same.base.ruleSetVersionId;
  same.target.ruleSetVersion = same.base.ruleSetVersion;
  same.target.ruleSetDigest = same.base.ruleSetDigest;
  same.scope = {
    equivalent: true,
    sameRuleSet: true,
    onlyInBaseScope: [],
    onlyInTargetScope: [],
  };
  same.lineage.pendingReviewCount = 0;
  await page.route(api, (r) => r.fulfill({ json: { ok: true, data: same } }));
  await page.goto(route);
  await expect(page.getByText("80%", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Comparison scope" }),
  ).toHaveCount(0);
});
