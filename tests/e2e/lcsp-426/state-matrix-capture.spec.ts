import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { test } from "@playwright/test";

/**
 * Isolated capture for the state matrix (rows R158..R171): PanelState and StatusBadge are shared components
 * with no single route that shows every state/tone, so a tsx script renders them to static HTML which is
 * injected into a real app page (production stylesheets, tokens and fonts).
 */
const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];
const kind = process.env.CAPTURE_KIND === "before" ? "before" : "after";
const ROWS = Array.from({ length: 14 }, (_, i) => `R${158 + i}`);

function renderMarkup(): string {
  return execFileSync(
    process.execPath,
    ["--import", "tsx", "tests/support/render-state-matrix.tsx"],
    {
      cwd: "apps/web",
      env: { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.test.json" },
      encoding: "utf8",
    },
  );
}

for (const vp of WIDTHS) {
  test(`state matrix capture ${kind} @${vp.width}`, async ({ page, baseURL }) => {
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
    for (const row of ROWS) {
      const dir = `docs/implementation/lcsp-426/evidence/${row}`;
      mkdirSync(dir, { recursive: true });
      const target = page.locator(`[data-capture-row="${row}"]`);
      const box = await target.boundingBox();
      // A row that renders nothing (the base Populated state has no summary card) has no pixels to capture.
      if (!box || box.width === 0 || box.height === 0) continue;
      await target.screenshot({ path: `${dir}/${kind}-${vp.width}.png` });
    }
  });
}
