import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PrismaPg } from "@prisma/adapter-pg";
import { LegalSourceLifecycleStatus, PrismaClient } from "@prisma/client";
import {
  LEGAL_SOURCE_ERROR_CODES,
  LEGAL_SOURCE_TRUST_POLICIES,
  LEGAL_SOURCE_CHUNK_STATUSES,
} from "@lcsp/contracts/legal-source";
import { Client } from "pg";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { LegalSourceService } from "./legal-source.service.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://unused/unused");
const isolated =
  url.hostname === "127.0.0.1" &&
  url.port === "55447" &&
  url.pathname === "/lcsp_single_legal_library_migration_test" &&
  (url.searchParams.get("schema") ?? "public") === "public";
const database = isolated ? describe : describe.skip;

database("Single legal library migration", () => {
  const db = new Client({ connectionString: url.toString() });

  beforeAll(() => db.connect());
  afterAll(() => db.end());

  function insertVersion(status: LegalSourceLifecycleStatus) {
    const id = randomUUID();
    // Use SQL here so the test proves the database constraint for every writer.
    return db.query<{ id: string }>(
      `INSERT INTO "LegalSourceVersion"(id, version, status, "sourceManifest")
       VALUES ($1, $2, $3, '{}') RETURNING id`,
      [id, `library-migration-${id}`, status],
    );
  }

  it("rejects a second draft with the library-wide PostgreSQL unique index", async () => {
    await db.query("BEGIN");
    try {
      await insertVersion(LegalSourceLifecycleStatus.DRAFT);
      // Historical versions can coexist with the open draft.
      await insertVersion(LegalSourceLifecycleStatus.SUPERSEDED);
      await expect(
        insertVersion(LegalSourceLifecycleStatus.DRAFT),
      ).rejects.toMatchObject({
        code: "23505",
        constraint: "LegalSourceVersion_single_draft_key",
      });
    } finally {
      await db.query("ROLLBACK");
    }
  });

  it("stores versions without parent or deletion receipt tables and columns", async () => {
    const schema = await db.query(
      `SELECT to_regclass('"LegalSource"') AS parent,
              to_regclass('"LegalSourceDeletionReceipt"') AS receipt,
              EXISTS (SELECT FROM pg_attribute
                WHERE attrelid = '"LegalSourceVersion"'::regclass
                  AND attname = 'legalSourceId' AND NOT attisdropped) AS "hasParentId"`,
    );
    expect(schema.rows).toEqual([
      { parent: null, receipt: null, hasParentId: false },
    ]);
    await db.query("BEGIN");
    try {
      // A fresh library can create its first version with no parent metadata.
      expect(
        (await insertVersion(LegalSourceLifecycleStatus.DRAFT)).rowCount,
      ).toBe(1);
    } finally {
      await db.query("ROLLBACK");
    }
  });

  it("removes receipt lookups from all surviving Rule Set immutability triggers", async () => {
    const functions = await db.query<{ name: string; definition: string }>(
      `SELECT proname AS name, pg_get_functiondef(oid) AS definition FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace AND proname IN (
         'lcsp_compliance_rule_set_guard', 'lcsp_compliance_rule_set_immutable',
         'lcsp_frozen_claim_inventory_immutable', 'lcsp_review_frontier_frozen'
       ) ORDER BY proname`,
    );
    // Keeping the functions preserves their trigger bindings and remaining immutable history rules.
    expect(functions.rows).toHaveLength(4);
    for (const { definition } of functions.rows) {
      expect(definition).not.toContain("LegalSourceDeletionReceipt");
      expect(definition).not.toContain("lcsp.source_deletion_source_id");
    }
  });

  it("rejects worker ingestion for a different version without changing the open draft", async () => {
    const prisma = new PrismaClient({ adapter: new PrismaPg(url.toString()) });
    const service = new LegalSourceService(
      prisma as unknown as PrismaService,
      {} as never,
      {} as never,
    );
    const open = (await insertVersion(LegalSourceLifecycleStatus.DRAFT))
      .rows[0];
    const version = `worker-${randomUUID()}`;
    const content =
      "Điều 1. Apply the fixture obligation to controlled records.";
    const sha = (value: string) =>
      `sha256:${createHash("sha256").update(value).digest("hex")}`;
    try {
      await expect(
        service.ingestDraft({
          version,
          sourceManifest: {
            reviewRequired: false,
            trustPolicy: LEGAL_SOURCE_TRUST_POLICIES.officialSourceAutoTrusted,
          },
          documents: [
            {
              documentId: "worker-fixture",
              title: "Worker fixture",
              sourceUrl: "https://example.test/worker-fixture",
              sourceSha256: sha("worker-fixture"),
              sourceEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
              chunks: [
                {
                  id: randomUUID(),
                  locator: "art-1",
                  content,
                  contentSha256: sha(content),
                  hierarchy: { article: "1" },
                  legalStatus: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
                },
              ],
            },
          ],
        }),
      ).rejects.toMatchObject({
        response: {
          problem: {
            code: LEGAL_SOURCE_ERROR_CODES.legalSourceIngestInvalid,
            status: 409,
          },
        },
      });
      // A rejected foreign draft must never overwrite the open version or its documents.
      expect(
        await prisma.legalSourceVersion.findUnique({ where: { version } }),
      ).toBeNull();
      expect(
        await prisma.legalSourceDocument.count({
          where: { legalSourceVersionId: open.id },
        }),
      ).toBe(0);
    } finally {
      await db.query(
        'DELETE FROM "LegalSourceVersion" WHERE id = $1 OR version = $2',
        [open.id, version],
      );
      await prisma.$disconnect();
    }
  });
});
