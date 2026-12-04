import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
const { Client } = createRequire(import.meta.url)("pg");
const target = new URL(process.env.BILLING_CAUSATION_MIGRATION_TEST_URL ?? "");
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/lcsp_billing_s7_test");
const migration = new URL(
  "../prisma/migrations/20261204000000_billing_inline_tool_causation/migration.sql",
  import.meta.url,
);
for (const invalid of [false, true])
  test(`tool causation migration ${invalid ? "rejects cross-run or cross-invocation history" : "preserves ambiguity, exact origin sets and legacy row history"}`, async () => {
    const db = new Client({ connectionString: target.toString() });
    await db.connect();
    const schema = `causation_${randomUUID().replaceAll("-", "")}`;
    try {
      await db.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}",public;
   CREATE TABLE "BillableInvocationAdmission" (id text PRIMARY KEY,"invocationId" text,"runId" text);
   CREATE TABLE "WorkerToolCallCausation" (id text,"admissionId" text,"invocationId" text,"runId" text,"toolCallId" text);
   CREATE TABLE "AuditEvent" (id text PRIMARY KEY,"eventType" text,"resourceId" text,"correlationId" text,payload jsonb,"createdAt" timestamptz);
   INSERT INTO "BillableInvocationAdmission" VALUES ('a1','inv-1','run-1'),('a2','inv-2','run-1'),('a3','inv-3','run-2');
   INSERT INTO "WorkerToolCallCausation" VALUES ('c1','a1','inv-1','run-1','tool-shared'),('c2','a1','inv-1','run-1','tool-one'),('c3','a2','inv-2','run-1','tool-shared'),('c4','a3','inv-3','run-2','tool-shared');`);
      if (invalid)
        await db.query(
          `UPDATE "WorkerToolCallCausation" SET "runId"='foreign-run' WHERE id='c1'`,
        );
      const apply = () =>
        existsSync(migration)
          ? db.query(readFileSync(migration, "utf8"))
          : db.query("SELECT 1");
      if (invalid) {
        await assert.rejects(apply(), /unbound tool-call causation/);
        await db.query("ROLLBACK");
        assert.equal(
          (
            await db.query(
              'SELECT count(*)::int AS n FROM "WorkerToolCallCausation"',
            )
          ).rows[0].n,
          4,
        );
        return;
      }
      await apply();
      const rows = (
        await db.query(
          'SELECT * FROM "BillableInvocationAdmission" ORDER BY id',
        )
      ).rows;
      assert.deepEqual(rows[0].emittedToolCallIds, ["tool-one", "tool-shared"]);
      assert.deepEqual(rows[1].emittedToolCallIds, ["tool-shared"]);
      assert.deepEqual(rows[2].emittedToolCallIds, ["tool-shared"]);
      assert.equal(
        (
          await db.query(
            `SELECT "invocationId" FROM "BillableInvocationAdmission" WHERE "runId"='run-1' AND 'tool-shared'=ANY("emittedToolCallIds")`,
          )
        ).rowCount,
        2,
      );
      assert.equal(
        (await db.query('SELECT count(*)::int AS n FROM "AuditEvent"')).rows[0]
          .n,
        3,
      );
      assert.equal(
        (
          await db.query(
            `SELECT sum(jsonb_array_length(payload->'legacyToolCallCausation'))::int AS n FROM "AuditEvent"`,
          )
        ).rows[0].n,
        4,
      );
      assert.equal(
        (
          await db.query(
            `SELECT to_regclass('"${schema}"."WorkerToolCallCausation"') AS name`,
          )
        ).rows[0].name,
        null,
      );
    } finally {
      await db.query("ROLLBACK");
      await db.query(
        `SET search_path TO public; DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      );
      await db.end();
    }
  });
