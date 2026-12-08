import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
const { Client } = createRequire(import.meta.url)("pg");
const target = new URL(
  process.env.BILLING_SPONSORSHIP_MIGRATION_TEST_URL ?? "",
);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/lcsp_billing_s5_test");
const migration = new URL(
  "../prisma/migrations/20261203220000_billing_inline_sponsorship/migration.sql",
  import.meta.url,
);
for (const invalid of [false, true])
  test(`sponsorship migration ${invalid ? "rejects an unbound legacy admission" : "preserves exact pinned rates and archives unused policies"}`, async () => {
    const db = new Client({ connectionString: target.toString() });
    await db.connect();
    const schema = `sponsor_${randomUUID().replaceAll("-", "")}`;
    try {
      await db.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}",public;
      CREATE TABLE "PlatformSponsorshipPolicySnapshot" (id text PRIMARY KEY,provider text,"resolvedModel" text,"inputMicrocreditsPerMillion" bigint,"outputMicrocreditsPerMillion" bigint,"createdAt" timestamptz);
      CREATE TABLE "BillableInvocationAdmission" (id text PRIMARY KEY,"sponsorshipPolicySnapshotId" text,"resolvedProvider" text,"resolvedModel" text);
      CREATE TABLE "AuditEvent" (id text PRIMARY KEY,"eventType" text,"correlationId" text,"resourceId" text,payload jsonb,"createdAt" timestamptz);
      INSERT INTO "PlatformSponsorshipPolicySnapshot" VALUES ('legacy','anthropic','model',9007199254740993,15000000,now()),('unused','anthropic','other',3000000,15000000,now());
      INSERT INTO "BillableInvocationAdmission" VALUES ('admission','legacy','anthropic','model');`);
      if (invalid)
        await db.query(
          `UPDATE "BillableInvocationAdmission" SET "sponsorshipPolicySnapshotId"='missing'`,
        );
      const apply = () =>
        existsSync(migration)
          ? db.query(readFileSync(migration, "utf8"))
          : db.query("SELECT 1");
      if (invalid) {
        await assert.rejects(apply(), /unbound sponsorship policy/);
        await db.query("ROLLBACK");
        assert.equal(
          (
            await db.query(
              'SELECT count(*)::int AS n FROM "PlatformSponsorshipPolicySnapshot"',
            )
          ).rows[0].n,
          2,
        );
        return;
      }
      await apply();
      assert.equal(
        (
          await db.query(
            `SELECT to_regclass('"${schema}"."PlatformSponsorshipPolicySnapshot"') AS n`,
          )
        ).rows[0].n,
        null,
      );
      const row = (
        await db.query('SELECT * FROM "BillableInvocationAdmission"')
      ).rows[0];
      assert.equal(row.sponsorshipPolicySnapshotId, "legacy");
      assert.equal(
        row.sponsorshipPolicy.inputMicrocreditsPerMillion,
        "9007199254740993",
      );
      assert.equal(
        row.sponsorshipPolicy.outputMicrocreditsPerMillion,
        "15000000",
      );
      assert.equal(
        (await db.query('SELECT count(*)::int AS n FROM "AuditEvent"')).rows[0]
          .n,
        2,
      );
      await assert.rejects(
        db.query(
          `UPDATE "BillableInvocationAdmission" SET "sponsorshipPolicy"='{}'`,
        ),
        /sponsorship pin is immutable/,
      );
    } finally {
      await db.query("ROLLBACK");
      await db.query(
        `SET search_path TO public; DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      );
      await db.end();
    }
  });
