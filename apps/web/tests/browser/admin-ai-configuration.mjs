// Real Chrome verification of the production form, not a claim of a deployed browser-to-DB billing flow.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkVisibleTextContrast, settleTheme } from "./support/contrast.mjs";
const root = path.resolve(import.meta.dirname, "../../../..");
process.chdir(root);
const scratch = mkdtempSync(path.join(tmpdir(), "lcsp-admin-ai-"));
const requireWeb = createRequire(path.join(root, "apps/web/package.json"));
const requireTsx = createRequire(import.meta.resolve("tsx"));
const { chromium, expect } = requireWeb("@playwright/test");
// The shared barrel also exports server-only signing functions. Fail loudly if this UI harness ever invokes them.
const serverCryptoBoundary = {
  name: "reject-server-crypto-in-ui",
  setup(build) {
    build.onResolve({ filter: /^node:crypto$/ }, () => ({
      path: "node:crypto",
      namespace: "server-only-sentinel",
    }));
    build.onLoad({ filter: /.*/, namespace: "server-only-sentinel" }, () => ({
      contents:
        'export function createHash(){throw new Error("Server crypto invoked by UI")} export function createHmac(){throw new Error("Server crypto invoked by UI")}',
    }));
  },
};
await requireTsx("esbuild").build({
  plugins: [serverCryptoBoundary],
  entryPoints: ["apps/web/tests/browser/admin-ai-configuration.fixture.jsx"],
  bundle: true,
  nodePaths: [path.resolve("apps/web/node_modules")],
  platform: "browser",
  format: "iife",
  outfile: path.join(scratch, "app.js"),
  tsconfig: "apps/web/tsconfig.json",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
});
const cssRequire = createRequire(requireWeb.resolve("@tailwindcss/postcss"));
const css = await cssRequire("postcss")([
  cssRequire("@tailwindcss/postcss")({ base: path.resolve("apps/web") }),
]).process(readFileSync("apps/web/src/app/globals.css", "utf8"), {
  from: path.resolve("apps/web/src/app/globals.css"),
});
writeFileSync(path.join(scratch, "app.css"), css.css);
const server = createServer((req, res) => {
  const asset =
    req.url === "/app.js"
      ? "app.js"
      : req.url === "/app.css"
        ? "app.css"
        : null;
  res.setHeader(
    "content-type",
    asset === "app.js"
      ? "text/javascript"
      : asset === "app.css"
        ? "text/css"
        : "text/html",
  );
  res.end(
    asset
      ? readFileSync(path.join(scratch, asset))
      : '<!doctype html><html lang="vi" style="--font-geist-sans:Arial,sans-serif;--font-geist-mono:monospace"><head><title>LCSP AI settings browser test</title><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
const contrasts = [];
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const width of [1440, 768, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const settings = page.getByTestId("admin-ai-configuration-page");
    await settings.getByTestId("ai-tab-connections").waitFor();
    await expect(settings.getByRole("tab")).toHaveCount(3);
    await expect(settings.locator('[role="tabpanel"]:visible')).toHaveCount(1);
    const connectionHeight = await settings
      .locator('[role="tabpanel"]:visible fieldset')
      .evaluate((el) => el.getBoundingClientRect().height);
    await settings
      .getByRole("button", { name: "Mã định danh kỹ thuật", exact: true })
      .click();
    const identifierDialog = page.getByRole("dialog", {
      name: "Mã định danh kỹ thuật",
      exact: true,
    });
    await expect(identifierDialog).toBeVisible({ timeout: 2000 });
    await expect(
      identifierDialog.locator('[name="connections.0.id"]'),
    ).toHaveValue("primary");
    contrasts.push(await checkVisibleTextContrast(page, '[role="dialog"]'));
    await identifierDialog.screenshot({
      path: `/private/tmp/ai-identifier-${width}.png`,
    });
    assert.equal(
      await settings
        .locator('[role="tabpanel"]:visible fieldset')
        .evaluate((el) => el.getBoundingClientRect().height),
      connectionHeight,
      "Opening a technical identifier must not reflow the connection form",
    );
    await page.keyboard.press("Escape");
    await identifierDialog.waitFor({ state: "hidden" });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await settings.screenshot({
      path: `/private/tmp/admin-ai-redesign-connections-${width}.png`,
    });
    contrasts.push(
      await checkVisibleTextContrast(
        page,
        '[data-testid="admin-ai-configuration-page"]',
      ),
    );
    await page
      .locator('[name="connections.0.apiKey"]')
      .fill("replacement-test-secret");
    await settings.getByTestId("ai-tab-models").click();
    await expect(settings.locator('[role="tabpanel"]:visible')).toHaveCount(1);
    await expect(
      settings.getByRole("button", { name: "Gọi thử model", exact: true }),
    ).toBeDisabled();
    const modelHeight = await settings
      .locator('[role="tabpanel"]:visible fieldset')
      .evaluate((el) => el.getBoundingClientRect().height);
    await settings
      .getByRole("button", { name: "Mã định danh kỹ thuật", exact: true })
      .click();
    await expect(identifierDialog).toBeVisible();
    assert.equal(
      await settings
        .locator('[role="tabpanel"]:visible fieldset')
        .evaluate((el) => el.getBoundingClientRect().height),
      modelHeight,
      "The model editor must not reflow either",
    );
    await identifierDialog
      .locator('[name="models.0.id"]')
      .fill("sonnet-edited");
    await page.keyboard.press("Escape");
    await identifierDialog.waitFor({ state: "hidden" });
    await settings
      .getByRole("button", { name: "Mã định danh kỹ thuật", exact: true })
      .click();
    await expect(identifierDialog.locator('[name="models.0.id"]')).toHaveValue(
      "sonnet-edited",
    );
    await identifierDialog.locator('[name="models.0.id"]').fill("sonnet");
    await identifierDialog
      .getByRole("button", { name: "Đóng mã định danh", exact: true })
      .click();
    await identifierDialog.waitFor({ state: "hidden" });
    await page.locator('[name="models.0.model"]').fill("new-test-model");
    await settings
      .getByRole("button", { name: "Thêm model", exact: true })
      .click();
    await expect(
      settings.locator('[role="tabpanel"]:visible fieldset'),
    ).toHaveCount(2);
    await settings
      .getByRole("button", { name: "Xóa: Model mới", exact: true })
      .click();
    await expect(
      settings.locator('[role="tabpanel"]:visible fieldset'),
    ).toHaveCount(1);
    await settings.screenshot({
      path: `/private/tmp/admin-ai-redesign-models-${width}.png`,
    });
    contrasts.push(
      await checkVisibleTextContrast(
        page,
        '[data-testid="admin-ai-configuration-page"]',
      ),
    );
    await settings.getByTestId("ai-tab-roles").click();
    await expect(settings.locator('[name="roles.default"]')).toHaveValue(
      "sonnet",
    );
    await settings.locator('[name="roles.root"]').selectOption("");
    await settings.screenshot({
      path: `/private/tmp/admin-ai-redesign-roles-${width}.png`,
    });
    contrasts.push(
      await checkVisibleTextContrast(
        page,
        '[data-testid="admin-ai-configuration-page"]',
      ),
    );
    await settings.getByTestId("ai-tab-connections").click();
    await expect(settings.locator('[name="connections.0.apiKey"]')).toHaveValue(
      "replacement-test-secret",
    );
    // Draft authentication must use typed credentials before any configuration save.
    await settings.getByRole("button", { name: "Kiểm tra kết nối", exact: true }).click();
    await expect(settings.getByRole("status").filter({ hasText: "Kết nối xác thực thành công" })).toBeVisible();
    assert.equal(await page.evaluate(() => window.__submissions.length), 0);
    assert.equal(await page.evaluate(() => window.__connectionChecks[0].apiKey), "replacement-test-secret");
    await page
      .getByTestId("ai-save-bar").getByRole("button", { name: "Lưu cấu hình", exact: true })
      .click();
    try {
      await page
        .getByText("Đã lưu cấu hình", { exact: true })
        .waitFor({ timeout: 5000 });
    } catch (error) {
      console.log(
        "Form diagnostic:",
        await page.locator('[role="alert"]').allTextContents(),
        await page.evaluate(() => window.__submissions.length),
      );
      throw error;
    }
    assert.equal(
      await page.locator('[name="connections.0.apiKey"]').inputValue(),
      "",
    );
    assert.equal(
      await page.evaluate(() => window.__submissions[0].models[0].model),
      "new-test-model",
    );
    await page
      .getByRole("button", {
        name: "Kiểm tra kết nối",
      })
      .click();
    await page
      .getByText("Kết nối xác thực thành công", { exact: true })
      .waitFor();
    await settings.getByTestId("ai-tab-models").click();
    await expect(settings.locator('[name="models.0.model"]')).toHaveValue(
      "new-test-model",
    );
    await settings
      .getByRole("button", { name: "Gọi thử model", exact: true })
      .click();
    await expect(
      settings.getByRole("button", { name: "Đang kiểm tra…", exact: true }),
    ).toHaveAttribute("aria-busy", "true");
    await expect(
      settings
        .getByRole("status")
        .filter({ hasText: "Model đã trả lời thành công" }),
    ).toBeVisible();
    assert.equal(await page.evaluate(() => window.__modelProbes.length), 1);
    assert.ok(
      (await page.evaluate(() => window.__modelProbes[0])).endsWith(
        "/models/sonnet/check",
      ),
    );
    await page.evaluate(() => {
      window.__probeFailure = true;
    });
    await settings
      .getByRole("button", { name: "Gọi thử model", exact: true })
      .click();
    await expect(
      settings.getByRole("alert").filter({ hasText: "Gọi model thất bại" }),
    ).toContainText("HTTP 401");
    await expect(
      settings
        .getByRole("status")
        .filter({ hasText: "Model đã trả lời thành công" }),
    ).toHaveCount(0);
    await settings.getByTestId("ai-tab-connections").click();
    await page.keyboard.press("Tab");
    await settings.getByTestId("ai-tab-connections").focus();
    await page.keyboard.press("ArrowRight");
    await expect(settings.getByTestId("ai-tab-models")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(settings.getByTestId("ai-tab-models")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await settings.getByTestId("ai-tab-connections").click();
    const heights = await settings
      .locator(
        '[role="tabpanel"]:visible input:not([type="checkbox"]),[role="tabpanel"]:visible select',
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((n) => n.getClientRects().length > 0)
          .map((n) => n.getBoundingClientRect().height),
      );
    assert.ok(heights.every((h) => Math.abs(h - (width < 640 ? 44 : 40)) < 1));
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await settleTheme(page);
    for (const tab of ["ai-tab-connections", "ai-tab-models", "ai-tab-roles"]) {
      await settings.getByTestId(tab).click();
      await expect(settings.locator('[role="tabpanel"]:visible')).toHaveCount(
        1,
      );
      contrasts.push(
        await checkVisibleTextContrast(
          page,
          '[data-testid="admin-ai-configuration-page"]',
        ),
      );
      if (tab === "ai-tab-models") {
        await settings
          .getByRole("button", { name: "Mã định danh kỹ thuật", exact: true })
          .click();
        await expect(identifierDialog).toBeVisible();
        contrasts.push(await checkVisibleTextContrast(page, '[role="dialog"]'));
        await page.keyboard.press("Escape");
        await identifierDialog.waitFor({ state: "hidden" });
      }
    }
    await settings.screenshot({
      path: `/private/tmp/admin-ai-redesign-dark-${width}.png`,
    });
    await page.evaluate(() =>
      document.documentElement.classList.remove("dark"),
    );
    await settleTheme(page);
    await settings.getByTestId("ai-tab-connections").click();
    if (width === 390) {
      await page.evaluate(
        () => (document.documentElement.style.fontSize = "32px"),
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        "AI settings must reflow at 200% text",
      );
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    }
    const price = page.locator('[data-testid="model-price-form"]');
    await price.locator('[name="modelId"]').selectOption("sonnet");
    await price.locator('[name="input"]').fill("104940");
    await price.locator('[name="output"]').fill("524700");
    await price.locator('[name="cache"]').fill("10494");
    await price.locator('[name="applyImmediately"]').uncheck();
    await price.locator('[name="effectiveFrom"]').fill("2030-01-02T10:00");
    await price.locator('[name="auditReason"]').fill("Browser price test");
    await price
      .getByRole("button", { name: "Lưu giá mới", exact: true })
      .click();
    await page
      .getByText(
        "Không thể lưu giá. Kiểm tra thời điểm hiệu lực và assignment chồng lấn.",
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await page.evaluate(() => window.__prices[0].inputMicrocreditsPerMillion),
      "104940000000",
    );
    assert.equal(await price.locator('[name="input"]').inputValue(), "104940");
    assert.deepEqual(errors, []);
    await page.screenshot({
      path: `/private/tmp/admin-ai-${width}.png`,
      fullPage: true,
    });
    await page.close();
    console.log(
      `Chrome ${width}: configuration save, key clearing, connection check and price failure retention PASS`,
    );
  }
  for (const scenario of ["empty", "error", "loading"]) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    await page.goto(
      `http://127.0.0.1:${server.address().port}/?scenario=${scenario}`,
    );
    const settings = page.getByTestId("admin-ai-configuration-page");
    if (scenario === "empty")
      await expect(
        settings.getByRole("button", { name: "Thêm kết nối", exact: true }),
      ).toBeVisible();
    else if (scenario === "error")
      await expect(settings.getByRole("alert")).toBeVisible();
    else await expect(settings.getByRole("status")).toBeVisible();
    await page.close();
  }
  console.log(
    `AI settings measured contrast: ${contrasts.length} screens, minimum ${Math.min(...contrasts.map((c) => c.minimum)).toFixed(2)}:1; empty/error/loading PASS`,
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
