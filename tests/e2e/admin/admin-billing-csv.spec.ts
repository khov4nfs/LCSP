import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";
test("billing CSV treats provider references as text instead of spreadsheet formulas", async ({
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
  fixture.items = [
    { ...fixture.items[2], providerTransactionId: "=1+1", order: null },
  ];
  fixture.totalCount = 1;
  await page.route("**/api/admin/billing**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: route.request().url().includes("/export")
          ? { period: fixture.period, items: fixture.items }
          : fixture,
      },
    }),
  );
  await page.goto("/admin/billing?view=TRANSACTIONS");
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export report", exact: true })
    .click();
  const path = await (await download).path();
  const csv = await readFile(path!, "utf8");
  expect(csv).toContain('"\'=1+1"');
});
