import { expect, test } from "@playwright/test";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

test.describe("Prepaid billing customer lifecycle", () => {
  test("creates an owner-scoped order and credits its wallet exactly once", async ({
    page,
  }) => {
    // The first wallet read may compile the Settings and BFF routes on a cold dev server.
    test.setTimeout(60_000);
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.customer);
    const reset = await page.request.post(
      "http://127.0.0.1:3102/__test__/reset",
      {
        headers: { authorization: `Bearer ${BILLING_E2E_TOKENS.customer}` },
      },
    );
    expect(reset.ok()).toBe(true);
    // Serve a deterministic image for the fixture's QR URL without calling a payment provider.
    const qrUrl = "https://payments.example.test/qr/LCSP-E2E-1";
    await page.route(qrUrl, (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="176" height="176"><rect width="176" height="176" fill="black"/></svg>',
      }),
    );
    await page.goto("/workspace/settings?section=billing");

    const balance = page
      .locator('[aria-labelledby="billing-balance-heading"] p')
      .first();
    await expect(balance).toHaveText("0 VND", { timeout: 20_000 });

    const idempotencyKeys: string[] = [];
    page.on("request", (requestEvent) => {
      if (
        requestEvent.method() === "POST" &&
        requestEvent.url().endsWith("/api/billing/orders")
      ) {
        const key = requestEvent.headers()["idempotency-key"];
        if (key) idempotencyKeys.push(key);
      }
    });

    await page.locator("#billing-amount-vnd").fill("10000");
    const quote = page.locator('[data-component="TopUpEstimate"]');
    await expect(quote).toContainText("You pay");
    await expect(quote).toContainText("Credits received");
    await page.locator('form button[type="submit"]').click();
    await expect(
      page.getByText("LCSP-E2E-1", { exact: true }).first(),
    ).toBeVisible();
    expect(idempotencyKeys).toHaveLength(1);

    // An unresolved order appears before the new top-up controls and can be resumed from history.
    const billing = page.locator('[data-component="BillingSettingsPanel"]');
    const payment = billing.locator('[data-component="PaymentOrderCard"]');
    await expect(payment).toContainText("10,000 VND");
    const qr = payment.getByRole("img", { name: "Bank transfer QR code" });
    await expect(qr).toHaveAttribute("src", qrUrl);
    await expect(qr).toHaveJSProperty("naturalWidth", 176);
    await expect(
      payment.getByRole("button", { name: "Copy reference" }),
    ).toBeVisible();
    expect(
      await payment.evaluate((element) =>
        Boolean(
          element.compareDocumentPosition(
            document.querySelector('[data-component="TopUpForm"]')!,
          ) & Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      ),
    ).toBe(true);
    await billing.getByRole("button", { name: "Continue payment" }).click();
    await expect(payment.locator("..")).toBeFocused();
    expect(idempotencyKeys).toHaveLength(1);
    await billing.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({
      path: test.info().outputPath("billing-desktop.png"),
    });

    // Keep the image and manual-transfer details inside the payment card on narrow screens.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(qr).toBeVisible();
    expect(
      await payment.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath("billing-qr-mobile.png"),
    });
    await page.setViewportSize({ width: 1440, height: 900 });

    const replayBody = await page.evaluate(async (idempotencyKey) => {
      const response = await fetch("/api/billing/orders", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({ amount_vnd: "10000" }),
      });
      return response.json();
    }, idempotencyKeys[0]!);
    expect(replayBody.data.id).toBe("billing-order-e2e-1");

    const settlement = await page.request.post(
      "http://127.0.0.1:3102/__test__/settle",
      {
        headers: { authorization: `Bearer ${BILLING_E2E_TOKENS.customer}` },
        data: { orderId: replayBody.data.id },
      },
    );
    expect(settlement.ok()).toBe(true);

    await expect(balance).toHaveText(/10[.,]000 VND/, { timeout: 15_000 });
    await expect(
      page.getByText(/^(Credited|Đã ghi có)$/, { exact: true }).first(),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(qr).toHaveCount(0);

    const repeatedSettlement = await page.request.post(
      "http://127.0.0.1:3102/__test__/settle",
      {
        headers: { authorization: `Bearer ${BILLING_E2E_TOKENS.customer}` },
        data: { orderId: replayBody.data.id },
      },
    );
    expect(repeatedSettlement.ok()).toBe(true);
    await page.reload();
    await expect(
      page.locator('[aria-labelledby="billing-balance-heading"] p').first(),
    ).toHaveText(/10[.,]000 VND/);
    await expect(
      page.locator("tbody tr").filter({ hasText: "LCSP-E2E-1" }),
    ).toHaveCount(1);

    // Vietnamese history has localized amounts and a disclosed reference without a horizontal table.
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .context()
      .addCookies([
        {
          name: "lcsp_locale",
          value: "vi",
          url: "http://127.0.0.1:3100",
          sameSite: "Lax",
        },
      ]);
    await page.reload();
    const history = billing.getByRole("region", { name: "Lịch sử nạp tiền" });
    await expect(history.getByRole("table")).toHaveCount(0);
    const transaction = history.getByRole("listitem");
    await expect(transaction).toContainText("10.000 VND");
    await expect(transaction).toContainText("Đã ghi có");
    await transaction.getByText("Mã thanh toán", { exact: true }).click();
    await expect(
      transaction.getByText("LCSP-E2E-1", { exact: true }),
    ).toBeVisible();
    expect(
      await billing.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath("billing-mobile.png"),
    });
  });
});
