import { randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import { LegalSourceLifecycleStatus, PrismaClient } from "@prisma/client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "@jest/globals";
import {
  LEGAL_RELATION_KINDS as K,
  LEGAL_RELATION_REVIEW_STATES as S,
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES as Errors,
  type LegalDocumentRelationView,
} from "@lcsp/contracts/legal-source";

import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import type { StructuralSourceDocument } from "../../domain/document-graph.js";
import {
  decree142,
  law116,
  law134,
  law71,
} from "../../../../../test/support/legal-relation-fixtures.js";
import { discardDraftDocumentGraphs } from "./discard-draft-document-graph.js";
import { LegalDocumentGraphService } from "./legal-document-graph.service.js";
import { LegalRelationEffectsService } from "./legal-relation-effects.service.js";
import { LegalRelationService } from "./legal-relation.service.js";
import { LegalSourceManagementService } from "./legal-source-management.service.js";

const rawUrl = process.env.DATABASE_URL ?? "";
const url = rawUrl ? new URL(rawUrl) : null;
const dedicated =
  url?.hostname === "127.0.0.1" &&
  url.port === "55448" &&
  url.pathname === "/lcsp_legal_relations_test";
const database = dedicated ? describe : describe.skip;

database("Legal relation service", () => {
  let prisma: PrismaClient;
  let graphs: LegalDocumentGraphService;
  let relations: LegalRelationService;
  let management: LegalSourceManagementService;
  const actorId = randomUUID();

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg(rawUrl) });
    await prisma.$connect();
    const audit = new AuditWriterService(prisma as never);
    graphs = new LegalDocumentGraphService(prisma as never);
    relations = new LegalRelationService(
      prisma as never,
      audit,
      graphs,
      new LegalRelationEffectsService(prisma as never, graphs),
    );
    management = new LegalSourceManagementService(
      prisma as never,
      audit,
      { ensureStructuralIndex: () => Promise.resolve(null) } as never,
      {} as never,
      graphs,
    );
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE "LegalSourceVersion", "LegalSourceDocumentBlob", "OutboxMessage" CASCADE',
    );
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function addDocument(
    versionId: string,
    source: StructuralSourceDocument,
    text?: string,
  ) {
    const pages = text
      ? [text]
      : (source.extraction as { pages: string[] }).pages;
    await prisma.legalSourceDocument.create({
      data: {
        legalSourceVersionId: versionId,
        documentId: source.documentId,
        title: source.title,
        sourceUrl: `https://example.test/${source.documentId}`,
        sourceSha256: `sha256:${source.documentId}`,
        sourceEffectStatus: "EFFECTIVE",
        extraction: { pages, pageCount: pages.length },
      },
    });
  }
  async function seedDraft(
    status: LegalSourceLifecycleStatus = LegalSourceLifecycleStatus.DRAFT,
  ) {
    const version = await prisma.legalSourceVersion.create({
      data: { version: `v-${randomUUID()}`, status, sourceManifest: {} },
    });
    await addDocument(version.id, law71);
    await addDocument(version.id, law134);
    await addDocument(version.id, law116);
    await addDocument(version.id, decree142);
    return version;
  }
  const list = (versionId: string) =>
    relations.list(versionId, { direction: "BOTH" }, randomUUID());
  const repeals = (views: LegalDocumentRelationView[]) =>
    views.filter((v) => v.kind === K.REPEALS && v.fromDocumentId === "law-134");

  it("materialization stores typed relations for a multi-document version", async () => {
    // Why: Administrators need to see how the uploaded laws relate to each other.
    // How: Materialize a draft holding Law 71, Law 134 and Law 116.
    // Invariant: Law 134 Điều 33 yields five REPEALS into Law 71, auto-confirmed without any administrator click;
    // Law 116 yields phrase amendments.
    const version = await seedDraft();
    await graphs.materialize(version.id);
    const views = await list(version.id);
    expect(repeals(views)).toHaveLength(5);
    expect(
      repeals(views).every(
        (v) => v.reviewState === S.CONFIRMED && v.toDocumentId === "law-71",
      ),
    ).toBe(true);
    expect(
      views.filter(
        (v) => v.kind === K.AMENDS && v.fromDocumentId === "law-116",
      ),
    ).toHaveLength(2);
    expect(
      views.filter((v) => v.kind === K.LEGAL_BASIS).length,
    ).toBeGreaterThan(0);
  });

  it("a rejected decision survives a graph rebuild", async () => {
    // Why: Every draft change discards the derived graph; an administrator's opt-out must not be lost with it.
    // How: Reject one auto-confirmed repeal, discard the graph, materialize again.
    // Invariant: The same relation id is REJECTED after the rebuild while the others stay auto-confirmed.
    const version = await seedDraft();
    await graphs.materialize(version.id);
    const target = repeals(await list(version.id))[0];
    const reviewed = await relations.review({
      versionId: version.id,
      relationId: target.id,
      decision: S.REJECTED,
      actorId,
      correlationId: randomUUID(),
    });
    expect(reviewed.reviewState).toBe(S.REJECTED);
    await prisma.$transaction((tx) =>
      discardDraftDocumentGraphs(tx, version.id),
    );
    await graphs.materialize(version.id);
    const afterAll = await list(version.id);
    expect(afterAll.find((v) => v.id === target.id)?.reviewState).toBe(
      S.REJECTED,
    );
    expect(
      repeals(afterAll).filter((v) => v.reviewState === S.CONFIRMED),
    ).toHaveLength(4);
  });

  it("carries exact decisions and flags changed rejections in the next draft", async () => {
    // Why: Re-confirming the same repeals in every version would be busywork, but a changed statement must be re-read.
    // How: Reject two repeals, activate, create the next draft with Law 134's third repeal wording changed.
    // Invariant: Unchanged evidence stays REJECTED; changed evidence is auto-confirmed with a warning.
    const version = await seedDraft();
    await graphs.materialize(version.id);
    const byText = (views: LegalDocumentRelationView[], text: string) =>
      repeals(views).find((v) => v.targetText === text)!;
    const before = await list(version.id);
    for (const view of [
      byText(before, "khoản 9 Điều 3"),
      byText(before, "khoản 6 Điều 12"),
    ]) {
      await relations.review({
        versionId: version.id,
        relationId: view.id,
        decision: S.REJECTED,
        actorId,
        correlationId: randomUUID(),
      });
    }
    await prisma.legalSourceVersion.update({
      where: { id: version.id },
      data: {
        status: LegalSourceLifecycleStatus.ACTIVE,
        activatedAt: new Date(),
      },
    });
    const next = await management.createNextVersion({
      actorId,
      correlationId: randomUUID(),
      request: {},
    });
    const draftDocument = await prisma.legalSourceDocument.findFirstOrThrow({
      where: { legalSourceVersionId: next.id, documentId: "law-134" },
    });
    const pages = (draftDocument.extraction as { pages: string[] }).pages;
    await prisma.legalSourceDocument.update({
      where: { id: draftDocument.id },
      data: {
        extraction: {
          pages: pages.map((page) =>
            page.replace("khoản 7 Điều 4", "các khoản 7 Điều 4"),
          ),
          pageCount: 1,
        },
      },
    });
    await prisma.$transaction((tx) => discardDraftDocumentGraphs(tx, next.id));
    await graphs.materialize(next.id);
    const afterAll = await list(next.id);
    expect(repeals(afterAll)).toHaveLength(5);
    expect(
      repeals(afterAll).filter((v) => v.reviewState === S.REJECTED),
    ).toHaveLength(1);
    expect(byText(afterAll, "khoản 9 Điều 3")).toMatchObject({
      reviewState: S.REJECTED,
      changedSinceRejection: false,
    });
    expect(byText(afterAll, "khoản 6 Điều 12")).toMatchObject({
      reviewState: S.CONFIRMED,
      changedSinceRejection: true,
    });
  });

  it("review on a non-DRAFT version fails with versionImmutable", async () => {
    const version = await seedDraft();
    await graphs.materialize(version.id);
    const target = repeals(await list(version.id))[0];
    await prisma.legalSourceVersion.update({
      where: { id: version.id },
      data: {
        status: LegalSourceLifecycleStatus.ACTIVE,
        activatedAt: new Date(),
      },
    });
    await expect(
      relations.review({
        versionId: version.id,
        relationId: target.id,
        decision: S.CONFIRMED,
        actorId,
        correlationId: randomUUID(),
      }),
    ).rejects.toMatchObject({
      response: { problem: { code: Errors.versionImmutable } },
    });
  });

  it("review of a LEGAL_BASIS relation fails with relationNotReviewable", async () => {
    const version = await seedDraft();
    await graphs.materialize(version.id);
    const basis = (await list(version.id)).find(
      (v) => v.kind === K.LEGAL_BASIS,
    )!;
    await expect(
      relations.review({
        versionId: version.id,
        relationId: basis.id,
        decision: S.CONFIRMED,
        actorId,
        correlationId: randomUUID(),
      }),
    ).rejects.toMatchObject({
      response: { problem: { code: Errors.relationNotReviewable } },
    });
  });

  it("review of an unknown relation fails with relationNotFound", async () => {
    const version = await seedDraft();
    await graphs.materialize(version.id);
    await expect(
      relations.review({
        versionId: version.id,
        relationId: "missing",
        decision: S.CONFIRMED,
        actorId,
        correlationId: randomUUID(),
      }),
    ).rejects.toMatchObject({
      response: { problem: { code: Errors.relationNotFound } },
    });
  });

  it("a decision writes an audit event", async () => {
    const version = await seedDraft();
    await graphs.materialize(version.id);
    const target = repeals(await list(version.id))[0];
    const correlationId = randomUUID();
    await relations.review({
      versionId: version.id,
      relationId: target.id,
      decision: S.REJECTED,
      actorId,
      correlationId,
    });
    const event = await prisma.auditEvent.findFirst({
      where: {
        eventType: "LEGAL_SOURCE_RELATION_REVIEWED",
        resourceId: version.id,
        correlationId,
      },
    });
    expect(event).toMatchObject({ actorId });
  });
});
