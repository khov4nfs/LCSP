import assert from "node:assert/strict";
import { test } from "node:test";

import { releaseStuckAdmissions } from "./dev-release-stuck-admissions.mjs";

test("only stale unresolved, unsettled admissions are selected and nothing happens when none exist", async () => {
  let where;
  const prisma = {
    billableInvocationAdmission: {
      findMany: async (args) => {
        where = args.where;
        return [];
      },
    },
  };
  const now = new Date("2026-11-28T15:00:00Z");
  const result = await releaseStuckAdmissions({ prisma, staleMinutes: 2, now });
  assert.deepEqual(result, { released: [] });
  assert.deepEqual(where.state.in, [
    "IN_FLIGHT",
    "DISPATCH_UNKNOWN",
    "OUTCOME_UNKNOWN",
  ]);
  assert.equal(where.settledAt, null);
  assert.equal(where.updatedAt.lt.toISOString(), "2026-11-28T14:58:00.000Z");
});

test("development cleanup closes inline case metadata without a retired case-table delegate", async () => {
  const writes = [];
  const prisma = {
    billableInvocationAdmission: {
      findMany: async () => [{ id: "stale-invocation", state: "DISPATCH_UNKNOWN" }],
      updateMany: args => { writes.push(args); return Promise.resolve({ count: 1 }); },
    },
    $executeRaw: (sql, ...values) => { writes.push({ sql: sql.join("?"), values }); return Promise.resolve(1); },
    $transaction: operations => Promise.all(operations),
  };
  const result = await releaseStuckAdmissions({ prisma });
  assert.equal(result.released.length, 1);
  assert.match(writes[1].sql, /reconciliationData/);
  assert.deepEqual(writes[1].values.at(-1), ["stale-invocation"]);
});
