import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";
test("overview prioritizes successful topups, pending money and a measured success cohort", async ({
  page,
}) => {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  const fixture = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/admin-billing-presentation.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  fixture.summary.successfulPaymentCount = 4;
  fixture.summary.processedPaymentCount = 10;
  fixture.summary.pendingReconciliationAmountVnd = "750000";
  await page.route("**/api/admin/billing?**", (route) =>
    route.fulfill({ json: { ok: true, data: fixture } }),
  );
  await page.goto("/admin/billing");
  await expect(page.getByText("40%", { exact: true })).toBeVisible();
  await expect(
    page.getByText("4 / 10 transactions", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/Received money to review:.*750,000/),
  ).toBeVisible();
  await expect(
    page.getByText("Duplicate blocked", { exact: true }),
  ).toHaveCount(0);
  // Explanations stay available to keyboard users without crowding the KPI subtitle.
  await page
    .getByRole("button", {
      name: "Payments credited to wallets divided by processed payments. Duplicate payments are excluded.",
    })
    .focus();
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText(
    "Duplicate payments are excluded",
  );
  await page.keyboard.press("Escape");
  fixture.summary.successfulPaymentCount = 0;
  fixture.summary.processedPaymentCount = 0;
  await page.reload();
  await expect(
    page.getByText("No processed transactions in this period", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("0%", { exact: true })).toHaveCount(0);
  fixture.summary.processedPaymentCount = 10;
  await page.reload();
  await expect(page.getByText("0%", { exact: true })).toBeVisible();
  delete fixture.summary.processedPaymentCount;
  delete fixture.summary.successfulPaymentCount;
  await page.reload();
  await expect(
    page.getByText("Payment outcomes unavailable", { exact: true }),
  ).toBeVisible();
});
