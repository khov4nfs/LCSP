import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { LOCALES } from "@lcsp/contracts/shared";

import { tryClaimCrossTabDelivery } from "./notification-tab-sync";
import { formatRelativeNotificationTime } from "./relative-time";

test("tryClaimCrossTabDelivery claims once within TTL window across simulated tabs", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://lcsp.example.test/workspace",
  });
  const previousWindow = globalThis.window;
  (globalThis as { window: unknown }).window = dom.window;

  try {
    const claimId = "assessment-1:request-1";
    assert.equal(tryClaimCrossTabDelivery(claimId, 1_000), true);
    // Sibling tab within 30s TTL must not duplicate toast/desktop alert.
    assert.equal(tryClaimCrossTabDelivery(claimId, 10_000), false);
    // Distinct request ID still delivers.
    assert.equal(tryClaimCrossTabDelivery("assessment-1:request-2", 10_000), true);
    // Expired claim can be re-claimed after TTL.
    assert.equal(tryClaimCrossTabDelivery(claimId, 35_000), true);
  } finally {
    (globalThis as { window: unknown }).window = previousWindow;
  }
});

test("formatRelativeNotificationTime renders localized EN and VI buckets", () => {
  const base = Date.parse("2026-12-04T12:00:00.000Z");
  assert.equal(
    formatRelativeNotificationTime("2026-12-04T11:59:30.000Z", LOCALES[0], base),
    "Just now",
  );
  assert.equal(
    formatRelativeNotificationTime("2026-12-04T11:55:00.000Z", LOCALES[1], base),
    "5 phút trước",
  );
  assert.equal(
    formatRelativeNotificationTime("2026-12-04T09:00:00.000Z", LOCALES[0], base),
    "3h ago",
  );
  assert.equal(
    formatRelativeNotificationTime("2026-12-02T12:00:00.000Z", LOCALES[1], base),
    "2 ngày trước",
  );
});
