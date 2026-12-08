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
      await page.getByRole("tab", {name:"Tổng quan",exact:true}).click();
      await page.getByRole("button", {name:"Credit đã trừ",exact:true}).click();
      await expect(page.getByRole("tab")).toHaveCount(3);
      await expect(page.getByRole("heading", {name:"Credit đã trừ theo thời gian",exact:true})).toBeVisible();
      await page.screenshot({path:`/private/tmp/usage-clear-overview-${width}-${theme}.png`,fullPage:true});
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
      const filterButton = page.getByRole("button", { name: "Bộ lọc", exact: true });
      await expect(filterButton).toBeVisible();
      const before = await page.getByRole("tab", { name: "Tổng quan", exact: true }).boundingBox();
      await filterButton.click();
      const filters = page.getByRole("dialog", { name: "Bộ lọc", exact: true });
      await expect(filters).toBeVisible();
      await expect(filters.locator("input").first()).toBeFocused();
      await expect(filters.getByLabel("Email người dùng", { exact: true })).toHaveAttribute("type", "email");
      await expect(filters.locator('[name="userId"], [name="runId"]')).toHaveCount(0);
      await expect(filters.getByLabel("Assessment", { exact: true }).locator('option[value="assessment-a"]')).toHaveText("Demo assessment");
      const during = await page.locator('[role="tab"]').first().boundingBox();
      assert.ok(Math.abs(before.y - during.y) <= 1, "Opening filters must not shift chart tabs");
      const requestCount = await page.evaluate(() => window.__usageRequests.length);
      await filters.locator('[name="model"]').fill("unsaved-filter-draft");
      await checkVisibleTextContrast(page, '[role="dialog"]');
      await page.keyboard.press("Escape");
      await expect(filters).toHaveCount(0);
      await expect(filterButton).toBeFocused();
      const after = await page.getByRole("tab", { name: "Tổng quan", exact: true }).boundingBox();
      assert.ok(Math.abs(before.y - after.y) <= 1, "Filter modal must not shift the dashboard");
      assert.equal(await page.evaluate(() => window.__usageRequests.length), requestCount, "Cancel must not apply draft filters");
      await filterButton.click();
      await expect(filters.locator('[name="model"]')).not.toHaveValue("unsaved-filter-draft");
      await filters.getByRole("button", { name: /Áp dụng/ }).click();
      await expect(filters).toHaveCount(0);
      await expect(filterButton).toBeFocused();
      // Charts operate on full-period aggregates; only the active tab occupies vertical space.
      await expect(page.getByRole("tab", { name: "Tổng quan", exact: true })).toBeVisible();
      await page.getByRole("tab", { name: "Tổng quan", exact: true }).click();
      await expect(page.getByTestId("usage-trend")).toBeVisible();
      const overview = page.getByRole("tabpanel", { name: "Tổng quan", exact: true });
      await expect(overview.getByRole("heading", { name: "Model sử dụng nhiều nhất", exact: true })).toHaveCount(0);
      if (width >= 1024) {
        const trend = await overview.getByTestId("usage-trend").boundingBox();
        const users = await overview.getByRole("heading", { name: "Người dùng sử dụng nhiều nhất", exact: true }).locator("..").boundingBox();
        assert.ok(Math.abs(trend.y - users.y) <= 1, "Token trend and top users must share one desktop row");
      }

      await page.getByRole("button", { name: "Credit đã trừ", exact: true }).click();
      await page.getByRole("button", { name: "Tổng token", exact: true }).click();
      await page.getByRole("tab", { name: "Phân tích", exact: true }).click();
      await page.getByLabel("Phân bổ theo", {exact:true}).selectOption("USER");
      await page.getByRole("tabpanel",{name:"Phân tích",exact:true}).getByTestId("usage-column-chart").screenshot({path:`/private/tmp/usage-user-columns-${width}-${theme}.png`});
      await expect(page.getByRole("table", { name: "Người dùng sử dụng nhiều nhất", exact: true })).toBeVisible();
      await expect(page.getByRole("table", {name:"Người dùng sử dụng nhiều nhất",exact:true}).locator("thead th").first()).toHaveText("Người dùng");
      await page.getByRole("tabpanel", { name: "Phân tích", exact: true }).getByRole("button", { name: /qa-1@example.com:/ }).first().click();
      await expect(page.getByRole("tab", { name: "Lịch sử", exact: true })).toHaveAttribute("aria-selected", "true");
      assert.ok(await page.evaluate(() => window.__usageRequests.some((url) => url.includes("userEmail=qa-1%40example.com"))));
      await filterButton.click();
      await expect(filters.getByLabel("Email người dùng", { exact: true })).toHaveValue("qa-1@example.com");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Bỏ bộ lọc phạm vi", exact: true }).click();
      await page.getByRole("tab", { name: "Phân tích", exact: true }).click();
      await page.getByLabel("Phân bổ theo", { exact: true }).selectOption("AGENT_ROLE");
      // Reload must preserve the analysis task and selected dimension, not reset to overview.
      await page.reload();
      await page.evaluate(t=>document.documentElement.classList.toggle("dark",t==="dark"),theme);
      await settleTheme(page);
      await checkVisibleTextContrast(page);
      await expect(page.getByRole("tab",{name:"Phân tích",exact:true})).toHaveAttribute("aria-selected","true");
      await expect(page.getByLabel("Phân bổ theo",{exact:true})).toHaveValue("AGENT_ROLE");
      const agentTable = page.getByRole("table", { name: "Mức sử dụng theo agent", exact: true });
      await expect(agentTable).toBeVisible();
      await page.screenshot({path:`/private/tmp/usage-wide-analysis-${width}-${theme}.png`,fullPage:true});
      assert.equal(await agentTable.locator("..").evaluate(el => el.scrollWidth > el.clientWidth + 1), false, "Rankings must fit without an internal horizontal scrollbar");
      const agentChart=page.getByTestId("usage-donut-chart").filter({visible:true});
      await expect(agentChart.getByRole("button", {name:/^Lập luận đánh giá: 0/})).toBeVisible();
      assert.equal(await agentChart.getByRole("group").evaluate(el => el.scrollHeight > el.clientHeight + 1),false,"Category legends must not be height-capped");
      await agentChart.screenshot({path:`/private/tmp/usage-donut-${width}-${theme}.png`});
      await expect(agentTable.getByRole("button", {name:"Lập luận đánh giá",exact:true})).toBeVisible();
      await agentTable.locator("..").screenshot({path:`/private/tmp/admin-usage-agents-${width}-${theme}.png`});
      await expect(agentTable.getByRole("button", {name:"Điều phối đánh giá",exact:true})).toBeVisible();
      await agentTable.getByRole("button", {name:"Điều phối đánh giá",exact:true}).click();
      await expect(page.getByRole("tab", {name:"Lịch sử",exact:true})).toHaveAttribute("aria-selected","true");
      assert.ok(await page.evaluate(() => window.__usageRequests.some(url => url.includes("agentRole=assessment-root") && !url.includes("model=assessment-root"))));
      await filterButton.click();
      await expect(filters.getByLabel("Vai trò tác nhân",{exact:true})).toHaveValue("assessment-root");
      await page.keyboard.press("Escape");
      await page.getByRole("button", {name:"Bỏ bộ lọc phạm vi",exact:true}).click();
      await page.getByRole("tab", {name:"Phân tích",exact:true}).click();
      await page.getByLabel("Phân bổ theo", { exact: true }).selectOption("PROVIDER");
      await expect(page.getByRole("table", { name: "Mức sử dụng theo provider", exact: true })).toBeVisible();
      await page.getByLabel("Phân bổ theo", { exact: true }).selectOption("FEATURE");
      await expect(page.getByRole("table", { name: "Mức sử dụng theo tính năng", exact: true })).toBeVisible();
      await page.getByRole("tab", { name: "Tổng quan", exact: true }).click();
      await page.getByLabel("Nhóm thời gian", { exact: true }).selectOption("MONTH");
      await page.getByRole("button", { name: "Credit đã trừ", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Credit đã trừ theo thời gian", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Tổng token", exact: true }).click();
      await page.getByRole("tab", { name: "Lịch sử", exact: true }).click();
      await page.getByLabel("Assessment", { exact: true }).selectOption("assessment-a");
      assert.ok(await page.evaluate(()=>window.__usageRequests.some(url=>url.includes("assessmentId=assessment-a"))));
      const inspect = page
        .getByRole("button", { name: /Chi tiết lượt gọi/ })
        .first();
      await expect(inspect).toHaveText("");
      await expect(inspect.locator("svg")).toHaveCount(1);
      await inspect.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByRole("dialog").getByText("Suy luận từ ngữ cảnh thực thi", { exact: true })).toBeVisible();
      await expect(page.getByRole("dialog").getByText("Khôi phục từ sự kiện runtime", { exact: true })).toBeVisible();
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
      `Chrome ${width}: usage charts, three tabs, user drilldown, detail dialog, light/dark and overflow PASS`,
    );
  }
  {
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    await page.goto(`http://127.0.0.1:${server.address().port}/?locale=en`);
    await page.getByRole("tab",{name:"Analysis",exact:true}).click();
    await page.getByLabel("Group by",{exact:true}).selectOption("USER");
    await expect(page.getByLabel("Group by",{exact:true}).locator('option[value="USER"]')).toHaveText("User");
    await expect(page.getByRole("table",{name:"Top users",exact:true}).locator("thead th").first()).toHaveText("User");
    await expect(page.getByRole("tabpanel",{name:"Analysis",exact:true}).getByTestId("usage-column-chart")).toBeVisible();
    await page.getByRole("tab",{name:"History",exact:true}).click();
    await page.reload();
    await expect(page.getByRole("tab",{name:"History",exact:true})).toHaveAttribute("aria-selected","true");
    await page.close();
    console.log("Chrome: English User selector/header and user chart exception PASS");
  }
  {
    const page=await browser.newPage({viewport:{width:390,height:1000}});
    await page.goto(`http://127.0.0.1:${server.address().port}/?alerts=1`);
    await expect(page.getByRole("status").filter({hasText:"Cảnh báo sử dụng hôm nay"})).toBeVisible();
    await expect(page.getByText(/Đã đạt ngưỡng ngân sách credits:/)).toBeVisible();
    await checkVisibleTextContrast(page);
    await page.close();
    console.log("Chrome: daily credit/error warning display PASS");
  }
  for(const width of [1440,320]) {
    const page=await browser.newPage({viewport:{width,height:1000}});
    const errors=[];page.on("pageerror",error=>errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/?settings=1`);
    await page.getByRole("heading",{name:"Cài đặt cảnh báo sử dụng",exact:true}).waitFor();
    await page.getByRole("checkbox",{name:"Bật cảnh báo trên dashboard"}).check();
    await page.getByLabel("Ngân sách credits mỗi ngày",{exact:true}).fill("1.25");
    await page.getByRole("button",{name:"Lưu cài đặt cảnh báo",exact:true}).click();
    await expect(page.getByRole("status")).toHaveText("Đã lưu cài đặt cảnh báo");
    assert.equal(await page.evaluate(()=>window.__usageSettingsWrites[0].dailyCreditLimit),"1.25");
    await checkVisibleTextContrast(page);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(errors,[]);await page.close();
    console.log(`Chrome ${width}: shared warning policy form/save PASS`);
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
