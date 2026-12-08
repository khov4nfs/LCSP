import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

for (const width of [1440, 390]) {
  test(`Admin reviews a recipient, confirms credit and records external refunds at ${width}px`, async ({
    page,
  }) => {
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
    await page.setViewportSize({ width, height: width < 1024 ? 844 : 1000 });
    const report = JSON.parse(
      await readFile(
        new URL(
          "../../../apps/web/src/public/assets/mocks/admin-billing-presentation.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const fixture = JSON.parse(
      await readFile(
        new URL(
          "../../../apps/web/src/public/assets/mocks/admin-payment-decision.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    // Reuse fixture facts so the reviewed order and receipt do not contradict each other.
    report.items = [
      {
        ...report.items[1],
        reconciliationStatus: fixture.detail.reconciliationStatus,
        reconciliationReason: null,
        order: {
          ...report.items[1].order,
          amountVnd: fixture.preview.order.amountVnd,
          creditUnits: fixture.preview.order.creditUnits,
        },
      },
    ];
    report.totalCount = 1;
    const writes: { operation: string; body: Record<string, unknown> }[] = [];
    let refunded = false;
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/admin/billing?**", (route) =>
      route.fulfill({ json: { ok: true, data: report } }),
    );
    await page.route(
      "**/api/admin/billing/reconciliation/**",
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() === "GET")
          return route.fulfill({
            json: {
              ok: true,
              data: refunded ? fixture.refundedDetail : fixture.detail,
            },
          });
        const operation = path.split("/").at(-1)!;
        const body = route.request().postDataJSON();
        if (operation === "preview")
          return route.fulfill({ json: { ok: true, data: fixture.preview } });
        writes.push({ operation, body });
        if (operation === "reject") refunded = true;
        return route.fulfill({ json: { ok: true, data: fixture.result } });
      },
    );
    await page.goto("/admin/billing?view=TRANSACTIONS");
    await page
      .getByRole("button", { name: "View details", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    // Financial context and confirmation controls must stay visible without scrolling through old detail sections.
    await expect(page.getByTestId("payment-review-evidence")).toBeVisible();
    await expect(page.getByTestId("payment-decision-footer")).toBeInViewport();
    await expect(dialog).toHaveCSS("opacity", "1");
    // Native action choices must work by keyboard as well as their full pointer target.
    await dialog.getByRole("radio", { name: "Credit wallet", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(dialog.getByRole("radio", { name: "Record refund", exact: true })).toBeChecked();
    await page.keyboard.press("ArrowLeft");
    await expect(dialog.getByRole("radio", { name: "Credit wallet", exact: true })).toBeChecked();
    await dialog.screenshot({
      path: `reports/billing-revenue-ui/10-modal-credit-${width}.png`,
    });
    await expect(
      dialog.getByRole("button", { name: "Confirm credit", exact: true }),
    ).toBeDisabled();
    await dialog
      .getByLabel("Order payment code", { exact: true })
      .fill("DEMO-LCSP-1");
    await dialog
      .getByRole("button", { name: "Review recipient and credits" })
      .click();
    await expect(page.getByTestId("payment-credit-preview")).toContainText(
      "Demo · Trần Minh Anh",
    );
    await dialog.screenshot({ path: `reports/billing-revenue-ui/10-modal-preview-${width}.png` });
    // Changing the code invalidates the reviewed target immediately.
    await dialog
      .getByLabel("Order payment code", { exact: true })
      .fill("OTHER-CODE");
    await expect(
      dialog.getByRole("button", { name: "Confirm credit", exact: true }),
    ).toBeDisabled();
    await dialog
      .getByLabel("Order payment code", { exact: true })
      .fill("DEMO-LCSP-1");
    await dialog
      .getByLabel("Evidence and reason")
      .fill("Verified bank receipt and owner");
    await dialog
      .getByRole("button", { name: "Confirm credit", exact: true })
      .click();
    await expect(dialog).not.toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.body).toMatchObject({
      paymentCode: "DEMO-LCSP-1",
      expectedVersion: 0,
    });
    await page
      .getByRole("button", { name: "View details", exact: true })
      .click();
    await dialog
      .getByRole("radio", { name: "Record refund", exact: true })
      .check();
    await dialog
      .getByLabel("Bank refund reference", { exact: true })
      .fill("BANK-REFUND-001");
    await dialog
      .getByLabel("Evidence and reason")
      .fill("Verified full bank refund");
    await dialog
      .getByRole("button", { name: "Confirm refund record", exact: true })
      .click();
    expect(writes).toHaveLength(1);
    await dialog.getByRole("checkbox").check();
    await page.screenshot({
      path: `reports/billing-revenue-ui/10-modal-refund-${width}.png`,
      fullPage: true,
    });
    await dialog
      .getByRole("button", { name: "Confirm refund record", exact: true })
      .click();
    await expect(dialog).not.toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[1]!.body.refundReference).toBe("BANK-REFUND-001");
    await page
      .getByRole("button", { name: "View details", exact: true })
      .click();
    await expect(
      dialog.getByText("Bank refund recorded", { exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Confirm credit", exact: true }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  });
}
