import { expect, test } from "@playwright/test";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

test.describe("Admin Billing & Revenue release gate", () => {
  test("separates the period overview from transaction tools", async ({
    page,
  }) => {
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
    await page.goto("/admin/billing");
    await expect(page.locator('a[href="/admin/billing"]')).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(
      page.getByRole("tab", { name: "Overview", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("button", { name: "Export report", exact: true }),
    ).not.toBeVisible();
    await page.getByRole("tab", { name: "Transactions", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Filters", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Export report", exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("tab", { name: "Transactions", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
  });

  test("denies customer routes and shows no fabricated metrics when the report API fails", async ({
    page,
  }) => {
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.customer);
    await page.goto("/admin/billing");
    await expect(page).toHaveURL(/\/workspace$/);

    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.adminError);
    await page.goto("/admin/billing");
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByText(/124,500,000/)).toHaveCount(0);
    await expect(page.getByText(/96,800,000/)).toHaveCount(0);
    await expect(page.getByText("LCSP260917K2M4")).toHaveCount(0);
  });
});
