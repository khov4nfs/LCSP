// Real Chrome verification of the production form, not a claim of a deployed browser-to-DB billing flow.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "../../../..");
process.chdir(root);
const scratch = mkdtempSync(path.join(tmpdir(), "lcsp-admin-ai-"));
const requireWeb = createRequire(path.join(root, "apps/web/package.json"));
const requireTsx = createRequire(import.meta.resolve("tsx"));
const { chromium } = requireWeb("@playwright/test");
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
      : '<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page
      .locator('[name="connections.0.apiKey"]')
      .fill("replacement-test-secret");
    await page.locator('[name="models.0.model"]').fill("new-test-model");
    await page
      .getByRole("button", { name: "Lưu cấu hình", exact: true })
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
        name: "Kiểm tra kết nối đã lưu (không gọi model)",
      })
      .click();
    await page
      .getByText("Kết nối xác thực thành công", { exact: true })
      .waitFor();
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
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
