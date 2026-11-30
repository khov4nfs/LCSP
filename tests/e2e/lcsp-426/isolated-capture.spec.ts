import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { test } from "@playwright/test";

/**
 * Isolated capture for components that no production page mounts (matrix row R150, `SelectableRuleList`).
 * The component is server-rendered to static HTML by a tsx script and injected into a real app page so it
 * picks up the production stylesheets, tokens and fonts.
 */
const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];
const kind = process.env.CAPTURE_KIND === "before" ? "before" : "after";

function renderMarkup(): string {
  return execFileSync(
    process.execPath,
    ["--import", "tsx", "tests/support/render-selectable-rule-list.tsx"],
    {
      cwd: "apps/web",
      env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.test.json" },
      encoding: "utf8",
    },
  );
}

for (const vp of WIDTHS) {
  test(`isolated capture R150 ${kind} @${vp.width}`, async ({ page, baseURL }) => {
    await page.setViewportSize(vp);
    await page.context().addCookies([
      { name: "lcsp_session", value: "billing-e2e-customer", url: baseURL!, httpOnly: true, sameSite: "Lax" },
    ]);
    await page.goto("/assessments");
    await page.waitForLoadState("networkidle");
    const markup = renderMarkup();
    await page.evaluate((html) => {
      document.body.innerHTML = `<div style="padding:24px;max-width:1208px;margin:0 auto">${html}</div>`;
    }, markup);
    const dir = "docs/implementation/lcsp-426/evidence/R150";
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: `${dir}/${kind}-${vp.width}.png`, fullPage: true });
  });
}
