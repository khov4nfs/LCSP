import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
const { Client } = createRequire(import.meta.url)("pg");
const target = new URL(process.env.BILLING_RUNTIME_MIGRATION_TEST_URL ?? "");
// Destructive fixture DDL is restricted to random schemas in this explicit test database.
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/lcsp_billing_s2b_final_test");
const migration = new URL("../prisma/migrations/20261203190000_billing_inline_runtime_state/migration.sql", import.meta.url);
for (const orphan of [false, true]) {
  test(`runtime retirement ${orphan ? "rolls back unbound history" : "preserves budget, attempts and evaluation without extra tables"}`, async () => {
    const db = new Client({ connectionString: target.toString() });
    await db.connect();
    const schema = `runtime_${randomUUID().replaceAll("-", "")}`;
    try {
      await db.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}";
        CREATE TABLE "RuleSetPreparationRun" (id text PRIMARY KEY);
        CREATE TABLE "BillableInvocationAdmission" (id text PRIMARY KEY, "invocationId" text UNIQUE);
        CREATE TABLE "RunSafetyBudget" ("runId" text PRIMARY KEY, fingerprint text, envelope jsonb, stopped text, "createdAt" timestamptz, "updatedAt" timestamptz);
        CREATE TABLE "RunSafetyAttempt" ("runId" text, "attemptId" text, state text, identity jsonb, "inputExposure" bigint, "outputExposure" bigint, usage jsonb, history jsonb);
        CREATE TABLE "ModelOutputEvaluation" (id text, "invocationId" text, "admissionId" text, "evaluationState" text, "evaluatedAt" timestamptz);
        INSERT INTO "RuleSetPreparationRun" VALUES ('run');
        INSERT INTO "BillableInvocationAdmission" VALUES ('admission','invocation');
        INSERT INTO "RunSafetyBudget" VALUES ('run','fingerprint','{"schema_version":3}',NULL,now(),now());
        INSERT INTO "RunSafetyAttempt" VALUES ('run','invocation','OUTCOME_UNKNOWN','{}',9007199254740993,5,NULL,'[]');
        INSERT INTO "ModelOutputEvaluation" VALUES ('evaluation','invocation','admission','DOMAIN_REJECTED',now());`);
      if (orphan) await db.query(`INSERT INTO "RunSafetyBudget" VALUES ('missing','fp','{}',NULL,now(),now())`);
      const migrate = () => existsSync(migration) ? db.query(readFileSync(migration, "utf8")) : db.query("SELECT 1");
      if (orphan) {
        await assert.rejects(migrate(), /unbound runtime history/);
        await db.query("ROLLBACK");
        assert.equal((await db.query(`SELECT count(*)::int AS n FROM "RunSafetyBudget"`)).rows[0].n, 2);
        return;
      }
      await migrate();
      assert.equal((await db.query(`SELECT to_regclass('"RunSafetyBudget"') AS n`)).rows[0].n, null);
      assert.equal((await db.query(`SELECT to_regclass('"RunSafetyAttempt"') AS n`)).rows[0].n, null);
      assert.equal((await db.query(`SELECT to_regclass('"ModelOutputEvaluation"') AS n`)).rows[0].n, null);
      const run = (await db.query(`SELECT "runSafetyState" FROM "RuleSetPreparationRun"`)).rows[0].runSafetyState;
      assert.equal(run.fingerprint, "fingerprint");
      assert.equal(run.attempts[0].state, "OUTCOME_UNKNOWN");
      assert.equal(run.attempts[0].inputExposure, "9007199254740993");
      assert.equal(run.attempts[0].usage, null);
      const admission = (await db.query(`SELECT "outputEvaluation" FROM "BillableInvocationAdmission"`)).rows[0];
      assert.equal(admission.outputEvaluation.evaluationState, "DOMAIN_REJECTED");
    } finally {
      await db.query("ROLLBACK");
      await db.query(`SET search_path TO public; DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await db.end();
    }
  });
}
