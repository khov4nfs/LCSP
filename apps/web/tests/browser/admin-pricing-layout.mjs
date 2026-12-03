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
  entryPoints: ["apps/web/tests/browser/admin-pricing-layout.fixture.jsx"],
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
      : '<html style="--font-geist-sans:Arial,sans-serif;--font-geist-mono:monospace"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page
      .getByRole("tab", { name: "Giá hiện tại", exact: true })
      .waitFor();
    await expect(page.locator('[role="tabpanel"]:visible')).toHaveCount(1);
    assert.equal(
      await page.locator('[data-testid="model-price-form"]').count(),
      0,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
      "No page horizontal overflow",
    );
    for (const name of [
      "Kỳ hiệu lực",
      "Lịch sử giá",
      "Model",
      "Giá hiện tại",
    ]) {
      await page.getByRole("tab", { name, exact: true }).click();
      await expect(page.locator('[role="tabpanel"]:visible')).toHaveCount(1);
      assert.equal(
        await page
          .getByRole("tab", { name, exact: true })
          .getAttribute("aria-selected"),
        "true",
      );
    }
    await page.getByRole("tab", { name: "Giá hiện tại", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(
      page.getByRole("tab", { name: "Kỳ hiệu lực", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("tab", { name: "Kỳ hiệu lực", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Giá hiện tại", exact: true }).click();
    const filter = page.locator('[data-testid="admin-pricing-filters-form"]');
    const controlHeights = await filter
      .locator('input[type="text"], select')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getBoundingClientRect().height),
      );
    assert.ok(
      controlHeights.every((h) => Math.abs(h - 40) < 1),
      `Aligned filters: ${controlHeights}`,
    );
    await page.screenshot({
      path: `/private/tmp/admin-pricing-layout-${width}.png`,
      fullPage: true,
    });
    await page.getByTestId("open-model-price-form").click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    const form = dialog.getByTestId("model-price-form");
    await form.locator('[name="modelId"]').selectOption("sonnet");
    for (const [name, value] of [
      ["input", "104940"],
      ["output", "524700"],
      ["cache", "10494"],
      ["auditReason", "Layout regression"],
    ])
      await form.locator(`[name="${name}"]`).fill(value);
    // Dialog entrance scales the whole surface briefly; verify settled geometry, not an animation frame.
    await expect
      .poll(
        async () =>
          await form
            .locator('input:not([type="checkbox"]),select')
            .evaluateAll((nodes) =>
              nodes.every(
                (n) => Math.abs(n.getBoundingClientRect().height - 40) < 1,
              ),
            ),
      )
      .toBe(true);
    await form
      .getByRole("button", { name: "Lưu giá mới", exact: true })
      .click();
    await form.getByRole("alert").waitFor();
    assert.equal(await form.locator('[name="input"]').inputValue(), "104940");
    assert.equal(
      await page.evaluate(() => window.__prices[0].inputMicrocreditsPerMillion),
      "104940000000",
    );
    await page.screenshot({
      path: `/private/tmp/admin-pricing-form-${width}.png`,
      fullPage: true,
    });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page
      .getByTestId("open-model-price-form")
      .waitFor({ state: "visible" });
    assert.deepEqual(errors, []);
    console.log(
      `Chrome ${width}: table tabs, aligned 40px controls, responsive dialog, exact price payload and failed-submit retention PASS`,
    );
    await page.close();
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
