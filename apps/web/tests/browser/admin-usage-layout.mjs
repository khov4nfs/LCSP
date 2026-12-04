// Real Chrome checks use production components with isolated usage JSON, not a live wallet.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkVisibleTextContrast, settleTheme } from "./support/contrast.mjs";
const root = path.resolve(import.meta.dirname, "../../../..");
process.chdir(root);
const scratch = mkdtempSync(path.join(tmpdir(), "lcsp-usage-ui-"));
const web = createRequire(path.join(root, "apps/web/package.json"));
const tsx = createRequire(import.meta.resolve("tsx"));
const { chromium, expect } = web("@playwright/test");
await tsx("esbuild").build({
  entryPoints: ["apps/web/tests/browser/admin-usage-layout.fixture.jsx"],
  bundle: true,
  nodePaths: [path.resolve("apps/web/node_modules")],
  platform: "browser",
  format: "iife",
  outfile: path.join(scratch, "app.js"),
  tsconfig: "apps/web/tsconfig.json",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  plugins: [
    {
      name: "server-only-sentinel",
      setup(build) {
        build.onResolve({ filter: /^node:crypto$/ }, () => ({
          path: "crypto",
          namespace: "sentinel",
        }));
        build.onLoad({ filter: /.*/, namespace: "sentinel" }, () => ({
          contents:
            'export function createHash(){throw Error("Server crypto in UI")} export function createHmac(){throw Error("Server crypto in UI")}',
        }));
      },
    },
  ],
});
const cssRequire = createRequire(web.resolve("@tailwindcss/postcss"));
const css = await cssRequire("postcss")([
  cssRequire("@tailwindcss/postcss")({ base: path.resolve("apps/web") }),
]).process(readFileSync("apps/web/src/app/globals.css", "utf8"), {
  from: path.resolve("apps/web/src/app/globals.css"),
});
const server = createServer((req, res) => {
  res.setHeader(
    "content-type",
    req.url === "/app.js"
      ? "text/javascript"
      : req.url === "/app.css"
        ? "text/css"
        : "text/html",
  );
  res.end(
    req.url === "/app.js"
      ? readFileSync(path.join(scratch, "app.js"))
      : req.url === "/app.css"
        ? css.css
        : '<html style="--font-geist-sans:Arial,sans-serif;--font-geist-mono:monospace"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const width of [1440, 768, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.locator('[data-component="AdminUsageMetrics"]').waitFor();
    for (const theme of ["light", "dark"]) {
      await page.evaluate(
        (t) => document.documentElement.classList.toggle("dark", t === "dark"),
        theme,
      );
      await settleTheme(page);
      await checkVisibleTextContrast(page);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        JSON.stringify(
          await page.evaluate(() =>
            [...document.querySelectorAll("body *")]
              .filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
              .slice(0, 8)
              .map((e) => ({
                tag: e.tagName,
                cls: e.className,
                width: e.getBoundingClientRect().width,
              })),
          ),
        ),
      );
      const filters = page.locator("details").first();
      await expect(filters).not.toHaveAttribute("open", "");
      await filters.locator("summary").click();
      await expect(filters.locator("input").first()).toBeVisible();
      await filters.getByRole("button", { name: /Áp dụng/ }).click();
      await filters.locator("summary").click();
      const buckets = page.locator(
        '[data-component="AdminUsageMetrics"] details',
      );
      await buckets.locator("summary").click();
      await expect(buckets.locator("dl")).toBeVisible();
      await buckets.locator("summary").click();
      const inspect = page
        .getByRole("button", { name: /Chi tiết lượt gọi/ })
        .first();
      await expect(inspect).toHaveText("");
      await expect(inspect.locator("svg")).toHaveCount(1);
      await inspect.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.screenshot({
        path: `/private/tmp/admin-usage-${width}-${theme}.png`,
        fullPage: true,
      });
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(
      `Chrome ${width}: usage filters, token disclosure, detail dialog, light/dark and overflow PASS`,
    );
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
