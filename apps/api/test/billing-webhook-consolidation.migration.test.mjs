import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
const { Client } = createRequire(import.meta.url)("pg");
const target = new URL(process.env.BILLING_WEBHOOK_MIGRATION_TEST_URL ?? "");
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/lcsp_billing_s4b_test");
const migration = new URL(
  "../prisma/migrations/20261203210000_billing_consolidate_webhooks/migration.sql",
  import.meta.url,
);
for (const invalid of [false, true])
  test(`webhook consolidation ${invalid ? "rejects an accepted receipt with missing amount" : "preserves completed payments and pending callback authority"}`, async () => {
    const db = new Client({ connectionString: target.toString() });
    await db.connect();
    const schema = `webhook_${randomUUID().replaceAll("-", "")}`;
    try {
      await db.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}",public;
   CREATE TABLE "SePayWebhookEvent" (id text PRIMARY KEY,provider text,"providerTransactionId" text,"sanitizedPayload" jsonb,"integrityHash" text,"securityAcceptedAt" timestamp,"receivedAt" timestamp,"processedAt" timestamp,"createdAt" timestamp);
   CREATE TABLE "PaymentTransaction" (id text PRIMARY KEY,provider text,"providerTransactionId" text,"amountMinorUnits" bigint,"webhookEventId" text UNIQUE,"reconciliationStatus" public."PaymentReconciliationStatus" DEFAULT 'UNMATCHED',"reconciliationVersion" integer DEFAULT 0,"receivedAt" timestamp,"createdAt" timestamp,"updatedAt" timestamp,UNIQUE(provider,"providerTransactionId"));
   CREATE TABLE "AuditEvent" (id text PRIMARY KEY,"eventType" text,"correlationId" text,"resourceId" text,payload jsonb,"createdAt" timestamp);
   INSERT INTO "SePayWebhookEvent" VALUES ('e1','SEPAY','TX1','{"amountMinorUnits":"100000"}','hash1',now(),now(),now(),now()),('e2','SEPAY','TX2','{"amountMinorUnits":"200000","paymentCode":"LCSPTEST"}','hash2',now(),now(),NULL,now()),('old-unverified','SEPAY','UNKNOWN',NULL,NULL,NULL,now(),NULL,now());
   INSERT INTO "PaymentTransaction" (id,provider,"providerTransactionId","amountMinorUnits","webhookEventId","reconciliationStatus","receivedAt","createdAt","updatedAt") VALUES ('p1','SEPAY','TX1',100000,'e1','MATCHED',now(),now(),now());`);
      if (invalid)
        await db.query(
          `UPDATE "SePayWebhookEvent" SET "sanitizedPayload"='{}' WHERE id='e2'`,
        );
      const apply = () =>
        existsSync(migration)
          ? db.query(readFileSync(migration, "utf8"))
          : db.query("SELECT 1");
      if (invalid) {
        await assert.rejects(
          apply(),
          /accepted webhook without a valid amount/,
        );
        await db.query("ROLLBACK");
        assert.equal(
          (await db.query('SELECT count(*)::int AS n FROM "SePayWebhookEvent"'))
            .rows[0].n,
          3,
        );
        return;
      }
      await apply();
      assert.equal(
        (
          await db.query(
            `SELECT to_regclass('"${schema}"."SePayWebhookEvent"') AS n`,
          )
        ).rows[0].n,
        null,
      );
      const old = (
        await db.query(`SELECT * FROM "PaymentTransaction" WHERE id='p1'`)
      ).rows[0];
      assert.equal(old.amountMinorUnits, "100000");
      assert.equal(old.reconciliationStatus, "MATCHED");
      assert.equal(old.processingComplete, true);
      assert.equal(old.webhookEventId, "e1");
      assert.equal(old.integrityHash, "hash1");
      const pending = (
        await db.query(
          `SELECT * FROM "PaymentTransaction" WHERE "webhookEventId"='e2'`,
        )
      ).rows[0];
      assert.equal(pending.processingComplete, false);
      assert.equal(pending.amountMinorUnits, "200000");
      assert.ok(pending.securityAcceptedAt);
      assert.equal(pending.processedAt, null);
      assert.equal(pending.sanitizedPayload.paymentCode, "LCSPTEST");
      assert.equal(
        (await db.query('SELECT count(*)::int AS n FROM "PaymentTransaction"'))
          .rows[0].n,
        2,
      );
      assert.equal(
        (await db.query('SELECT count(*)::int AS n FROM "AuditEvent"')).rows[0]
          .n,
        3,
      );
    } finally {
      await db.query("ROLLBACK");
      await db.query(
        `SET search_path TO public; DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      );
      await db.end();
    }
  });
