import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  buildBadgedFaviconDataUrl,
  createTabNotificationController,
} from "./tab-notification-badge";

test("buildBadgedFaviconDataUrl renders SVG badge with count and caps at 9+", () => {
  assert.equal(buildBadgedFaviconDataUrl(0), "/brand/lcsp-mark-light.svg");

  const one = buildBadgedFaviconDataUrl(1);
  assert.ok(one.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.ok(decodeURIComponent(one).includes(">1</text>"));

  const capped = buildBadgedFaviconDataUrl(14);
  assert.ok(decodeURIComponent(capped).includes(">9+</text>"));
});

test("createTabNotificationController updates title and favicon and restores originals on clear", () => {
  const dom = new JSDOM(
    '<!doctype html><html><head><title>LCSP</title><link rel="icon" href="/brand/lcsp-mark-light.svg" /></head><body></body></html>',
  );
  const previousDocument = globalThis.document;
  (globalThis as { document: Document }).document = dom.window.document;

  try {
    const controller = createTabNotificationController();
    controller.show(2, "(2) Cần thêm thông tin — LCSP");

    assert.equal(dom.window.document.title, "(2) Cần thêm thông tin — LCSP");
    const icon = dom.window.document.querySelector('link[rel~="icon"]');
    assert.ok(
      icon?.getAttribute("href")?.startsWith("data:image/svg+xml;charset=utf-8,"),
    );

    controller.clear();
    assert.equal(dom.window.document.title, "LCSP");
    assert.equal(icon?.getAttribute("href"), "/brand/lcsp-mark-light.svg");
  } finally {
    (globalThis as { document: Document | undefined }).document =
      previousDocument;
  }
});
