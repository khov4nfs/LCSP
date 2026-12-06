import { expect, test } from "@playwright/test";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

for (const [path, pageId] of [
  ["/admin/usage", "admin-usage-page"],
  ["/admin/model-reconciliation", "admin-model-reconciliation-page"],
]) {
  test(`renders ${path} in the authenticated browser bundle`, async ({
    page,
  }) => {
    // Both routes load billing contracts as client modules after the Admin gate.
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
    const response = await page.goto(path);

    expect(response?.status()).toBe(200);
    await expect(page.getByTestId(pageId)).toBeVisible();
  });
}
