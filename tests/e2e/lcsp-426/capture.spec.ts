import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { CAPTURES } from "./capture-routes";

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];
const kind = process.env.CAPTURE_KIND ?? "after";
const rows = (process.env.CAPTURE_ROWS ?? "").split(",").filter(Boolean);

for (const rowId of rows) {
  for (const vp of WIDTHS) {
    test(`capture ${rowId} ${kind} @${vp.width}`, async ({ page, baseURL }) => {
      const spec = CAPTURES[rowId];
      expect(spec, `no capture spec for ${rowId}`).toBeTruthy();
      await page.setViewportSize(vp);
      await page.context().addCookies([
        { name: "lcsp_session", value: "billing-e2e-customer", url: baseURL!, httpOnly: true, sameSite: "Lax" },
      ]);
      await spec.setup?.(page);
      await page.goto(spec.path);
      await page.waitForLoadState("networkidle");
      const dir = `docs/implementation/lcsp-426/evidence/${rowId}`;
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: `${dir}/${kind}-${vp.width}.png`, fullPage: true });
      // No horizontal overflow at any viewport.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "horizontal overflow").toBeLessThanOrEqual(0);
    });
  }
}
