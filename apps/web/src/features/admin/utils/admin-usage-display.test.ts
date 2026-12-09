import assert from "node:assert/strict";
import test from "node:test";
import { formatUsageErrorRate } from "./admin-usage-display";

test("formatUsageErrorRate preserves one decimal place for sub-percent failures", () => {
  assert.equal(formatUsageErrorRate(2014, 8, "en"), "0.4%");
  assert.equal(formatUsageErrorRate(100, 0, "en"), "0%");
  assert.equal(formatUsageErrorRate(0, 0, "en"), "—");
});
