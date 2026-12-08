import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { MODEL_PRICING_SCOPES } from "@lcsp/contracts/billing";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

const consoleErrors = new WeakMap<Page, string[]>();
const pageErrors = new WeakMap<Page, string[]>();
const mutatingPricingRequests = new WeakMap<Page, string[]>();
const expectedPricingWrites = new WeakMap<Page, number>();
const expectedPricingWritePaths = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const cErrors: string[] = [];
  const pErrors: string[] = [];
  const mRequests: string[] = [];
  consoleErrors.set(page, cErrors);
  pageErrors.set(page, pErrors);
  mutatingPricingRequests.set(page, mRequests);

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      cErrors.push(msg.text());
    }
  });
  page.on("pageerror", (error) => {
    pErrors.push(error.message);
  });
  page.on("request", (request) => {
    if (
      request.url().includes("/api/admin/billing/model-pricing") &&
      request.method() !== "GET"
    ) {
      mRequests.push(`${request.method()} ${request.url()}`);
    }
  });

  // Hide Next.js dev overlay portal so pointer/reflow assertions match production.
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "nextjs-portal { display: none !important; }";
      document.head.append(style);
    });
  });
});

test.afterEach(async ({ page }) => {
  expect(pageErrors.get(page)).toEqual([]);
  const writes = mutatingPricingRequests.get(page) ?? [];
  if (expectedPricingWritePaths.has(page)) {
    expect(writes).toEqual(expectedPricingWritePaths.get(page));
    return;
  }
  expect(writes).toHaveLength(expectedPricingWrites.get(page) ?? 0);
  for (const write of writes)
    expect(write).toBe(
      "POST http://127.0.0.1:3100/api/admin/billing/model-pricing/snapshots",
    );
});

