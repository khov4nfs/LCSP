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
const contrastReceipts = [];
// Compute sRGB contrast from browser-resolved token colors, including ancestor surface alpha.
async function checkTextContrast(page) {
  const receipt = await page.evaluate(() => {
    const context = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
    const rgba = (color) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].map((v, i) =>
        i === 3 ? v / 255 : v,
      );
    };
    const over = (a, b) =>
      a.map((v, i) => (i === 3 ? 1 : v * a[3] + b[i] * (1 - a[3])));
    const luminance = (c) =>
      c
        .slice(0, 3)
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const failed = [],
      ratios = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      const node = walker.currentNode,
        el = node.parentElement;
      if (
        !node.textContent.trim() ||
        !el ||
        el.closest('script,style,[aria-hidden="true"],[disabled]')
      )
        continue;
      const box = el.getBoundingClientRect(),
        style = getComputedStyle(el);
      if (
        box.width < 2 ||
        box.height < 2 ||
        style.visibility === "hidden" ||
        !el.getClientRects().length
      )
        continue;
      let ancestors = [],
        current = el;
      while (current) {
        ancestors.unshift(current);
        current = current.parentElement;
      }
      let bg = [255, 255, 255, 1];
      for (const parent of ancestors)
        bg = over(rgba(getComputedStyle(parent).backgroundColor), bg);
      const fg = over(rgba(style.color), bg),
        l1 = luminance(fg),
        l2 = luminance(bg),
        ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const size = parseFloat(style.fontSize),
        large =
          size >= 24 || (size >= 18.66 && parseInt(style.fontWeight) >= 700);
      ratios.push(ratio);
      if (ratio < (large ? 3 : 4.5))
        failed.push({
          text: node.textContent.trim().slice(0, 45),
          ratio,
          foreground: style.color,
          background: bg,
        });
    }
    return {
      failures: failed,
      samples: ratios.length,
      minimum: Math.min(...ratios),
    };
  });
  assert.ok(
    receipt.samples > 0,
    "Contrast audit must inspect real visible text",
  );
  assert.deepEqual(
    receipt.failures,
    [],
    "Visible text must meet measured AA contrast",
  );
  contrastReceipts.push(receipt);
}
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const width of [1440, 768, 390, 320]) {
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
    if (width === 1440) {
      await page.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async () => {
              throw new Error("Clipboard denied");
            },
          },
        }),
      );
      await page
        .getByRole("button", { name: /Sao chép mã/ })
        .first()
        .click();
      await expect(
        page.getByRole("alert").filter({ hasText: "Không thể sao chép mã" }),
      ).toBeVisible({ timeout: 2000 });
      await page.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async () => {} },
        }),
      );
      await page
        .getByRole("button", { name: /Sao chép mã/ })
        .first()
        .click();
      await expect(
        page.getByRole("alert").filter({ hasText: "Không thể sao chép mã" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /Đã sao chép/ }).first(),
      ).toBeVisible();
    }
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
      await checkTextContrast(page);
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
    await expect(page.locator('[role="tabpanel"]:visible')).toHaveCount(1);
    await checkTextContrast(page);
    const mobileModels = page.getByTestId("pricing-mobile-models");
    if (width < 1024) await expect(mobileModels).toBeVisible();
    else await expect(mobileModels).toBeHidden();
    await page.screenshot({
      path: `/private/tmp/admin-pricing-antislop-${width}.png`,
      fullPage: true,
    });
    await page.getByTestId("pricing-toggle-filters").click();
    const filter = page.locator('[data-testid="admin-pricing-filters-form"]');
    const controlHeights = await filter
      .locator('input[type="text"], select')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getBoundingClientRect().height),
      );
    assert.ok(
      controlHeights.every((h) => Math.abs(h - (width < 640 ? 44 : 40)) < 1),
      `Aligned filters: ${controlHeights}`,
    );
    await filter.locator('[name="provider"]').fill("not-a-provider");
    await filter
      .getByRole("button", { name: "Áp dụng bộ lọc", exact: true })
      .click();
    await expect(
      page.getByTestId("admin-pricing-coverage-filter-empty"),
    ).toBeVisible();
    await expect(filter).toBeVisible();
    await filter
      .getByRole("button", { name: "Đặt lại bộ lọc", exact: true })
      .click();
    await expect(
      page.getByTestId("admin-pricing-coverage-filter-empty"),
    ).toHaveCount(0);
    await page.getByTestId("pricing-toggle-filters").click();
    const activePanel = page.locator('[role="tabpanel"]:visible');
    await activePanel
      .getByRole("button", { name: "Xem chi tiết", exact: true })
      .first()
      .click();
    const inspection = page.getByRole("dialog");
    await inspection.waitFor();
    await page.keyboard.press("Escape");
    await inspection.waitFor({ state: "hidden" });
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
                (n) =>
                  Math.abs(
                    n.getBoundingClientRect().height -
                      (innerWidth < 640 ? 44 : 40),
                  ) < 1,
              ),
            ),
      )
      .toBe(true);
    await form
      .getByRole("button", { name: "Lưu giá mới", exact: true })
      .click();
    await form.getByRole("alert").waitFor();
    await checkTextContrast(page);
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
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    // Theme tokens change together; measure the settled theme, not intermediate color-transition frames.
    await page.evaluate(async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      );
    });
    await checkTextContrast(page);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    for (const name of [
      "Kỳ hiệu lực",
      "Lịch sử giá",
      "Model",
      "Giá hiện tại",
    ]) {
      await page.getByRole("tab", { name, exact: true }).click();
      await expect(page.locator('[role="tabpanel"]:visible')).toHaveCount(1);
      await checkTextContrast(page);
    }
    await page.getByTestId("open-model-price-form").click();
    await page.getByRole("dialog").waitFor();
    await checkTextContrast(page);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.screenshot({
      path: `/private/tmp/admin-pricing-dark-${width}.png`,
      fullPage: true,
    });
    await page.evaluate(() =>
      document.documentElement.classList.remove("dark"),
    );
    await page.evaluate(async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      );
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByTestId("open-model-price-form").click();
    await expect(page.getByRole("dialog")).toHaveCSS(
      "transition-property",
      "none",
    );
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    if (width === 390) {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "32px";
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        "200% text must reflow without page overflow",
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
    }
    assert.deepEqual(errors, []);
    console.log(
      `Chrome ${width}: model-first layout, responsive fields, filters, keyboard tabs, inspection, exact price payload, light/dark contrast and reduced motion PASS`,
    );
    await page.close();
  }
  console.log(
    `Measured text contrast: ${contrastReceipts.length} screens, minimum ${Math.min(...contrastReceipts.map((r) => r.minimum)).toFixed(2)}:1`,
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
