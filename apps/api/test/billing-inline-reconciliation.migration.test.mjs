import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
const { Client } = createRequire(import.meta.url)("pg");
const target = new URL(
  process.env.BILLING_RECONCILIATION_MIGRATION_TEST_URL ?? "",
);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/lcsp_billing_s6_test");
const migration = new URL(
  "../prisma/migrations/20261203230000_billing_inline_reconciliation/migration.sql",
  import.meta.url,
);
for (const invalid of [false, true])
  test(`inline reconciliation ${invalid ? "rolls back unbound case history" : "preserves case identity, decision replay and archived provider evidence"}`, async () => {
    const db = new Client({ connectionString: target.toString() });
    await db.connect();
    const schema = `recon_${randomUUID().replaceAll("-", "")}`;
    try {
      await db.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}",public;
   CREATE TABLE "BillableInvocationAdmission" (id text PRIMARY KEY,"invocationId" text,"resolvedProvider" text);
   CREATE TABLE "BillingReconciliationCase" (id text,"caseId" text,"invocationId" text,"admissionId" text,state "BillingReconciliationState",provider text,"createdAt" timestamptz,"updatedAt" timestamptz);
   CREATE TABLE "BillingReconciliationDecisionReceipt" (id text,"caseId" text,"idempotencyKey" text,"requestFingerprint" text,"responseSnapshot" jsonb,"decidedBy" text,"createdAt" timestamptz);
   CREATE TABLE "ProviderLogArtifact" (id text,"artifactId" text,"rawContent" text,"ingestedAt" timestamptz);
   CREATE TABLE "AuditEvent" (id text PRIMARY KEY,"eventType" text,"actorId" text,"resourceId" text,"correlationId" text,payload jsonb,"createdAt" timestamptz);
   INSERT INTO "BillableInvocationAdmission" VALUES ('admission','invocation','anthropic');
   INSERT INTO "BillingReconciliationCase" VALUES ('legacy-case','case-stable','invocation','admission','OPEN','anthropic',now(),now());
   INSERT INTO "BillingReconciliationDecisionReceipt" VALUES ('receipt','case-stable','retry-key','fingerprint','{"decision":"MAINTAIN_EXPOSURE"}','admin',now());
   INSERT INTO "ProviderLogArtifact" VALUES ('archive','artifact-stable','[{"requestId":"historical"}]',now());`);
      if (invalid)
        await db.query(
          `UPDATE "BillingReconciliationCase" SET "admissionId"='missing'`,
        );
      const apply = () =>
        existsSync(migration)
          ? db.query(readFileSync(migration, "utf8"))
          : db.query("SELECT 1");
      if (invalid) {
        await assert.rejects(apply(), /unbound reconciliation case/);
        await db.query("ROLLBACK");
        assert.equal(
          (
            await db.query(
              'SELECT count(*)::int AS n FROM "BillingReconciliationCase"',
            )
          ).rows[0].n,
          1,
        );
        return;
      }
      await apply();
      const row = (
        await db.query('SELECT * FROM "BillableInvocationAdmission"')
      ).rows[0];
      assert.equal(row.reconciliationCaseId, "case-stable");
      assert.equal(row.reconciliationState, "OPEN");
      assert.equal(row.reconciliationData.id, "legacy-case");
      const receipt = (
        await db.query(
          `SELECT * FROM "AuditEvent" WHERE id='billing-recon-decision:retry-key'`,
        )
      ).rows[0];
      assert.equal(receipt.resourceId, "case-stable");
      assert.equal(receipt.payload.requestFingerprint, "fingerprint");
      assert.equal(
        receipt.payload.responseSnapshot.decision,
        "MAINTAIN_EXPOSURE",
      );
      const artifact = (
        await db.query(
          `SELECT * FROM "AuditEvent" WHERE id='legacy-provider-log:artifact-stable'`,
        )
      ).rows[0];
      assert.equal(
        artifact.payload.legacyProviderLogArtifact.rawContent,
        '[{"requestId":"historical"}]',
      );
      for (const table of [
        "BillingReconciliationCase",
        "BillingReconciliationDecisionReceipt",
        "ProviderLogArtifact",
      ])
        assert.equal(
          (
            await db.query(
              `SELECT to_regclass('"${schema}"."${table}"') AS name`,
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
