// Actual Chromium, production React components and compiled Tailwind; isolated HTTP fixture, not a deployed integration.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "../../../..");
process.chdir(root);
const scratch = mkdtempSync(path.join(tmpdir(), "lcsp347-browser-"));
const requireWeb = createRequire(path.resolve("apps/web/package.json"));
const requireTsx = createRequire(import.meta.resolve("tsx"));
const esbuild = requireTsx("esbuild");
const { chromium } = requireWeb("@playwright/test");
await esbuild.build({
  entryPoints: ["apps/web/tests/browser/reviewed-workflows.fixture.jsx"],
  bundle: true,
  nodePaths: [path.resolve("apps/web/node_modules")],
  platform: "browser",
  plugins: [
    {
      name: "tree-shake-unused-server-contract-helpers",
      setup(build) {
        // The contract barrel also exports hash helpers that this browser does not invoke.
        build.onResolve({ filter: /^node:crypto$/ }, ({ path }) => ({
          path,
          namespace: "unused-server-dependency",
        }));
        build.onLoad(
          { filter: /.*/, namespace: "unused-server-dependency" },
          () => ({
            contents:
              'export function createHash() { throw new Error("Server hash called by browser fixture"); }',
            loader: "js",
          }),
        );
      },
    },
  ],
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
  if (req.url === "/app.css") {
    res.setHeader("content-type", "text/css");
    res.end(readFileSync(path.join(scratch, "app.css")));
  } else if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    res.end(readFileSync(path.join(scratch, "app.js")));
  } else {
    res.setHeader("content-type", "text/html");
    res.end(
      '<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text().slice(0, 500));
});
page.on("pageerror", (error) => {
  errors.push(error.message);
  console.error("Browser error:", error.message);
});
try {
  // Verify production HITL and report components with raw controls on desktop and mobile.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${origin}/hidden-report`);
    await page.getByText("Ai[U+202E] phụ trách?", { exact: true }).waitFor();
    await page.getByText("<span>Công ty[U+202E] Việt</span>", { exact: true }).waitFor();
    await page.getByText("Customer Operations[U+202E] phụ trách thông báo.", { exact: true }).waitFor();
    const visible = await page.locator("body").innerText();
    if (/[\u202e\u200b]/u.test(visible)) throw Error("Raw hidden controls reached the displayed report");
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/report`);
  const originalNarrative = page.getByText("VI: Assess the requirement.", {
    exact: true,
  });
  await originalNarrative.waitFor();
  for (const locale of ["vi", "en"]) {
    await page.evaluate((value) => window.__locale(value), locale);
    await originalNarrative.waitFor();
  }
  if ((await page.evaluate(() => window.__fixture.reportReads)) !== 1)
    throw Error("Shell locale restarted the original report request");
  if (!process.argv.includes("--assessment-only")) {
    await page.goto(`${origin}/preparation`);
    await page.locator('[data-slot="preparation-observability"]').waitFor();
    await page.getByText("MODEL_EXECUTION", { exact: true }).waitFor();
    if ((await page.locator("body").innerText()).includes("DO_NOT_RENDER"))
      throw Error("Unsafe diagnostic content displayed");
    await page
      .getByRole("button", { name: "Load older persisted events", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        !Array.from(document.querySelectorAll("button")).some(
          (b) => b.textContent === "Load older persisted events",
        ),
    );
    await page.evaluate(() =>
      window.__preparationStream.onerror?.(new Event("error")),
    );
    await page.getByText("Reconnecting", { exact: false }).first().waitFor();
    await page.evaluate(() => window.__preparationState("PAUSED"));
    await page
      .getByRole("button", { name: "Resume preparation", exact: true })
      .waitFor();
    if (
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      )
    )
      throw Error("Mobile Preparation overflows");
    await page.evaluate(() => window.__locale("vi"));
    await page
      .getByText("Preparation đã chọn — run canonical", { exact: true })
      .waitFor();
  }
  await page.goto(`${origin}/catalog`);
  const grouping = JSON.parse(
    readFileSync(
      "apps/web/src/public/assets/mocks/rule-grouping-review.json",
      "utf8",
    ),
  );
  const firstRule = grouping.ruleCatalog.vi.rules[0];
  const originalRule = page.getByText(firstRule.concept, { exact: true });
  await originalRule.waitFor();
  await page.evaluate(() => window.__locale("vi"));
  await originalRule.waitFor();
  await page.evaluate(() => window.__locale("en"));
  await originalRule.waitFor();
  const run = page.getByRole("button", { name: "Run selected rules" });
  await page.locator("[data-rule-id] [role=checkbox]").first().click();
  await run.click();
  await page.waitForFunction(
    () => window.__fixture.auditSubmissions.length === 1,
  );
  if (errors.length) throw Error(JSON.stringify(errors));
  console.log(
    JSON.stringify({
      mobile: true,
      reportEN_VI_EN: true,
      preparationDiagnosticsHistoryMobileENVI:
        !process.argv.includes("--assessment-only"),
      canonicalCatalogSubmission: true,
      consoleErrors: 0,
      http: "isolated fixture; actual React components",
    }),
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