test.describe("Admin Model Pricing read-only workbench (WP8 Phase B2)", () => {
  test("ADMIN desktop loads /admin/pricing via sidebar with precedence, posture, dialog, filters, and zero mutations", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);

    await page.goto("/admin/billing");
    const pricingResponsePromise = page.waitForResponse(
      (res) =>
        res.url().includes("/api/admin/billing/model-pricing") &&
        res.request().method() === "GET",
    );

    const sidebarLink = page.locator('nav a[href="/admin/pricing"]');
    await expect(sidebarLink).toBeVisible();
    await sidebarLink.click();

    await expect(page).toHaveURL(/\/admin\/pricing$/);
    await expect(sidebarLink).toHaveAttribute("aria-current", "page");

    const pricingResponse = await pricingResponsePromise;
    expect(pricingResponse.status()).toBe(200);

    const pricingPage = page.getByTestId("admin-pricing-page");
    await expect(pricingPage).toBeVisible();

    // Posture banner: localized debit mode + Read-only notice without DB UTC clock line
    const debitBadge = page.getByTestId("pricing-debit-mode-badge");
    await expect(debitBadge).toContainText(/Live wallet deduction disabled/);
    await expect(pricingPage).toContainText("Immutable price history");
    await expect(page.getByTestId("pricing-db-utc-now")).toHaveCount(0);

    // Coverage precedence table: version-only badge (v2 -> v1 -> v1) -> Coverage gap
    const coverageTable = page.getByTestId("admin-pricing-coverage-table");
    await expect(coverageTable).toBeVisible();
    const coverageRows = coverageTable.locator("tbody tr");
    await expect(coverageRows).toHaveCount(4);
    await expect(coverageRows.nth(0)).toContainText("v2");
    await expect(coverageRows.nth(0)).toContainText("claude-sonnet-4-6");
    await expect(coverageRows.nth(1)).toContainText("v1");
    await expect(coverageRows.nth(1)).toContainText("claude-opus-4-1");
    await expect(coverageRows.nth(2)).toContainText("v1");
    await expect(coverageRows.nth(2)).toContainText("claude-haiku-4-5");
    await expect(coverageRows.nth(3)).toContainText("Coverage gap");
    await expect(coverageRows.nth(3)).toContainText("gpt-4o-mini");

    // Each dataset is now selected explicitly; hidden tab panels are not missing data.
    await page.getByRole("tab", { name: "Price history", exact: true }).click();
    // Versioned assignments (ACTIVE, SCHEDULED, SUPERSEDED)
    const assignmentsTable = page.getByTestId("admin-pricing-history-table");
    await expect(assignmentsTable).toBeVisible();
    await expect(assignmentsTable).toContainText("Active");
    await expect(assignmentsTable).toContainText("Scheduled");
    await expect(assignmentsTable).toContainText("Superseded");

    // Drafts (non-authoritative) & immutable snapshots & allowlist
    const draftsTable = page.getByTestId("admin-pricing-drafts-table");
    // Legacy draft payloads must not restore the retired UI surface.
    await expect(draftsTable).toHaveCount(0);
    await page.getByRole("tab", { name: "Price history", exact: true }).click();
    const snapshotsTable = page.getByTestId("admin-pricing-history-table");
    await expect(snapshotsTable).toBeVisible();
    await expect(snapshotsTable).toContainText("claude-sonnet-4-6");
    // Inspect Immutable Snapshot Dialog + Escape
    await snapshotsTable
      .locator('button[data-pricing-inspect="ASSIGNMENT"]')
      .first()
      .click();
    const snapshotDialog = page.getByRole("dialog");
    await expect(snapshotDialog).toBeVisible();
    await expect(snapshotDialog).toContainText("pub-claude-sonnet-4-6-v3");
    await page.keyboard.press("Escape");
    await expect(snapshotDialog).toHaveCount(0);

    await page
      .getByRole("tab", { name: "Current prices", exact: true })
      .click();
    await page.getByTestId("pricing-toggle-filters").click();
    // Filter to scope=PROVIDER_DEFAULT + Apply -> 200 & scoped row
    const filterForm = page.getByTestId("admin-pricing-filters-form");
    const scopedFilterResponse = page.waitForResponse(
      (res) =>
        res.url().includes("/api/admin/billing/model-pricing") &&
        res.url().includes(`scope=${MODEL_PRICING_SCOPES.providerDefault}`),
    );
    await filterForm
      .getByLabel("Scope")
      .selectOption(MODEL_PRICING_SCOPES.providerDefault);
    await filterForm.getByRole("button", { name: "Apply filters" }).click();
    expect((await scopedFilterResponse).status()).toBe(200);
    await expect(coverageRows).toHaveCount(1);
    await expect(coverageRows.nth(0)).toContainText("claude-opus-4-1");

    // Search an absent model -> filter-empty + Reset filters
    await page.getByTestId("pricing-toggle-filters").click();
    await filterForm.getByLabel("Resolved model").fill("nonexistent-model");
    await filterForm.getByRole("button", { name: "Apply filters" }).click();
    await expect(
      page.getByTestId("admin-pricing-coverage-filter-empty"),
    ).toBeVisible();
    await page
      .getByTestId("admin-pricing-coverage-filter-empty")
      .getByRole("button", { name: "Reset filters" })
      .click();
    await expect(coverageRows).toHaveCount(4);

    // Zero horizontal document overflow and MAIN-only scroll surface
    const layoutMetrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      scrollSurfaces: [...document.querySelectorAll("[data-admin-shell] *")]
        .filter((element) => {
          const el = element as HTMLElement;
          return (
            /auto|scroll/.test(getComputedStyle(el).overflowY) &&
            el.scrollHeight > el.clientHeight
          );
        })
        .map((element) => element.tagName),
    }));
    expect(layoutMetrics.scrollWidth).toBeLessThanOrEqual(
      layoutMetrics.innerWidth,
    );
    // A compact result may need no scrolling; any vertical page scroll still belongs only to MAIN.
    expect(layoutMetrics.scrollSurfaces.length).toBeLessThanOrEqual(1);
    expect(layoutMetrics.scrollSurfaces.every((tag) => tag === "MAIN")).toBe(
      true,
    );
    expect(consoleErrors.get(page)).toEqual([]);
  });

  test("ADMIN mobile (390x844) and narrow 320px reflow keep zero horizontal page overflow and focusable table regions", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);

    await page.goto("/admin/pricing");
    await expect(page.getByTestId("admin-pricing-page")).toBeVisible();
    await expect(page.getByTestId("pricing-mobile-models")).toBeVisible();
    await expect(
      page.getByTestId("pricing-mobile-models").locator("article"),
    ).toHaveCount(4);

    const mobileOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(mobileOverflow.scrollWidth).toBeLessThanOrEqual(
      mobileOverflow.innerWidth,
    );

    const scrollRegions = page.locator(
      '[data-testid="admin-pricing-page"] [role="region"][tabindex="0"]',
    );
    // Non-coverage tabs retain focusable table regions; coverage uses mobile cards.
    for (const name of ["Price history"]) {
      await page.getByRole("tab", { name, exact: true }).click();
      const visibleRegion = scrollRegions.filter({ visible: true });
      await expect(visibleRegion).toHaveCount(0);
      const inspect = page
        .locator("article button[data-pricing-inspect]:visible")
        .first();
      await inspect.focus();
      await expect(inspect).toBeFocused();
    }

    await page.setViewportSize({ width: 320, height: 640 });
    const reflowOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(reflowOverflow.scrollWidth).toBeLessThanOrEqual(
      reflowOverflow.innerWidth,
    );
    expect(consoleErrors.get(page)).toEqual([]);
  });

  test("CUSTOMER redirects to /workspace and adminError renders 503 alert with zero fabricated pricing data", async ({
    page,
  }) => {
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.customer);
    await page.goto("/admin/pricing");
    await expect(page).toHaveURL(/\/workspace$/);

    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.adminError);
    await page.goto("/admin/pricing");

    const errorAlert = page.getByTestId("admin-pricing-error");
    await expect(errorAlert).toBeVisible();
    await expect(errorAlert).toHaveAttribute("role", "alert");
    await expect(
      errorAlert.getByRole("button", { name: "Retry" }),
    ).toBeVisible();
    await expect(page.getByText(/3,000,000/)).toHaveCount(0);
    await expect(page.getByText("claude-sonnet-4-6")).toHaveCount(0);
  });
});

