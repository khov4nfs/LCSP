import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import {
  BILLING_ADMIN_PAYMENT_FILTERS,
  BILLING_ADMIN_ATTENTION_STATUSES,
} from "@lcsp/contracts/billing";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";
for (const width of [1440, 390]) {
  test(`filters, twenty-row pagination and browser history agree at ${width}px`, async ({
    page,
  }) => {
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
    await page.setViewportSize({ width, height: 1000 });
    const fixture = JSON.parse(
      await readFile(
        new URL(
          "../../../apps/web/src/public/assets/mocks/admin-billing-workbench.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const requests: URL[] = [];
    await page.route("**/api/admin/billing**", (route) => {
      expect(route.request().method()).toBe("GET");
      const url = new URL(route.request().url());
      requests.push(url);
      const search = url.searchParams.get("search")?.toLowerCase() ?? "";
      const status = url.searchParams.get("status");
      let items = fixture.items.filter(
        (row: {
          account: { email: string; displayName: string };
          order: { paymentCode: string };
        }) =>
          `${row.account.email} ${row.account.displayName} ${row.order.paymentCode}`
            .toLowerCase()
            .includes(search),
      );
      if (status === BILLING_ADMIN_PAYMENT_FILTERS.needsAttention)
        items = items.filter((row: { reconciliationStatus: string }) =>
          BILLING_ADMIN_ATTENTION_STATUSES.some(
            (value) => value === row.reconciliationStatus,
          ),
        );
      if (url.pathname.endsWith("/export"))
        return route.fulfill({
          json: { ok: true, data: { period: fixture.period, items } },
        });
      const selectedPage = Number(url.searchParams.get("page") ?? 1);
      const pageSize = Number(url.searchParams.get("pageSize") ?? 20);
      return route.fulfill({
        json: {
          ok: true,
          data: {
            ...fixture,
            page: selectedPage,
            pageSize,
            totalCount: items.length,
            items: items.slice(
              (selectedPage - 1) * pageSize,
              selectedPage * pageSize,
            ),
          },
        },
      });
    });
    await page.goto("/admin/billing?view=TRANSACTIONS");
    const rows = page.locator(
      width >= 1280 ? "tbody tr" : "[data-payment-card]",
    );
    await expect(rows).toHaveCount(20);
    expect(requests.at(-1)?.searchParams.get("pageSize")).toBe("20");
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(rows).toHaveCount(5);
    await expect(page).toHaveURL(/page=2/);
    await page.reload();
    await expect(rows).toHaveCount(5);
    await page.goBack();
    await expect(rows).toHaveCount(20);
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    const dialog = page.getByRole("dialog");
    // Filters must share a common control height despite the SelectTrigger size variant.
    // Computed CSS is stable while the popup scales during its opening animation.
    await expect(dialog.getByLabel("Customer or payment reference")).toHaveCSS(
      "height",
      "40px",
    );
    await expect(dialog.getByRole("combobox").first()).toHaveCSS(
      "height",
      "40px",
    );
    await dialog
      .getByLabel("Customer or payment reference")
      .fill("demo-25@lcsp.local");
    await page.keyboard.press("Escape");
    await expect(rows).toHaveCount(20);
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await dialog
      .getByLabel("Customer or payment reference")
      .fill("demo-25@lcsp.local");
    await dialog
      .getByRole("button", { name: "Apply filters", exact: true })
      .click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("DEMO-WB-025");
    await expect(page).toHaveURL(/search=demo-25/);
    await expect(
      page.getByRole("button", { name: "Next", exact: true }),
    ).toHaveCount(0);
    await page.reload();
    await expect(rows).toHaveCount(1);
    await page.goBack();
    await expect(rows).toHaveCount(20);
    await page.goForward();
    await expect(rows).toHaveCount(1);
    const download = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Export report", exact: true })
      .click();
    const path = await (await download).path();
    const csv = await readFile(path!, "utf8");
    expect(csv).toContain("DEMO-WB-025");
    expect(csv).not.toContain("DEMO-WB-001");
    await page
      .getByRole("button", { name: "Clear filters", exact: true })
      .click();
    await expect(rows).toHaveCount(20);
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(rows).toHaveCount(20);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
}

test("Vietnamese transaction headers and long identities remain bounded", async ({
  page,
}) => {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page
    .context()
    .addCookies([
      { name: "lcsp_locale", value: "vi", url: "http://127.0.0.1:3100" },
    ]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const fixture = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/admin-billing-workbench.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  fixture.items = fixture.items.slice(0, 20);
  fixture.items[0].account.displayName =
    "Demo · " + "Tên khách hàng dài ".repeat(20);
  await page.route("**/api/admin/billing?**", (route) =>
    route.fulfill({ json: { ok: true, data: fixture } }),
  );
  await page.goto("/admin/billing?view=TRANSACTIONS&period=invalid&page=-1");
  await expect(page).not.toHaveURL(/period=invalid|page=-1/);
  await expect(page.locator("tbody tr")).toHaveCount(20);
  expect(
    await page
      .locator("thead th")
      .evaluateAll((nodes) =>
        nodes.every((node) => node.scrollWidth <= node.clientWidth),
      ),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page
    .locator("tbody tr")
    .first()
    .getByRole("button", { name: "Xem chi tiết", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("heading", { name: "Chi tiết thanh toán", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
