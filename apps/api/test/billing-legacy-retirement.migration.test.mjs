import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

const require = createRequire(import.meta.url);
const { Client } = require("pg");
const target = new URL(process.env.BILLING_MIGRATION_TEST_URL ?? "");
// DDL is allowed only on an explicit disposable loopback test database. Never
// fall back to dotenv/DATABASE_URL, where the application keeps real local data.
assert.ok(["127.0.0.1", "localhost"].includes(target.hostname));
assert.match(target.pathname, /^\/lcsp_billing_retirement_test$/);
const client = new Client({ connectionString: target.toString() });
const sql = readFileSync(
  new URL(
    "../prisma/migrations/20261203170000_billing_retire_unused_legacy_tables/migration.sql",
    import.meta.url,
  ),
  "utf8",
);
const reservationSql = readFileSync(
  new URL(
    "../prisma/migrations/20261203173000_billing_retire_reservations/migration.sql",
    import.meta.url,
  ),
  "utf8",
);

before(async () => {
  await client.connect();
});
after(async () => {
  await client.end();
});

test("runtime policy retirement preserves each usage identity and UTC effective time", async () => {
  const schema = `billing_policy_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE SCHEMA "${schema}"`);
  await client.query(`SET search_path TO "${schema}"`);
  await client.query("SET timezone TO 'Asia/Ho_Chi_Minh'");
  try {
    await client.query(`
      CREATE TABLE "RuntimeModelPolicySnapshot" (id text PRIMARY KEY, role text,
        provider text, model text, "policyVersion" text, "effectiveAt" timestamp);
      CREATE TABLE "LlmUsageEvent" (id text PRIMARY KEY, "runtimePolicySnapshotId" text, "agentRole" text,
        CONSTRAINT "LlmUsageEvent_runtimePolicySnapshotId_fkey" FOREIGN KEY ("runtimePolicySnapshotId") REFERENCES "RuntimeModelPolicySnapshot"(id));
      INSERT INTO "RuntimeModelPolicySnapshot" VALUES ('policy','root','provider','model-v1','cfg-v1','2026-12-03 00:00:00');
      INSERT INTO "LlmUsageEvent" VALUES ('usage','policy','root'),('unknown',NULL,'root');
    `);
    const policySql = readFileSync(
      new URL(
        "../prisma/migrations/20261203180000_billing_inline_runtime_policy/migration.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await client.query(policySql);
    assert.equal(
      (
        await client.query(
          `SELECT to_regclass('"RuntimeModelPolicySnapshot"') AS name`,
        )
      ).rows[0].name,
      null,
    );
    const usage = (
      await client.query(`SELECT * FROM "LlmUsageEvent" WHERE id='usage'`)
    ).rows[0];
    assert.deepEqual(usage.effectiveRuntimeModel, {
      provider: "provider",
      model: "model-v1",
      policyVersion: "cfg-v1",
      effectiveAt: "2026-12-03T00:00:00.000Z",
    });
    assert.equal(
      (
        await client.query(
          `SELECT "effectiveRuntimeModel" FROM "LlmUsageEvent" WHERE id='unknown'`,
        )
      ).rows[0].effectiveRuntimeModel,
      null,
    );
    assert.equal(
      (await client.query(`SELECT count(*)::int AS n FROM "LlmUsageEvent"`))
        .rows[0].n,
      2,
    );
  } finally {
    await client.query("ROLLBACK");
    await client.query("SET timezone TO 'UTC'");
    await client.query("SET search_path TO public");
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  }
});

test("retirement preserves exact legacy prices and claims without leaving old tables", async () => {
  const schema = `billing_retire_${randomUUID().replaceAll("-", "")}`;
  await client.query("BEGIN");
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    // Minimal old persistence boundary with real FK behavior, decimal rates and
    // existing unrelated metadata. This verifies data movement, not source text.
    await client.query(`
      CREATE TABLE "ModelPricingSnapshot" (id text PRIMARY KEY, provider text, model text,
        "inputPricePerMillion" numeric(20,8), "outputPricePerMillion" numeric(20,8));
      CREATE TABLE "LlmUsageEvent" (id text PRIMARY KEY, "pricingSnapshotId" text,
        "referenceCostSnapshot" jsonb,
        CONSTRAINT "LlmUsageEvent_pricingSnapshotId_fkey" FOREIGN KEY ("pricingSnapshotId") REFERENCES "ModelPricingSnapshot"(id));
      CREATE TABLE "BillingReservation" (id text PRIMARY KEY);
      CREATE TABLE "BillingReservationInvocationClaim" (id text PRIMARY KEY,
        "reservationId" text REFERENCES "BillingReservation"(id), "invocationId" text,
        "authorizedChargeCredits" bigint, "createdAt" timestamp);
      INSERT INTO "ModelPricingSnapshot" VALUES ('price','provider','model',123456789012.12345678,15);
      INSERT INTO "LlmUsageEvent" VALUES ('usage','price','{"existing":"keep"}'),('unpriced',NULL,NULL);
      INSERT INTO "BillingReservation" VALUES ('reservation');
      INSERT INTO "BillingReservationInvocationClaim" VALUES ('claim','reservation','invocation',9007199254740993,now());
    `);
    await client.query(sql);
    const old = await client.query(
      `SELECT to_regclass('"ModelPricingSnapshot"') AS price, to_regclass('"BillingReservationInvocationClaim"') AS claim`,
    );
    assert.equal(old.rows[0].price, null);
    assert.equal(old.rows[0].claim, null);
    const usage = (
      await client.query(`SELECT * FROM "LlmUsageEvent" WHERE id='usage'`)
    ).rows[0];
    assert.equal(usage.referenceCostSnapshot.existing, "keep");
    assert.equal(
      usage.referenceCostSnapshot.legacyModelPricingSnapshot
        .inputPricePerMillion,
      "123456789012.12345678",
    );
    assert.equal(
      usage.referenceCostSnapshot.legacyModelPricingSnapshot.id,
      "price",
    );
    const reservation = (
      await client.query(`SELECT * FROM "BillingReservation"`)
    ).rows[0];
    assert.equal(
      reservation.legacyInvocationClaims[0].authorizedChargeCredits,
      "9007199254740993",
    );
    assert.equal(
      reservation.legacyInvocationClaims[0].invocationId,
      "invocation",
    );
    assert.equal(
      (
        await client.query(
          `SELECT "referenceCostSnapshot" FROM "LlmUsageEvent" WHERE id='unpriced'`,
        )
      ).rows[0].referenceCostSnapshot,
      null,
    );
  } finally {
    // The migration commits its own transaction; cleanup owns only this random
    // fixture schema, including when an assertion fails after the commit.
    await client.query("ROLLBACK");
    await client.query("SET search_path TO public");
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  }
});

