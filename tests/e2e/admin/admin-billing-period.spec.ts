import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import {
  BILLING_ADMIN_PERIODS,
  BILLING_ADMIN_PAYMENT_FILTERS,
  BILLING_ADMIN_GATEWAYS,
  BILLING_ADMIN_ATTENTION_STATUSES,
} from "@lcsp/contracts/billing";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

for (const width of [1440, 390]) {
  test(`billing period, VND chart and attention export agree at ${width}px`, async ({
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
    const requests: URL[] = [];
    const errors: string[] = [];
    let empty = false;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/admin/billing**", async (route) => {
      const url = new URL(route.request().url());
      requests.push(url);
      expect(route.request().method()).toBe("GET");
      const period = url.searchParams.get("period")!;
      const days =
        period === BILLING_ADMIN_PERIODS.d90
          ? 90
          : period === BILLING_ADMIN_PERIODS.d30
            ? 30
            : period === BILLING_ADMIN_PERIODS.d7
              ? 7
              : 6;
      const items =
        url.searchParams.get("status") ===
        BILLING_ADMIN_PAYMENT_FILTERS.needsAttention
          ? fixture.items.filter((row: { reconciliationStatus: string }) =>
              BILLING_ADMIN_ATTENTION_STATUSES.some(
                (status) => status === row.reconciliationStatus,
              ),
            )
          : fixture.items;
      if (url.pathname.endsWith("/export"))
        return route.fulfill({ json: { ok: true, data: { period, items } } });
      const end = new Date("2026-12-06T12:00:00Z");
      const start = new Date(Date.UTC(2026, 11, 6 - days + 1));
      const trend = Array.from({ length: days }, (_, index) => {
        const day = new Date(start);
        day.setUTCDate(day.getUTCDate() + index);
        return {
          day: day.toISOString().slice(0, 10),
          amountVnd: !empty && index === days - 1 ? "100000" : "0",
        };
      });
      return route.fulfill({
        json: {
          ok: true,
          data: {
            ...fixture,
            period,
            periodFrom: start.toISOString(),
            periodTo: end.toISOString(),
            items,
            totalCount: items.length,
            summary: {
              ...fixture.summary,
              settledTopUpVnd: empty ? "0" : "100000",
              settledTopUpTrend: trend,
            },
          },
        },
      });
    });
    await page.goto("/admin/billing");
    await expect(page.locator("[data-billing-bar]")).toHaveCount(6);
    await expect(page.getByText("2026-12-01 — 2026-12-06 · UTC")).toBeVisible();
    await page
      .getByRole("combobox", { name: "Select billing reporting period" })
      .click();
    await page
      .getByRole("option", { name: "Last 90 days", exact: true })
      .click();
    // Ninety daily values remain represented in thirteen complete/partial weekly buckets.
    await expect(page.locator("[data-billing-bar]")).toHaveCount(13);
    const last = page
      .locator('[data-component="AdminBillingTrendCard"] button')
      .last();
    await last.hover();
    await expect(page.locator('[data-slot="tooltip-content"]')).toContainText(
      "100,000",
    );
    expect(
      await page
        .locator("[data-billing-bar]")
        .evaluateAll((nodes) =>
          nodes.every(
            (node) => parseFloat((node as HTMLElement).style.height) <= 100,
          ),
        ),
    ).toBe(true);
    await page
      .getByRole("button", { name: "View payments needing attention" })
      .click();
    await expect
      .poll(() => requests.at(-1)?.searchParams.get("status"))
      .toBe(BILLING_ADMIN_PAYMENT_FILTERS.needsAttention);
    expect(requests.at(-1)?.searchParams.get("gateway")).toBe(
      BILLING_ADMIN_GATEWAYS.all,
    );
    await expect(
      page.locator(width >= 1280 ? "tbody tr" : "[data-payment-card]"),
    ).toHaveCount(2);
    const download = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Export report", exact: true })
      .click();
    const path = await (await download).path();
    expect(path).not.toBeNull();
    const csv = await readFile(path!, "utf8");
    expect(csv).toContain("DEMO-LCSP-1");
    expect(csv).not.toContain("DEMO-LCSP-0");
    empty = true;
    await page.reload();
    await page.getByRole("tab", { name: "Overview", exact: true }).click();
    await expect(
      page.getByText("No settled top-ups in this period.", { exact: true }),
    ).toBeVisible();
    await expect(page.locator("[data-billing-bar]")).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  });
}
