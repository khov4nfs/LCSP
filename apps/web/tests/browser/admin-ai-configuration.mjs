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
    // Editors are absent until selected, so list height does not grow with the field count.
    await expect(settings.locator('fieldset')).toHaveCount(0);
    await expect(settings.getByRole("button",{name:"Trang sau",exact:true})).toHaveCount(0);
    const editFirst = async () => {
      const modelTab = await settings.getByTestId("ai-tab-models").getAttribute("aria-selected") === "true";
      await settings.getByRole("button", {name:modelTab ? "Chỉnh sửa: Test model" : "Chỉnh sửa: Test provider", exact:true}).click({timeout:5000});
    };
    await editFirst();
    let editor = page.getByRole("dialog").first();
    await expect(editor.locator('[name="connections.0.apiKey"]')).toHaveValue("");
    await editor.locator('[name="connections.0.apiKey"]').fill("replacement-test-secret");
    await editor.getByRole("button", {name:"Kiểm tra kết nối", exact:true}).click();
    await expect(editor.getByRole("status").filter({hasText:"Kết nối xác thực thành công"})).toBeVisible();
    assert.equal(await page.evaluate(() => window.__submissions.length), 0);
    assert.equal(await page.evaluate(() => window.__connectionChecks[0].apiKey), "replacement-test-secret");
    contrasts.push(await checkVisibleTextContrast(page, '[role="dialog"]'));
    await editor.screenshot({path:`/private/tmp/ai-compact-editor-${width}.png`});
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await settings.getByTestId("ai-tab-models").click();
    await expect(settings.getByTestId("ai-tab-models")).toHaveAttribute("aria-selected", "true");
    await editFirst();
    editor = page.getByRole("dialog").first();
    await editor.getByRole("button", {name:"Mã định danh kỹ thuật", exact:true}).click();
    const identifier = page.getByRole("dialog", {name:"Mã định danh kỹ thuật", exact:true});
    await expect(identifier.locator('[name="models.0.id"]')).toHaveValue("sonnet");
    await page.keyboard.press("Escape");
    await editor.locator('[name="models.0.model"]').fill("new-test-model");
    await page.keyboard.press("Escape");
    await settings.getByTestId("ai-tab-connections").click();
    await editFirst();
    editor = page.getByRole("dialog").first();
    await expect(editor.locator('[name="connections.0.apiKey"]')).toHaveValue("replacement-test-secret");
    // A portal editor submits the same named complete form, including edits in the other tab.
    await editor.getByRole("button", {name:"Lưu cấu hình", exact:true}).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    assert.equal(await page.evaluate(() => window.__submissions.length), 1);
    assert.equal(await page.evaluate(() => window.__submissions[0].models[0].model), "new-test-model");
    await editFirst();
    editor = page.getByRole("dialog").first();
    await expect(editor.locator('[name="connections.0.apiKey"]')).toHaveValue("");
    await page.keyboard.press("Escape");
    await settings.getByTestId("ai-tab-models").click();
    await expect(settings.getByTestId("ai-tab-models")).toHaveAttribute("aria-selected", "true");
    await editFirst();
    editor = page.getByRole("dialog").first();
    await editor.getByRole("button", {name:"Gọi thử model", exact:true}).click();
    await expect(editor.getByRole("status").filter({hasText:"Model đã trả lời thành công"})).toBeVisible();
    assert.equal(await page.evaluate(() => window.__modelProbes.length), 1);
    await page.keyboard.press("Escape");
    await settings.getByRole("button", {name:"Thêm model",exact:true}).click();
    editor = page.getByRole("dialog").first();
    await expect(editor.locator('[name="models.1.name"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await settings.getByTestId("ai-save-bar").getByRole("button", {name:"Lưu cấu hình",exact:true}).click();
    // A blank off-page draft must be revealed rather than silently blocking global Save.
    editor = page.getByRole("dialog").first();
    await expect(editor.locator('[name="models.1.name"]')).toBeVisible();
    await editor.getByRole("button", {name:"Xóa: Model mới",exact:true}).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    for (const dark of [false,true]) {
      await page.evaluate((value) => document.documentElement.classList.toggle("dark", value), dark);
      await settleTheme(page);
      contrasts.push(await checkVisibleTextContrast(page, '[data-testid="admin-ai-configuration-page"]'));
      await editFirst();
      contrasts.push(await checkVisibleTextContrast(page, '[role="dialog"]'));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.keyboard.press("Escape");
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await settleTheme(page);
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
  {
    const page = await browser.newPage({ viewport:{width:1440,height:1000} });
    await page.goto(`http://127.0.0.1:${server.address().port}/?scenario=many`);
    const settings = page.getByTestId("admin-ai-configuration-page");
    for (const tab of ["ai-tab-connections","ai-tab-models"]) {
      await settings.getByTestId(tab).click();
      const list = settings.locator('[role="tabpanel"]').nth(tab.endsWith("models") ? 1 : 0).getByTestId("ai-record-list");
      await expect(list.locator("tbody tr")).toHaveCount(10);
      await expect(settings.locator("fieldset")).toHaveCount(0);
      await list.getByRole("button", {name:"Trang sau",exact:true}).click();
      await expect(list.locator("tbody tr")).toHaveCount(2);
      await list.getByRole("searchbox").fill(tab.endsWith("models") ? "Fixture model 12" : "Fixture connection 12");
      await expect(list.locator("tbody tr")).toHaveCount(1);
      await expect(list.getByRole("button",{name:"Trang sau",exact:true})).toHaveCount(0);
      await list.getByRole("button",{name:/^Chỉnh sửa:/}).click();
      await expect(page.getByRole("dialog").locator(tab.endsWith("models") ? '[name="models.11.name"]' : '[name="connections.11.name"]')).toBeVisible();
      await page.keyboard.press("Escape");
    }
    await page.close();
    console.log("12-entry pagination/search and off-page editing PASS");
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