test("reservation retirement releases holds without crediting the ledger twice and preserves history", async () => {
  const schema = `billing_holds_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE SCHEMA "${schema}"`);
  await client.query(`SET search_path TO "${schema}"`);
  try {
    await client.query(`
      CREATE TABLE "BillingWallet" (id text PRIMARY KEY, "availableCredits" bigint,
        "reservedCredits" bigint, "balanceMicrocredits" bigint, "accountingUnitVersion" integer, version integer);
      CREATE TABLE "CreditLedgerEntry" (id text PRIMARY KEY, "walletId" text,
        "deltaCredits" bigint, "deltaMicrocredits" bigint);
      CREATE TABLE "BillingReservation" (id text PRIMARY KEY, "walletId" text REFERENCES "BillingWallet"(id),
        status text, "remainingCredits" bigint, "legacyInvocationClaims" jsonb);
      CREATE TABLE "LlmUsageEvent" (id text PRIMARY KEY, "reservationId" text,
        CONSTRAINT "LlmUsageEvent_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "BillingReservation"(id));
      INSERT INTO "BillingWallet" VALUES ('held',60,40,100000000,1,0),('free',50,0,50000000,2,4);
      INSERT INTO "CreditLedgerEntry" VALUES ('credit','held',100,100000000),('free-credit','free',50,50000000);
      INSERT INTO "BillingReservation" VALUES ('res','held','RESERVED',40,'[{"invocationId":"old-call"}]');
      INSERT INTO "LlmUsageEvent" VALUES ('usage','res');
    `);
    await client.query(reservationSql);
    assert.equal(
      (await client.query(`SELECT to_regclass('"BillingReservation"') AS name`))
        .rows[0].name,
      null,
    );
    const held = (
      await client.query(`SELECT * FROM "BillingWallet" WHERE id='held'`)
    ).rows[0];
    assert.equal(held.availableCredits, "100");
    assert.equal(held.reservedCredits, "0");
    assert.equal(held.balanceMicrocredits, "100000000");
    assert.equal(held.legacyReservationHistory[0].remainingCredits, "40");
    assert.equal(
      held.legacyReservationHistory[0].legacyInvocationClaims[0].invocationId,
      "old-call",
    );
    const free = (
      await client.query(`SELECT * FROM "BillingWallet" WHERE id='free'`)
    ).rows[0];
    assert.equal(free.availableCredits, "50");
    assert.equal(free.version, 4);
    assert.equal(
      (await client.query(`SELECT count(*)::int AS n FROM "CreditLedgerEntry"`))
        .rows[0].n,
      2,
    );
    assert.equal(
      (await client.query(`SELECT "reservationId" FROM "LlmUsageEvent"`))
        .rows[0].reservationId,
      "res",
    );
  } finally {
    await client.query("ROLLBACK");
    await client.query("SET search_path TO public");
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  }
});

