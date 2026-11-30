import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
// Why: Root tsconfig uses NodeNext moduleResolution which requires explicit .js extensions on relative imports.
// How: Append .js to the relative import path for capture-routes.
import { CAPTURES } from "./capture-routes.js";

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];
const MAX_CAPTURE_HEIGHT = 4000;
const MAX_CLIP_ENTRIES = 20;

const CAPTURE_KINDS = { before: "before", after: "after" } as const;
type CaptureKind = (typeof CAPTURE_KINDS)[keyof typeof CAPTURE_KINDS];

function resolveCaptureKind(raw: string | undefined): CaptureKind {
  const value = raw ?? CAPTURE_KINDS.after;
  const match = Object.values(CAPTURE_KINDS).find((kind) => kind === value);
  if (!match) {
    throw new Error(
      `CAPTURE_KIND must be one of ${Object.values(CAPTURE_KINDS).join(", ")}; received "${value}"`,
    );
  }
  return match;
}

const kind = resolveCaptureKind(process.env.CAPTURE_KIND);
const rows = (process.env.CAPTURE_ROWS ?? "").split(",").filter(Boolean);

/**
 * The workspace shell scrolls inside its own container, so `fullPage` alone only
 * captures one viewport height. Measure the tallest inner scroll container and
 * report how tall the viewport must be for all of its content to be visible.
 */
async function requiredViewportHeight(page: Page): Promise<number> {
  return page.evaluate(() => {
    let needed = window.innerHeight;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
      const overflowY = getComputedStyle(el).overflowY;
      if (overflowY !== "auto" && overflowY !== "scroll") continue;
      if (el.scrollHeight <= el.clientHeight + 1) continue;
      const chrome = window.innerHeight - el.clientHeight;
      needed = Math.max(needed, el.scrollHeight + Math.max(chrome, 0));
    }
    return needed;
  });
}

/** Inner horizontal clipping that the document-level overflow check cannot see. */
async function collectInnerClips(page: Page, limit: number) {
  return page.evaluate((cap) => {
    const clipping = new Set(["hidden", "clip", "auto", "scroll"]);
    const found: Array<{
      tag: string;
      className: string;
      overflowX: string;
      scrollWidth: number;
      clientWidth: number;
    }> = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
      if (found.length >= cap) break;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (!clipping.has(style.overflowX)) continue;
      if (el.scrollWidth <= el.clientWidth + 1) continue;
      const rect = el.getBoundingClientRect();
      // Skip zero/1px-wide visually hidden helpers (e.g. native select inputs).
      if (rect.width <= 1 || rect.height <= 1) continue;
      found.push({
        tag: el.tagName.toLowerCase(),
        className: String(el.getAttribute("class") ?? "").slice(0, 120),
        overflowX: style.overflowX,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      });
    }
    return found;
  }, limit);
}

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
      await spec.afterLoad?.(page);
      // Hide the Next.js dev indicator so it never appears in evidence.
      await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });

      // Grow the viewport height (capture only) so inner scroll containers show fully.
      const needed = Math.min(await requiredViewportHeight(page), MAX_CAPTURE_HEIGHT);
      if (needed > vp.height) {
        await page.setViewportSize({ width: vp.width, height: needed });
        await page.waitForTimeout(300);
        // Re-measure once: layout may change with the taller viewport.
        const again = Math.min(await requiredViewportHeight(page), MAX_CAPTURE_HEIGHT);
        if (again > needed) {
          await page.setViewportSize({ width: vp.width, height: again });
          await page.waitForTimeout(300);
        }
      }

      const dir = `docs/implementation/lcsp-426/evidence/${rowId}`;
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: `${dir}/${kind}-${vp.width}.png`, fullPage: true });

      // Inner clipping is recorded, not asserted: baseline defects are expected.
      const clips = await collectInnerClips(page, MAX_CLIP_ENTRIES);
      const clipJson = JSON.stringify(clips, null, 2);
      writeFileSync(`${dir}/${kind}-${vp.width}.clip.json`, `${clipJson}\n`);
      await test.info().attach(`inner-clip-${kind}-${vp.width}.json`, {
        body: clipJson,
        contentType: "application/json",
      });

      // No document-level horizontal overflow at any viewport (weak evidence on its own).
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "horizontal overflow").toBeLessThanOrEqual(0);
    });
  }
}
