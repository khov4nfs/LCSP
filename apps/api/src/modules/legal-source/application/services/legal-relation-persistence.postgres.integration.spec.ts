import { randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import {
  LegalRelationKind,
  LegalRelationReviewState,
  LegalSourceLifecycleStatus,
  PrismaClient,
} from "@prisma/client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "@jest/globals";

import { discardDraftDocumentGraphs } from "./discard-draft-document-graph.js";

const rawUrl = process.env.DATABASE_URL ?? "";
const url = rawUrl ? new URL(rawUrl) : null;
const dedicated =
  url?.hostname === "127.0.0.1" &&
  url.port === "55448" &&
  url.pathname === "/lcsp_legal_relations_test";
const database = dedicated ? describe : describe.skip;

database("Legal relation persistence", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg(rawUrl) });
    await prisma.$connect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE "LegalSourceVersion", "LegalSourceDocumentBlob", "OutboxMessage" CASCADE',
    );
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("discarding a draft graph removes relations but keeps decisions", async () => {
    // Why: Reviewer decisions must survive the graph rebuild that follows every draft change.
    // How: Seed one materialization with one relation and one decision, then discard the draft graph.
    // Invariant: The relation and materialization are gone; the decision remains.
    const version = await prisma.legalSourceVersion.create({
      data: {
        version: `relations-${randomUUID()}`,
        status: LegalSourceLifecycleStatus.DRAFT,
        sourceManifest: {},
      },
    });
    const materializationId = randomUUID();
    await prisma.legalDocumentMaterialization.create({
      data: {
        id: materializationId,
        legalSourceVersionId: version.id,
        parserRevision: "p",
        materializationRevision: "m",
        sourceDigest: "s",
        graphDigest: "g",
        inputModes: [],
      },
    });
    await prisma.legalDocumentRelation.create({
      data: {
        id: "relation-1",
        materializationId,
        legalSourceVersionId: version.id,
        referenceId: null,
        kind: LegalRelationKind.REPEALS,
        fromNodeId: "node-from",
        toNodeId: "node-to",
        fromDocumentId: "law-134",
        toDocumentId: "law-71",
        targetText: "Chương IV",
        evidenceText: "Bãi bỏ Chương IV",
        evidenceSha256: "e",
        matchKey: "key-1",
      },
    });
    await prisma.legalDocumentRelationDecision.create({
      data: {
        legalSourceVersionId: version.id,
        matchKey: "key-1",
        decision: LegalRelationReviewState.CONFIRMED,
        decidedBy: randomUUID(),
      },
    });

    await prisma.$transaction((tx) =>
      discardDraftDocumentGraphs(tx, version.id),
    );

    expect(await prisma.legalDocumentRelation.count()).toBe(0);
    expect(await prisma.legalDocumentMaterialization.count()).toBe(0);
    expect(await prisma.legalDocumentRelationDecision.count()).toBe(1);
  });

  it("the same relation id can exist in two materializations of one version", async () => {
    // Why: Node ids do not include the graph revision, so a sealed version that is materialized again after a
    // revision bump produces the same relation ids; the old graph cannot be discarded.
    // How: Insert one relation id into two materializations of the same version.
    // Invariant: Both rows exist; the primary key is scoped by materialization.
    const version = await prisma.legalSourceVersion.create({
      data: {
        version: `relations-${randomUUID()}`,
        status: LegalSourceLifecycleStatus.ACTIVE,
        sourceManifest: {},
      },
    });
    for (const revision of ["m1", "m2"]) {
      const materializationId = randomUUID();
      await prisma.legalDocumentMaterialization.create({
        data: {
          id: materializationId,
          legalSourceVersionId: version.id,
          parserRevision: "p",
          materializationRevision: revision,
          sourceDigest: "s",
          graphDigest: revision,
          inputModes: [],
        },
      });
      await prisma.legalDocumentRelation.create({
        data: {
          id: "same-relation-id",
          materializationId,
          legalSourceVersionId: version.id,
          kind: LegalRelationKind.REPEALS,
          fromNodeId: "node-from",
          fromDocumentId: "law-134",
          targetText: "Chương IV",
          evidenceText: "Bãi bỏ Chương IV",
          evidenceSha256: "e",
          matchKey: "key-1",
        },
      });
    }
    expect(
      await prisma.legalDocumentRelation.count({
        where: { id: "same-relation-id" },
      }),
    ).toBe(2);
  });

  it("stores a recorded status and acting relation on a chunk", async () => {
    // Why: Restoring a rejected repeal needs the status the chunk had before the relation acted.
    // Invariant: Both columns are nullable and default to null.
    const columns = await prisma.$queryRaw<
      Array<{ column_name: string; is_nullable: string }>
    >`
      SELECT column_name, is_nullable FROM information_schema.columns
      WHERE table_name = 'LegalDocumentChunk'
        AND column_name IN ('recordedLegalEffectStatus', 'legalEffectRelationId', 'recordedLegalStatusSourceRef')
      ORDER BY column_name`;
    expect(columns).toEqual([
      { column_name: "legalEffectRelationId", is_nullable: "YES" },
      { column_name: "recordedLegalEffectStatus", is_nullable: "YES" },
      { column_name: "recordedLegalStatusSourceRef", is_nullable: "YES" },
    ]);
  });
});
