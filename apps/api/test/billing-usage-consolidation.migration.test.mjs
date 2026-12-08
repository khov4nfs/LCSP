import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
const { Client } = createRequire(import.meta.url)("pg");
const target = new URL(process.env.BILLING_USAGE_MIGRATION_TEST_URL ?? "");
// Only clone structures in this dedicated test database; never load application dotenv.
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/lcsp_billing_s2a_test");
const migration = new URL("../prisma/migrations/20261203183000_billing_consolidate_usage/migration.sql", import.meta.url);
test("consolidation preserves telemetry identity, isolates money, and keeps settlement immutable", async () => {
  const db = new Client({ connectionString: target.toString() });
  await db.connect();
  const schema = `usage_merge_${randomUUID().replaceAll("-", "")}`;
  try {
    await db.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}", public`);
    await db.query("SET timezone TO 'Asia/Ho_Chi_Minh'");
    await db.query(`CREATE TABLE "LlmUsageEvent" (LIKE public."LlmUsageEvent" INCLUDING ALL);
      CREATE TABLE "ModelUsageReceipt" (LIKE public."ModelUsageReceipt" INCLUDING ALL);
      CREATE TABLE "User" (id text PRIMARY KEY); CREATE TABLE "Assessment" (id text PRIMARY KEY);
      CREATE FUNCTION prevent_model_usage_receipt_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$;
      CREATE TRIGGER "ModelUsageReceipt_immutable" BEFORE UPDATE OR DELETE ON "ModelUsageReceipt" FOR EACH ROW EXECUTE FUNCTION prevent_model_usage_receipt_mutation();
      INSERT INTO "LlmUsageEvent" (id,provider,model,"invocationId","chargedMicrocredits","referenceCostSnapshot","createdAt","inputTokens","cachedInputTokens")
        VALUES ('legacy','p','m','same-call',9007199254740993,'{"keep":"history"}','2026-12-03 00:00:00',12,3);
      INSERT INTO "User" VALUES ('owner');
      INSERT INTO "LlmUsageEvent" (id,"userId",provider,model,"invocationId") VALUES ('unknown','owner','p','m','same-call');
      INSERT INTO "ModelUsageReceipt" (id,"admissionId","invocationId","providerCompletionState","operationType","runtimePolicyVersion","debitedMicrocredits","chargedMicrocredits")
        VALUES ('financial','admission','same-call','COMPLETED','ROOT','v1',17,17);`);
    if (existsSync(migration)) await db.query(readFileSync(migration, "utf8"));
    assert.equal((await db.query(`SELECT to_regclass('"${schema}"."LlmUsageEvent"') AS name`)).rows[0].name, null);
    const telemetry = (await db.query(`SELECT * FROM "ModelUsageReceipt" WHERE "telemetryEventId"='legacy'`)).rows[0];
    assert.equal(telemetry.telemetryEventId, "legacy");
    assert.equal(telemetry.observedInvocationId, "same-call");
    assert.equal(telemetry.admissionId, null);
    assert.equal(telemetry.operationType, null);
    assert.equal(telemetry.totalTokens, null);
    assert.equal(telemetry.inputTokens, "12");
    assert.equal(telemetry.cachedInputTokens, "3");
    const unknown = (await db.query(`SELECT * FROM "ModelUsageReceipt" WHERE "telemetryEventId"='unknown'`)).rows[0];
    assert.equal(unknown.totalTokens, null);
    assert.equal(unknown.inputTokens, null);
    assert.equal(unknown.observedInvocationId, "same-call");
    assert.equal(telemetry.createdAt.toISOString(), "2026-12-03T00:00:00.000Z");
    assert.equal(telemetry.observedChargeMicrocredits, "9007199254740993");
    assert.equal(telemetry.debitedMicrocredits, "0");
    assert.equal(telemetry.chargedMicrocredits, "0");
    assert.deepEqual(telemetry.referenceCostSnapshot, {keep:"history"});
    assert.equal((await db.query(`SELECT SUM("chargedMicrocredits")::text AS n FROM "ModelUsageReceipt"`)).rows[0].n, "17");
    await db.query(`UPDATE "ModelUsageReceipt" SET "attemptStatus"='COMPLETED', "assessmentId"=NULL WHERE "telemetryEventId"='legacy'`);
    await assert.rejects(db.query(`UPDATE "ModelUsageReceipt" SET "recordKind"='SETTLEMENT' WHERE "telemetryEventId"='legacy'`));
    await assert.rejects(db.query(`UPDATE "ModelUsageReceipt" SET "debitedMicrocredits"=1 WHERE "telemetryEventId"='legacy'`));
    await assert.rejects(db.query(`UPDATE "ModelUsageReceipt" SET "chargedMicrocredits"=999 WHERE id='financial'`));
    await assert.rejects(db.query(`DELETE FROM "ModelUsageReceipt" WHERE id='financial'`));
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM "ModelUsageReceipt"`)).rows[0].n, 3);
  } finally {
    await db.query("ROLLBACK");
    await db.query(`SET search_path TO public; DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.end();
  }
});