// Use a safe configuration asset so real Chromium verifies row context without provider or database writes.
test("row price actions prefill exact rates, scope replacement options and close accessibly", async ({
  page,
}) => {
  const configuration = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/admin-ai-configuration-pricing.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await page.route("**/api/admin/ai-configuration", (route) =>
    route.fulfill({ json: { ok: true, data: configuration } }),
  );
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  const table = page.getByTestId("admin-pricing-coverage-table");
  const pricedRow = table
    .locator("tbody tr")
    .filter({ hasText: "claude-sonnet-4-6" });
  await pricedRow
    .getByRole("button", { name: "Change price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Test model");
  await expect(dialog.getByLabel("Input price", { exact: true })).toHaveValue(
    "3",
  );
  await expect(dialog.getByLabel("Output price", { exact: true })).toHaveValue(
    "15",
  );
  await expect(
    dialog.getByLabel("Cache read price", { exact: false }),
  ).toHaveValue("0.3");
  const replacement = dialog.getByRole("combobox", {
    name: "Existing price period to replace",
    exact: true,
  });
  await expect(replacement).toHaveValue("asg_pricing_exact_active");
  const replacementIds = await replacement
    .locator("option")
    .evaluateAll((options) =>
      options
        .map((option) => (option as HTMLOptionElement).value)
        .filter(Boolean),
    );
  expect(replacementIds).toEqual([
    "asg_pricing_exact_active",
    "asg_pricing_exact_scheduled",
  ]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await table
    .locator("tbody tr")
    .filter({ hasText: "gpt-4o-mini" })
    .getByRole("button", { name: "Add price", exact: true })
    .click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Test mini model");
  await expect(dialog.getByLabel("Input price", { exact: true })).toHaveValue(
    "",
  );
  await expect(
    dialog
      .getByRole("combobox", {
        name: "Existing price period to replace",
        exact: true,
      })
      .locator("option"),
  ).toHaveCount(1);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

// Validate the actual form affordances in Chromium, without saving any price.
test("price form groups rates and exposes local field errors and scheduling", async ({
  page,
}, testInfo) => {
  const configuration = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/admin-ai-configuration-pricing.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await page.route("**/api/admin/ai-configuration", (route) =>
    route.fulfill({ json: { ok: true, data: configuration } }),
  );
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page
    .getByTestId("admin-pricing-coverage-table")
    .locator("tbody tr")
    .filter({ hasText: "claude-sonnet-4-6" })
    .getByRole("button", { name: "Change price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("group", { name: "Token prices", exact: true }),
  ).toBeVisible();
  await expect(dialog).toContainText("credits / 1M tokens");
  await dialog.getByText("Current token policies", { exact: true }).click();
  await expect(dialog).toContainText("Cache write · 1 hour");
  await expect(dialog).toContainText("6");
  await dialog.getByLabel("Input price", { exact: true }).fill("-1");
  await dialog
    .getByLabel("Reason", { exact: true })
    .fill("Check field validation");
  await dialog
    .getByRole("button", { name: "Apply price", exact: true })
    .click();
  await expect(
    dialog.getByLabel("Input price", { exact: true }),
  ).toHaveAttribute("aria-invalid", "true");
  await expect(
    dialog.getByText(
      "Enter a non-negative number with up to 6 decimal places.",
      { exact: true },
    ),
  ).toBeVisible();
  await dialog.getByLabel("Input price", { exact: true }).fill("3");
  await dialog
    .getByRole("checkbox", {
      name: "Apply immediately (database time)",
      exact: true,
    })
    .uncheck();
  await expect(
    dialog.getByLabel("Effective from (local time)", { exact: true }),
  ).toBeEnabled();
  await expect(dialog.getByTestId("pricing-local-timezone")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("pricing-form-desktop.png"),
  });
  const timeBox = await dialog
    .getByLabel("Effective from (local time)", { exact: true })
    .boundingBox();
  const replacementBox = await dialog
    .getByRole("combobox", {
      name: "Existing price period to replace",
      exact: true,
    })
    .boundingBox();
  expect(timeBox).not.toBeNull();
  expect(replacementBox).not.toBeNull();
  expect(Math.abs(timeBox!.y - replacementBox!.y)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("pricing-form-mobile.png"),
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

// Every price write is intercepted so failure/retry checks never touch a database.
test("price save compares changes, retains failed input and prevents duplicate pending saves", async ({
  page,
}) => {
  const assets = new URL(
    "../../../apps/web/src/public/assets/mocks/",
    import.meta.url,
  );
  const config = JSON.parse(
    await readFile(
      new URL("admin-ai-configuration-pricing.json", assets),
      "utf8",
    ),
  );
  const fixtures = JSON.parse(
    await readFile(new URL("admin-model-price-save.json", assets), "utf8"),
  );
  await page.route("**/api/admin/ai-configuration", (route) =>
    route.fulfill({ json: { ok: true, data: config } }),
  );
  let acknowledged = false;
  await page.route("**/api/admin/billing/model-pricing", (route) =>
    acknowledged
      ? route.fulfill({ json: { ok: true, data: fixtures.updatedOverview } })
      : route.continue(),
  );
  const bodies: Record<string, unknown>[] = [];
  let releaseSave!: () => void;
  const saveGate = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route(
    "**/api/admin/billing/model-pricing/snapshots",
    async (route) => {
      bodies.push(route.request().postDataJSON());
      if (bodies.length < 3)
        return route.fulfill({ status: 409, json: fixtures.errors.overlap });
      await saveGate;
      acknowledged = true;
      return route.fulfill({ json: { ok: true, data: fixtures.saved } });
    },
  );
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page
    .getByTestId("admin-pricing-coverage-table")
    .locator("tbody tr")
    .filter({ hasText: "claude-sonnet-4-6" })
    .getByRole("button", { name: "Change price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Input price", { exact: true }).fill("4");
  await dialog.getByLabel("Reason", { exact: true }).fill("Update model rate");
  const apply = dialog.getByRole("button", {
    name: "Apply price",
    exact: true,
  });
  await expect(dialog.getByTestId("pricing-price-comparison")).toHaveCount(0);
  await apply.click();
  const comparison = dialog.getByTestId("pricing-price-comparison");
  await expect(comparison).toContainText("Current");
  await expect(comparison).toContainText("New");
  await expect(comparison).toContainText("4");
  expectedPricingWrites.set(page, 1);
  await dialog
    .getByRole("button", { name: "Confirm update", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText("overlaps");
  await expect(dialog.getByLabel("Input price", { exact: true })).toHaveValue(
    "4",
  );
  expectedPricingWrites.set(page, 2);
  await apply.click();
  await dialog
    .getByRole("button", { name: "Confirm update", exact: true })
    .click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[0].idempotencyKey).toBe(bodies[1].idempotencyKey);
  await expect(dialog.getByRole("alert")).toContainText("overlaps");
  await dialog.getByLabel("Input price", { exact: true }).fill("5");
  expectedPricingWrites.set(page, 3);
  await apply.click();
  await dialog
    .getByRole("button", { name: "Confirm update", exact: true })
    .click();
  await expect.poll(() => bodies.length).toBe(3);
  await expect(
    dialog.getByRole("button", { name: "Saving", exact: false }),
  ).toBeDisabled();
  expect(bodies[2].idempotencyKey).not.toBe(bodies[1].idempotencyKey);
  await expect(
    dialog.getByRole("button", { name: "Back to editing", exact: true }),
  ).toBeDisabled();
  await dialog
    .getByRole("button", { name: "Saving", exact: false })
    .evaluate((button) => (button as HTMLButtonElement).click());
  expect(bodies).toHaveLength(3);
  releaseSave();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("pricing-save-notice")).toContainText(
    "Price applied",
  );
  await expect(
    page
      .getByTestId("admin-pricing-coverage-table")
      .locator("tbody tr")
      .filter({ hasText: "claude-sonnet-4-6" })
      .locator("td")
      .nth(1),
  ).toContainText("5");
  await page.getByTestId("open-model-price-form").click();
  await expect(
    page.getByRole("dialog").getByText("Price applied", { exact: true }),
  ).toHaveCount(0);
});

// Exercise the remaining save outcomes through explicit problem envelopes and an acknowledged scheduled assignment.
test("scheduled price preserves input across connection, stale and interval errors", async ({
  page,
}) => {
  const assets = new URL(
    "../../../apps/web/src/public/assets/mocks/",
    import.meta.url,
  );
  const config = JSON.parse(
    await readFile(
      new URL("admin-ai-configuration-pricing.json", assets),
      "utf8",
    ),
  );
  const fixtures = JSON.parse(
    await readFile(new URL("admin-model-price-save.json", assets), "utf8"),
  );
  await page.route("**/api/admin/ai-configuration", (route) =>
    route.fulfill({ json: { ok: true, data: config } }),
  );
  let attempts = 0;
  const failures = [
    fixtures.errors.unavailable,
    fixtures.errors.stale,
    fixtures.errors.interval,
  ];
  await page.route("**/api/admin/billing/model-pricing/snapshots", (route) => {
    const failure = failures[attempts++];
    return route.fulfill(
      failure
        ? { status: failure.problem.status, json: failure }
        : { json: { ok: true, data: fixtures.scheduled } },
    );
  });
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page
    .getByTestId("admin-pricing-coverage-table")
    .locator("tbody tr")
    .filter({ hasText: "claude-sonnet-4-6" })
    .getByRole("button", { name: "Change price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Reason", { exact: true })
    .fill("Schedule model rate");
  await dialog
    .getByRole("checkbox", {
      name: "Apply immediately (database time)",
      exact: true,
    })
    .uncheck();
  await dialog
    .getByLabel("Effective from (local time)", { exact: true })
    .fill("2030-01-02T10:00");
  const save = dialog.getByRole("button", {
    name: "Schedule price",
    exact: true,
  });
  for (const [index, message] of [
    "Unable to confirm",
    "no longer replaceable",
    "effective time is invalid",
  ].entries()) {
    expectedPricingWrites.set(page, index + 1);
    await save.click();
    await dialog
      .getByRole("button", { name: "Confirm schedule", exact: true })
      .click();
    await expect(dialog.getByRole("alert")).toContainText(message);
    await expect(dialog.getByLabel("Reason", { exact: true })).toHaveValue(
      "Schedule model rate",
    );
    await expect(
      dialog.getByLabel("Effective from (local time)", { exact: true }),
    ).toHaveValue("2030-01-02T10:00");
  }
  expectedPricingWrites.set(page, 4);
  await save.click();
  await dialog
    .getByRole("button", { name: "Confirm schedule", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("pricing-save-notice")).toContainText(
    "Price scheduled for",
  );
  await expect(page.getByTestId("pricing-save-notice")).toContainText("2030");
});

// UI navigation must survive a reload and filters must not displace the table beneath them.
test("pricing uses two persistent tabs and modal filters without single-page navigation", async ({
  page,
}, testInfo) => {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.getByRole("tab", { name: "Price history", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("tab", { name: "Price history", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Current prices", exact: true }).click();
  const table = page.getByTestId("admin-pricing-coverage-table");
  const before = await table.boundingBox();
  await page.getByTestId("pricing-toggle-filters").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const after = await table.boundingBox();
  expect(after?.y).toBe(before?.y);
  await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("pricing-filter-desktop.png"),
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("pricing-filter-mobile.png"),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog
    .getByRole("combobox", { name: "Provider", exact: true })
    .selectOption("anthropic");
  await dialog
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(page.getByTestId("pricing-active-filters")).toContainText(
    "anthropic",
  );
  await expect(
    page.getByRole("button", { name: "Next", exact: true }),
  ).toHaveCount(0);
  await page.getByTestId("pricing-toggle-filters").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Reset filters", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(4);
});

// The browser receives a larger read-only history asset; pagination must not hide access to later records.
test("pricing history paginates at 20 rows and resets pagination when changing tabs", async ({
  page,
}) => {
  const assets = new URL(
    "../../../apps/web/src/public/assets/mocks/",
    import.meta.url,
  );
  const overview = JSON.parse(
    await readFile(new URL("admin-model-pricing.json", assets), "utf8"),
  );
  overview.assignments = [];
  overview.snapshots = JSON.parse(
    await readFile(
      new URL("admin-pricing-snapshots-many.json", assets),
      "utf8",
    ),
  );
  await page.route("**/api/admin/billing/model-pricing", (route) =>
    route.fulfill({ json: { ok: true, data: overview } }),
  );
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page.getByRole("tab", { name: "Price history", exact: true }).click();
  const rows = page
    .getByTestId("admin-pricing-history-table")
    .locator("tbody tr");
  await expect(rows).toHaveCount(20);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Next", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(rows).toHaveCount(20);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("tab", { name: "Current prices", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Next", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "Price history", exact: true }).click();
  await expect(rows).toHaveCount(20);
  await expect(
    page.getByRole("button", { name: "Previous", exact: true }),
  ).toBeDisabled();
});

// Details prioritize operational facts while preserving exact technical evidence behind disclosure.
test("pricing details show credits and identity before collapsed technical evidence", async ({
  page,
}, testInfo) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "http://127.0.0.1:3100",
  });
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page
    .getByTestId("admin-pricing-coverage-table")
    .locator('button[data-pricing-inspect="COVERAGE"]')
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  const summary = dialog.getByTestId("pricing-detail-summary");
  await expect(summary).toContainText("claude-sonnet-4-6");
  await expect(summary).toContainText("Effective from");
  await expect(dialog.getByTestId("pricing-detail-rates")).toContainText(
    "credits / 1M tokens",
  );
  await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("pricing-details-desktop.png"),
  });
  const technical = dialog.getByTestId("pricing-detail-technical");
  await expect(technical).not.toHaveAttribute("open", "");
  await expect(
    dialog.getByText("asg_pricing_exact_active", { exact: true }),
  ).not.toBeVisible();
  await technical.locator("summary").click();
  await expect(
    dialog.getByText("asg_pricing_exact_active", { exact: true }),
  ).toBeVisible();
  await expect(technical).toContainText("3,000,000");
  await dialog.getByRole("button", { name: "Copy ID", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("snap_pricing_exact_v2");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("tab", { name: "Price history", exact: true }).click();
  await page
    .getByTestId("admin-pricing-history-table")
    .locator('button[data-pricing-inspect="ASSIGNMENT"]')
    .first()
    .click();
  await expect(dialog.getByTestId("pricing-detail-summary")).toContainText(
    "claude-sonnet-4-6",
  );
  await expect(
    dialog.getByText("pub-claude-sonnet-4-6-v3", { exact: true }),
  ).not.toBeVisible();
  await dialog
    .getByTestId("pricing-detail-technical")
    .locator("summary")
    .click();
  await expect(
    dialog.getByText("pub-claude-sonnet-4-6-v3", { exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("pricing-details-mobile.png"),
  });
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

// A delayed acknowledgement belongs to the submitted dialog, not another draft opened afterward.
test("a completed save cannot close a newer pricing dialog", async ({
  page,
}) => {
  const assets = new URL(
    "../../../apps/web/src/public/assets/mocks/",
    import.meta.url,
  );
  const config = JSON.parse(
    await readFile(
      new URL("admin-ai-configuration-pricing.json", assets),
      "utf8",
    ),
  );
  const fixture = JSON.parse(
    await readFile(new URL("admin-model-price-save.json", assets), "utf8"),
  );
  await page.route("**/api/admin/ai-configuration", (route) =>
    route.fulfill({ json: { ok: true, data: config } }),
  );
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let writes = 0;
  await page.route(
    "**/api/admin/billing/model-pricing/snapshots",
    async (route) => {
      writes++;
      await pending;
      await route.fulfill({ json: { ok: true, data: fixture.saved } });
    },
  );
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page
    .getByTestId("admin-pricing-coverage-table")
    .locator("tbody tr")
    .filter({ hasText: "claude-sonnet-4-6" })
    .getByRole("button", { name: "Change price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Reason", { exact: true })
    .fill("Save before reopening");
  expectedPricingWrites.set(page, 1);
  await dialog
    .getByRole("button", { name: "Apply price", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Confirm update", exact: true })
    .click();
  await expect.poll(() => writes).toBe(1);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByTestId("open-model-price-form").click();
  await expect(dialog).toBeVisible();
  const response = page.waitForResponse((res) =>
    res.url().includes("/model-pricing/snapshots"),
  );
  finish();
  await response;
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("pricing-save-notice")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
});

// Saving is a review step: no price command is sent until the administrator confirms the displayed draft.
test("price changes require explicit confirmation and back keeps edits without a write", async ({
  page,
}, testInfo) => {
  const assets = new URL(
    "../../../apps/web/src/public/assets/mocks/",
    import.meta.url,
  );
  const config = JSON.parse(
    await readFile(
      new URL("admin-ai-configuration-pricing.json", assets),
      "utf8",
    ),
  );
  const fixtures = JSON.parse(
    await readFile(new URL("admin-model-price-save.json", assets), "utf8"),
  );
  await page.route("**/api/admin/ai-configuration", (route) =>
    route.fulfill({ json: { ok: true, data: config } }),
  );
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/admin/billing/model-pricing/snapshots", (route) => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, data: fixtures.saved } });
  });
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page
    .getByTestId("admin-pricing-coverage-table")
    .locator("tbody tr")
    .filter({ hasText: "claude-sonnet-4-6" })
    .getByRole("button", { name: "Change price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("pricing-price-comparison")).toHaveCount(0);
  await dialog.getByLabel("Input price", { exact: true }).fill("5");
  await dialog
    .getByLabel("Reason", { exact: true })
    .fill("Confirm revised rate");
  await dialog
    .getByRole("button", { name: "Apply price", exact: true })
    .click();
  await expect(dialog.getByTestId("pricing-price-confirmation")).toBeVisible();
  await expect(dialog.getByTestId("pricing-price-comparison")).toContainText(
    "5",
  );
  await expect(
    dialog.getByRole("heading", { name: "Review price changes", exact: true }),
  ).toBeInViewport();
  await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("price-confirmation-desktop.png"),
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("price-confirmation-mobile.png"),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(writes).toHaveLength(0);
  await dialog
    .getByRole("button", { name: "Back to editing", exact: true })
    .click();
  await expect(dialog.getByLabel("Input price", { exact: true })).toHaveValue(
    "5",
  );
  await expect(dialog.getByLabel("Reason", { exact: true })).toHaveValue(
    "Confirm revised rate",
  );
  expect(writes).toHaveLength(0);
  await dialog
    .getByRole("button", { name: "Apply price", exact: true })
    .click();
  expectedPricingWrites.set(page, 1);
  await dialog
    .getByRole("button", { name: "Confirm update", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(writes[0].inputMicrocreditsPerMillion).toBe("5000000");
});

// Long model identities and audit text must remain inspectable without widening archive tables.
test("pricing archive tables fit desktop and use mobile records instead of horizontal overflow", async ({
  page,
}, testInfo) => {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page.getByRole("tab", { name: "Price history", exact: true }).click();
  const periods = page.getByTestId("admin-pricing-history-table");
  await expect(periods.getByRole("columnheader")).toHaveCount(6);
  await expect(periods).not.toContainText("EXACT_MODEL:anthropic:");
  await expect(periods).not.toContainText("snap_pricing_exact_v2");
  await expect(periods).toContainText("claude-sonnet-4-6");
  expect(
    await periods
      .locator("..")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await periods
    .locator('button[data-pricing-inspect="ASSIGNMENT"]')
    .first()
    .click();
  await expect(
    page.getByRole("dialog").getByTestId("pricing-detail-summary"),
  ).toContainText("claude-sonnet-4-6");
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Price history", exact: true }).click();
  const history = page.getByTestId("admin-pricing-history-table");
  await expect(history.getByRole("columnheader")).toHaveCount(6);
  await expect(history).not.toContainText("EXACT_MODEL:anthropic:");
  await expect(history).not.toContainText("admin_usr_01");
  await expect(history).not.toContainText("3,000,000");
  expect(
    await history
      .locator("..")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("history-desktop-wide.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(page.getByTestId("pricing-mobile-history")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("history-desktop.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(history).not.toBeVisible();
  await expect(page.getByTestId("pricing-mobile-history")).toBeVisible();
  await page.getByRole("tab", { name: "Price history", exact: true }).click();
  await expect(page.getByTestId("pricing-mobile-history")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("periods-mobile.png"),
    animations: "disabled",
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

// A retired period bookmark should open the merged history; past dates cannot reach review or POST.
test("history merges dates with rates and pricing refuses backdated form input", async ({
  page,
}) => {
  const config = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/admin-ai-configuration-pricing.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await page.route("**/api/admin/ai-configuration", (route) =>
    route.fulfill({ json: { ok: true, data: config } }),
  );
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing?pricingView=ASSIGNMENTS");
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(
    page.getByRole("tab", { name: "Price history", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/pricingView=SNAPSHOTS/);
  const history = page.getByTestId("admin-pricing-history-table");
  const active = history
    .locator("tbody tr")
    .filter({ hasText: "Active" })
    .filter({ hasText: "claude-sonnet-4-6" });
  await expect(active).toContainText("Nov 15, 2026");
  await expect(active.locator("td").nth(1)).toHaveText("3");
  await expect(active.locator("td").nth(2)).toHaveText("15");
  await page.getByRole("tab", { name: "Current prices", exact: true }).click();
  await page
    .getByTestId("admin-pricing-coverage-table")
    .locator("tbody tr")
    .filter({ hasText: "claude-sonnet-4-6" })
    .getByRole("button", { name: "Change price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Reason", { exact: true })
    .fill("Verify forward-only pricing");
  await dialog
    .getByRole("checkbox", {
      name: "Apply immediately (database time)",
      exact: true,
    })
    .uncheck();
  await dialog
    .getByLabel("Effective from (local time)", { exact: true })
    .fill("2000-01-01T10:00");
  await dialog
    .getByRole("button", { name: "Schedule price", exact: true })
    .click();
  await expect(
    dialog.getByLabel("Effective from (local time)", { exact: true }),
  ).toHaveAttribute("aria-invalid", "true");
  await expect(
    dialog.getByText("Choose a future date and time, or apply immediately.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(dialog.getByTestId("pricing-price-confirmation")).toHaveCount(0);
  await expect(dialog.locator('input[type="datetime-local"]')).toHaveCount(1);
});

// Opening and dismissing cancellation must not change pricing or send a request.
test("future prices offer explicit cancellation confirmation without deleting history", async ({
  page,
}, testInfo) => {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing?pricingView=SNAPSHOTS");
  const history = page.getByTestId("admin-pricing-history-table");
  const scheduled = history
    .locator("tbody tr")
    .filter({ hasText: "Scheduled" });
  await scheduled
    .getByRole("button", { name: "Cancel scheduled price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", {
      name: "Cancel scheduled price?",
      exact: true,
    }),
  ).toBeVisible();
  await expect(dialog).toContainText("claude-sonnet-4-6");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("cancel-mobile.png"),
    animations: "disabled",
  });
  await dialog
    .getByRole("button", { name: "Keep schedule", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(scheduled).toHaveCount(1);
});

// All cancellation POSTs are intercepted; only mock history/cache state is changed.
test("cancel confirmation retries safely and retains the cancelled history row", async ({
  page,
}, testInfo) => {
  const fixture = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/admin-pricing-cancel.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  let succeeded = false;
  const bodies: unknown[] = [];
  await page.route("**/api/admin/billing/model-pricing", (route) =>
    succeeded
      ? route.fulfill({ json: { ok: true, data: fixture.after } })
      : route.fallback(),
  );
  await page.route(
    "**/api/admin/billing/model-pricing/assignments/asg_pricing_exact_scheduled/cancel",
    (route) => {
      bodies.push(route.request().postDataJSON());
      if (bodies.length === 1)
        return route.fulfill({ status: 503, json: fixture.error });
      succeeded = true;
      return route.fulfill({ json: { ok: true, data: fixture.response } });
    },
  );
  expectedPricingWritePaths.set(
    page,
    Array(2).fill(
      "POST http://127.0.0.1:3100/api/admin/billing/model-pricing/assignments/asg_pricing_exact_scheduled/cancel",
    ),
  );
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing?pricingView=SNAPSHOTS");
  const table = page.getByTestId("admin-pricing-history-table");
  await expect(table).toBeVisible();
  const count = await table.locator("tbody tr").count();
  await table
    .locator("tbody tr")
    .filter({ hasText: "Scheduled" })
    .getByRole("button", { name: "Cancel scheduled price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await page.screenshot({
    path: testInfo.outputPath("cancel-confirmation.png"),
    animations: "disabled",
  });
  await dialog
    .getByRole("button", { name: "Cancel schedule", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Unable to confirm cancellation",
  );
  await dialog
    .getByRole("button", { name: "Cancel schedule", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const cancelled = table.locator("tbody tr").filter({ hasText: "Cancelled" });
  await expect(cancelled).toHaveCount(1);
  await expect(cancelled).toContainText("claude-sonnet-4-6");
  await expect(
    cancelled.getByRole("button", {
      name: "Cancel scheduled price",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(count);
  await expect(page.getByTestId("pricing-save-notice")).toContainText(
    "cancelled",
  );
  const expectedVersion = fixture.response.assignment.version - 1;
  expect(bodies).toEqual([{ expectedVersion }, { expectedVersion }]);
});

// Review must show effective TTL rates, and the submitted payload must match the confirmed flat schedule.
test("cache-write TTL overrides are editable and flat mode updates every confirmed bucket", async ({
  page,
}, testInfo) => {
  const assets = new URL(
    "../../../apps/web/src/public/assets/mocks/",
    import.meta.url,
  );
  const config = JSON.parse(
    await readFile(
      new URL("admin-ai-configuration-pricing.json", assets),
      "utf8",
    ),
  );
  const fixture = JSON.parse(
    await readFile(new URL("admin-model-price-save.json", assets), "utf8"),
  );
  await page.route("**/api/admin/ai-configuration", (route) =>
    route.fulfill({ json: { ok: true, data: config } }),
  );
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/admin/billing/model-pricing/snapshots", (route) => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, data: fixture.saved } });
  });
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page
    .getByTestId("admin-pricing-coverage-table")
    .locator("tbody tr")
    .filter({ hasText: "claude-sonnet-4-6" })
    .getByRole("button", { name: "Change price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const overrides = dialog.getByRole("checkbox", {
    name: "Use separate cache-write TTL prices",
    exact: true,
  });
  await expect(overrides).toBeChecked();
  await dialog.getByLabel("Cache write price", { exact: true }).fill("9");
  await dialog.getByLabel("Cache write · 5 minutes", { exact: true }).fill("7");
  await dialog.getByLabel("Cache write · 1 hour", { exact: true }).fill("8");
  await dialog
    .getByLabel("Reason", { exact: true })
    .fill("Confirm actual cache-write schedule");
  await dialog
    .getByRole("button", { name: "Apply price", exact: true })
    .click();
  const review = dialog.getByTestId("pricing-price-comparison");
  await expect(
    review
      .getByRole("row")
      .filter({ hasText: "Cache write · 5 minutes" })
      .getByRole("cell")
      .last(),
  ).toHaveText("7");
  await expect(
    review
      .getByRole("row")
      .filter({ hasText: "Cache write · 1 hour" })
      .getByRole("cell")
      .last(),
  ).toHaveText("8");
  // A deliberately blank TTL remains a valid free bucket in the explicit confirmation step.
  await dialog
    .getByRole("button", { name: "Back to editing", exact: true })
    .click();
  await dialog.getByLabel("Cache write · 1 hour", { exact: true }).fill("");
  await dialog
    .getByRole("button", { name: "Apply price", exact: true })
    .click();
  await expect(
    review
      .getByRole("row")
      .filter({ hasText: "Cache write · 1 hour" })
      .getByRole("cell")
      .last(),
  ).toHaveText("Not charged");
  await dialog
    .getByRole("button", { name: "Back to editing", exact: true })
    .click();
  await overrides.uncheck();
  await expect(
    dialog.getByLabel("Cache write · 5 minutes", { exact: true }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Apply price", exact: true })
    .click();
  for (const label of [
    "Cache write price",
    "Cache write · 5 minutes",
    "Cache write · 1 hour",
  ])
    await expect(
      review
        .getByRole("row")
        .filter({ hasText: label })
        .getByRole("cell")
        .last(),
    ).toHaveText("9");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.scrollWidth <= element.clientWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("cache-ttl-review-mobile.png"),
    animations: "disabled",
  });
  expectedPricingWrites.set(page, 1);
  await dialog
    .getByRole("button", { name: "Confirm update", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(writes[0].cacheWriteMicrocreditsPerMillion).toBe("9000000");
  expect(writes[0].cacheWrite5mMicrocreditsPerMillion).toBe("9000000");
  expect(writes[0].cacheWrite1hMicrocreditsPerMillion).toBe("9000000");
});

// The confirmed edit must preserve a known successor boundary instead of promising an open-ended new price.
test("editing an active price with a future successor pins and reviews its existing end", async ({
  page,
}) => {
  const assets = new URL(
    "../../../apps/web/src/public/assets/mocks/",
    import.meta.url,
  );
  const overview = JSON.parse(
    await readFile(
      new URL("admin-pricing-future-successor.json", assets),
      "utf8",
    ),
  );
  const config = JSON.parse(
    await readFile(
      new URL("admin-ai-configuration-pricing.json", assets),
      "utf8",
    ),
  );
  const fixture = JSON.parse(
    await readFile(new URL("admin-model-price-save.json", assets), "utf8"),
  );
  await page.route("**/api/admin/billing/model-pricing", (route) =>
    route.fulfill({ json: { ok: true, data: overview } }),
  );
  await page.route("**/api/admin/ai-configuration", (route) =>
    route.fulfill({ json: { ok: true, data: config } }),
  );
  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/admin/billing/model-pricing/snapshots", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, data: fixture.saved } });
  });
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.goto("/admin/pricing");
  await page
    .getByTestId("admin-pricing-coverage-table")
    .locator("tbody tr")
    .filter({ hasText: "claude-sonnet-4-6" })
    .getByRole("button", { name: "Change price", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("combobox", {
      name: "Existing price period to replace",
      exact: true,
    }),
  ).toHaveValue("asg_pricing_exact_active");
  await dialog
    .getByLabel("Reason", { exact: true })
    .fill("Change only the remaining active period");
  await dialog
    .getByRole("button", { name: "Apply price", exact: true })
    .click();
  await expect(dialog.getByTestId("pricing-price-confirmation")).toContainText(
    "Existing schedule boundaries are preserved",
  );
  expectedPricingWrites.set(page, 1);
  await dialog
    .getByRole("button", { name: "Confirm update", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(requests[0]?.replacesAssignmentId).toBe("asg_pricing_exact_active");
  expect(requests[0]?.effectiveTo).toBe("2026-12-01T00:00:00.000Z");
});
