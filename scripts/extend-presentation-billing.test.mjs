import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAdditionalTopups } from "./extend-presentation-billing.mjs";
test("funding expansion has 200 unique successful scenarios and 80 recent payments without future timestamps", () => {
  const users = Array.from({ length: 10 }, (_, i) => `user-${i}`),
    now = new Date("2026-12-06T15:00:00Z"),
    rows = buildAdditionalTopups(users, now);
  assert.equal(rows.length, 200);
  assert.equal(new Set(rows.map((r) => r.id)).size, 200);
  assert.deepEqual(rows, buildAdditionalTopups(users, now));
  assert.equal(
    rows.filter((r) => r.createdAt >= new Date(now.getTime() - 7 * 86400000))
      .length,
    80,
  );
  assert.equal(
    rows.filter((r) => r.createdAt >= new Date(now.getTime() - 30 * 86400000))
      .length,
    140,
  );
  for (const u of users)
    assert.equal(rows.filter((r) => r.userId === u).length, 20);
  assert.ok(
    rows.every(
      (r) =>
        r.amount >= 10000n &&
        r.createdAt <= now &&
        r.createdAt >= new Date("2026-08-01"),
    ),
  );
  assert.throws(() => buildAdditionalTopups([]));
});
