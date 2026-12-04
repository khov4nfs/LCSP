// Real Chrome verification of the production form, not a claim of a deployed browser-to-DB billing flow.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "../../../..");
process.chdir(root);
const scratch = mkdtempSync(path.join(tmpdir(), "lcsp-manual-reconciliation-"));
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
  entryPoints: [
    "apps/web/tests/browser/billing-manual-reconciliation.fixture.jsx",
  ],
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
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page
      .locator('select[name="decision"]')
      .selectOption("CONFIRM_NO_USAGE");
    assert.equal(
      await page.locator('option[value="CONFIRM_NO_USAGE"]').isDisabled(),
      false,
    );
    assert.equal(
      await page.locator('[name="providerLogArtifactId"]').count(),
      0,
    );
    await page
      .locator('textarea[name="auditRationale"]')
      .fill(
        "Operator reviewed this synthetic invocation and chooses to close it without charging the customer.",
      );
    await page.waitForFunction(
      () => !document.querySelector('button[type="submit"]').disabled,
    );
    await page.locator('button[type="submit"]').click();
    await page.waitForFunction(() => window.__submissions.length === 1);
    await page.evaluate(() => {
      window.__rejectSubmission = false;
    });
    await page.locator('button[type="submit"]').click();
    await page.waitForFunction(() => window.__submissions.length === 2);
    await page.waitForFunction(
      () => !document.querySelector('button[type="submit"]').disabled,
    );
    await page.locator('button[type="submit"]').click();
    await page.waitForFunction(() => window.__submissions.length === 3);
    const submissions = await page.evaluate(() => window.__submissions);
    assert.equal(submissions[0].decision, "CONFIRM_NO_USAGE");
    assert.equal(submissions[0].providerLogArtifactId, undefined);
    assert.equal(submissions[0].idempotencyKey, submissions[1].idempotencyKey);
    assert.notEqual(
      submissions[1].idempotencyKey,
      submissions[2].idempotencyKey,
    );
    assert.deepEqual(errors, []);
    await page.close();
    console.log(
      `PASS Chrome ${width}px: manual no-usage, rationale, no artifact, lost-response identity, new acknowledged identity; zero console/page errors`,
    );
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