test("reservation retirement rolls back when wallet, hold and ledger disagree", async () => {
  const schema = `billing_bad_hold_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE SCHEMA "${schema}"`);
  await client.query(`SET search_path TO "${schema}"`);
  try {
    await client.query(`
      CREATE TABLE "BillingWallet" (id text PRIMARY KEY, "availableCredits" bigint,
        "reservedCredits" bigint, "balanceMicrocredits" bigint, "accountingUnitVersion" integer, version integer);
      CREATE TABLE "CreditLedgerEntry" (id text PRIMARY KEY, "walletId" text,
        "deltaCredits" bigint, "deltaMicrocredits" bigint);
      CREATE TABLE "BillingReservation" (id text PRIMARY KEY, "walletId" text REFERENCES "BillingWallet"(id),
        status text, "remainingCredits" bigint, "legacyInvocationClaims" jsonb);
      CREATE TABLE "LlmUsageEvent" (id text PRIMARY KEY, "reservationId" text,
        CONSTRAINT "LlmUsageEvent_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "BillingReservation"(id));
      INSERT INTO "BillingWallet" VALUES ('held',60,40,100000000,1,0);
      INSERT INTO "CreditLedgerEntry" VALUES ('credit','held',90,90000000);
      INSERT INTO "BillingReservation" VALUES ('res','held','RESERVED',40,NULL);
    `);
    await assert.rejects(
      client.query(reservationSql),
      /reservation retirement requires matching wallet, hold and ledger/,
    );
    await client.query("ROLLBACK");
    assert.equal(
      (await client.query(`SELECT "reservedCredits" FROM "BillingWallet"`))
        .rows[0].reservedCredits,
      "40",
    );
    assert.equal(
      (
        await client.query(
          `SELECT count(*)::int AS n FROM "BillingReservation"`,
        )
      ).rows[0].n,
      1,
    );
  } finally {
    await client.query("ROLLBACK");
    await client.query("SET search_path TO public");
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  }
});
