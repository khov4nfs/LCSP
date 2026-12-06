import {
  PAYMENT_RECONCILIATION_STATUSES,
  BILLING_ORDER_STATUSES,
} from "@lcsp/contracts/billing";
import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

for (const width of [1440, 390, 320]) {
  test(`payment identity, credit units and reconciliation remain clear at ${width}px`, async ({
    page,
  }) => {
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
    await page.setViewportSize({ width, height: 1000 });
    const fixture = JSON.parse(
      await readFile(
        new URL(
          "../../../apps/web/src/public/assets/mocks/admin-billing-presentation.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    // Browser-only fixtures exercise presentation without financial writes or a provider call.
    await page.route("**/api/admin/billing?**", (route) =>
      route.fulfill({ json: { ok: true, data: fixture } }),
    );
    const errors: string[] = [];
    const mutations: string[] = [];
    page.on("request", (request) => {
      if (
        request.url().includes("/api/admin/billing") &&
        request.method() !== "GET"
      )
        mutations.push(request.url());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/admin/billing?view=TRANSACTIONS");
    const rows = page.locator(
      width >= 1280 ? "tbody tr" : "[data-payment-card]",
    );
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("Demo · Nguyễn Văn An");
    await expect(rows.nth(0)).toContainText("demo-0@lcsp.local");
    await expect(rows.nth(0)).toContainText("250,000");
    await expect(rows.nth(1)).toContainText("Amount mismatch");
    await expect(rows.nth(1)).toContainText("Awaiting");
    await expect(rows.nth(2)).toContainText("demo-2@lcsp.local");
    await expect(rows.nth(2)).toContainText("Unmatched");
    if (width >= 1280)
      await expect(
        page.getByRole("columnheader", { name: "Received (UTC)" }),
      ).toBeVisible();
    await expect(rows.nth(0).locator("time")).toHaveAttribute(
      "datetime",
      "2026-12-06T03:00:00.000Z",
    );
    await rows.nth(1).getByRole("button").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Demo · Trần Thị Bình");
    await expect(
      dialog.getByRole("heading", { name: "Customer", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    // The title and close action must stay reachable while long details scroll inside the body.
    await expect(
      dialog.getByRole("heading", { name: "Payment details", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    // Mobile keeps the order comparison available on demand rather than pushing the decision below it.
    if (width < 1024)
      await dialog.locator("[data-mobile-order] summary").click();
    await expect(dialog).toContainText("250,000");
    expect((await dialog.innerText()).match(/₫/g)).toHaveLength(2);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect(dialog).toContainText("DEMO-TX-1");
    await expect(dialog).toContainText("Underpayment");
    await expect(dialog).toContainText("₫200,000");
    await expect(
      dialog.getByRole("button", { name: /save|confirm|settle|refund/i }),
    ).toHaveCount(0);
    expect(mutations).toEqual([]);
    expect(errors).toEqual([]);
    await dialog.screenshot({ path: `/tmp/lcsp-billing-t2-${width}.png` });
    await page.keyboard.press("Escape");
    await rows.nth(2).getByRole("button").click();
    await expect(dialog).toContainText("DEMO-TX-2");
    await expect(dialog).toContainText("No reason recorded");
    await page.keyboard.press("Escape");
    // A duplicate callback does not rewrite an already-credited order as awaiting payment.
    fixture.items[1].reconciliationStatus =
      PAYMENT_RECONCILIATION_STATUSES.DUPLICATE;
    fixture.items[1].order.status = BILLING_ORDER_STATUSES.CREDITED;
    await page.reload();
    await rows.nth(1).getByRole("button").click();
    await expect(dialog).toContainText("Duplicate");
    await expect(dialog).toContainText("Credited");
    expect(mutations).toEqual([]);
  });
}
