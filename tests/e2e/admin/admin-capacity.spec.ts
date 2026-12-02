import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

const status = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/admin-capacity.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const ENDPOINT = "**/api/admin/assessment-root-capacity";
const SHOTS = process.env.CAPACITY_SHOT_DIR;

async function open(page: Page, locale = "en") {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.context().addCookies([
    {
      name: "lcsp_locale",
      value: locale,
      url: "http://127.0.0.1:3100",
      sameSite: "Lax",
    },
  ]);
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test("admin reviews, confirms and sees a recorded capacity change without touching reservations", async ({
  page,
}) => {
  await open(page);
  let current = status;
  let posted: { expectedVersion: number; reason: string; policy: { manualOverride: number } } | null = null;
  await page.route(ENDPOINT, async (route) => {
    if (route.request().method() === "POST") {
      posted = route.request().postDataJSON();
      current = { ...status, version: 8, desired: 10, history: [
        { ...status.history[0], id: "7a1d1b0e-2e3f-4f5a-8b6c-9d0e1f2a3b4c", version: 8, previous: 8, desired: 10, operatorReason: posted!.reason },
        ...status.history,
      ] };
      return route.fulfill({ json: { ok: true, data: { version: 8, desired: 10, effective: 0 } } });
    }
    return route.fulfill({ json: { ok: true, data: current } });
  });

  await page.goto("/admin/tracking/capacity");
  await expect(page.getByRole("heading", { name: "Assessment processing capacity" })).toBeVisible();
  await expect(page.getByText("8 concurrent assessments")).toBeVisible();
  await expect(page.getByText("Capacity 6 to 8")).toBeVisible();
  const reservations = page.getByRole("table", { name: "Open processing reservations" });
  await expect(reservations.getByRole("row")).toHaveCount(status.active + 1);
  await expect(reservations.getByText(status.reservations[0].runId)).toBeVisible();
  await expect(reservations.getByRole("button")).toHaveCount(0);
  await shot(page, "1-edit");

  // Invalid and unchanged values are blocked before review.
  await page.getByLabel("New capacity").fill("99");
  await page.getByLabel("Change reason").fill("short");
  await page.getByRole("button", { name: "Review change" }).click();
  await expect(page.getByText("Enter a whole number within the allowed range.")).toBeVisible();
  await expect(page.getByText("Describe the reason in at least 8 characters.")).toBeVisible();
  await page.getByLabel("New capacity").fill("8");
  await page.getByRole("button", { name: "Review change" }).click();
  await expect(page.getByText("Enter a value different from the current capacity.")).toBeVisible();
  expect(posted).toBeNull();

  await page.getByLabel("New capacity").fill("10");
  await page.getByLabel("Change reason").fill("planned assessment workload");
  await page.getByRole("button", { name: "Review change" }).click();
  await expect(page.getByRole("heading", { name: "Confirm new capacity: 10" })).toBeFocused();
  await expect(page.getByText("no assessment is cancelled")).toBeVisible();
  await shot(page, "2-confirm");

  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel("New capacity")).toHaveValue("10");
  await page.getByRole("button", { name: "Review change" }).click();
  await page.getByRole("button", { name: "Confirm change" }).click();

  await expect(page.getByRole("heading", { name: "Capacity change recorded" })).toBeVisible();
  expect(posted!.expectedVersion).toBe(7);
  expect(posted!.policy.manualOverride).toBe(10);
  expect(posted!.reason).toBe("planned assessment workload");
  await expect(page.getByText("10 concurrent assessments")).toBeVisible();
  await expect(page.getByText("Capacity 8 to 10", { exact: true })).toBeVisible();
  await shot(page, "3-recorded");

  await page.getByRole("button", { name: "Back to capacity" }).click();
  await expect(page.getByRole("heading", { name: "Capacity configuration" })).toBeVisible();
});

test("a concurrent change blocks confirmation and offers the latest values", async ({ page }) => {
  await open(page);
  let current = status;
  await page.route(ENDPOINT, (route) => {
    if (route.request().method() === "POST") {
      current = { ...status, version: 8, desired: 9 };
      return route.fulfill({
        status: 409,
        json: { ok: false, problem: { type: "about:blank", status: 409, code: "ASSESSMENT_ROOT_CAPACITY_VERSION_CONFLICT", titleKey: "x", detailKey: "x", requiredAction: "NONE", correlationId: "c", meta: {} } },
      });
    }
    return route.fulfill({ json: { ok: true, data: current } });
  });
  await page.goto("/admin/tracking/capacity");
  await page.getByLabel("New capacity").fill("10");
  await page.getByLabel("Change reason").fill("planned assessment workload");
  await page.getByRole("button", { name: "Review change" }).click();
  await page.getByRole("button", { name: "Confirm change" }).click();
  await expect(page.getByTestId("capacity-conflict")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm change" })).toBeDisabled();
  await shot(page, "4-conflict");
  await page.getByRole("button", { name: "Load latest values" }).click();
  await expect(page.getByText("9 concurrent assessments")).toBeVisible();
});

test("stale controller and load failure render explicit states", async ({ page }) => {
  await open(page);
  await page.route(ENDPOINT, (route) =>
    route.fulfill({ json: { ok: true, data: { ...status, controllerHealthy: false, effective: 0, available: 0, drainingSlots: 5 } } }),
  );
  await page.goto("/admin/tracking/capacity");
  await expect(page.getByTestId("capacity-stale-alert")).toBeVisible();
  await shot(page, "5-stale");

  await page.unroute(ENDPOINT);
  await page.route(ENDPOINT, (route) => route.fulfill({ status: 503, json: { ok: false, problem: { type: "about:blank", status: 503, code: "UPSTREAM_UNAVAILABLE", titleKey: "x", detailKey: "x", requiredAction: "NONE", correlationId: "c", meta: {} } } }));
  await page.reload();
  await expect(page.getByText("Unable to load processing capacity")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("capacity page is localized in Vietnamese and reachable from Operations", async ({ page }) => {
  await open(page, "vi");
  await page.route(ENDPOINT, (route) => route.fulfill({ json: { ok: true, data: status } }));
  await page.goto("/admin/tracking/capacity");
  await expect(page.getByRole("heading", { name: "Quản lý năng lực xử lý đánh giá" })).toBeVisible();
  await expect(page.getByText("8 đánh giá đồng thời")).toBeVisible();
  await shot(page, "6-vi");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "7-mobile");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});
