import { randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import {
  LegalEffectStatus,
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
import {
  LEGAL_RELATION_EFFECT_STATES as E,
  LEGAL_RELATION_REVIEW_STATES as S,
  type LegalDocumentRelationView,
} from "@lcsp/contracts/legal-source";

import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { isEligibleLegalChunkStatus } from "../../../legal-rule-catalog/application/services/legal-rule-catalog-shared.js";
import type { StructuralSourceDocument } from "../../domain/document-graph.js";
import {
  decree142,
  law134,
  law71,
} from "../../../../../test/support/legal-relation-fixtures.js";
import { LegalDocumentGraphService } from "./legal-document-graph.service.js";
import { LegalRelationEffectsService } from "./legal-relation-effects.service.js";
import { LegalRelationService } from "./legal-relation.service.js";
import { LegalSourceDocumentService } from "./legal-source-document.service.js";
import { LegalSourceManagementService } from "./legal-source-management.service.js";

const rawUrl = process.env.DATABASE_URL ?? "";
const url = rawUrl ? new URL(rawUrl) : null;
const dedicated =
  url?.hostname === "127.0.0.1" &&
  url.port === "55448" &&
  url.pathname === "/lcsp_legal_relations_test";
const database = dedicated ? describe : describe.skip;

/** Law 71 chunks the effects act on, in the shape ingestion stores them. */
const LAW71_CHUNKS: Array<[string, string]> = [
  ["art-3::cl-9", "9. Trí tuệ nhân tạo là hệ thống dựa trên máy."],
  ["art-33::cl-1", "1. Chính phủ thống nhất quản lý."],
  ["art-41::cl-1", "1. Phục vụ con người."],
  ["art-42::cl-1", "1. Phân loại rủi ro."],
];

database("Legal relation effects", () => {
  let prisma: PrismaClient;
  let graphs: LegalDocumentGraphService;
  let relations: LegalRelationService;
  let effects: LegalRelationEffectsService;
  let documents: LegalSourceDocumentService;
  let management: LegalSourceManagementService;
  const actorId = randomUUID();

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg(rawUrl) });
    await prisma.$connect();
    const audit = new AuditWriterService(prisma as never);
    graphs = new LegalDocumentGraphService(prisma as never);
    effects = new LegalRelationEffectsService(prisma as never, graphs);
    relations = new LegalRelationService(
      prisma as never,
      audit,
      graphs,
      effects,
    );
    documents = new LegalSourceDocumentService(
      prisma as never,
      {} as never,
      audit,
      {} as never,
      graphs,
      effects,
    );
    management = new LegalSourceManagementService(
      prisma as never,
      audit,
      {
        ensureStructuralIndex: () =>
          Promise.resolve({ validationRef: "v", contentHash: "h" }),
      } as never,
      {
        activateValidatedLegalSourceVersion: async (input: {
          legalSourceVersionId: string;
        }) => {
          await prisma.legalSourceVersion.update({
            where: { id: input.legalSourceVersionId },
            data: {
              status: LegalSourceLifecycleStatus.ACTIVE,
              activatedAt: new Date(),
            },
          });
        },
      } as never,
      graphs,
      effects,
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
    effectiveDate: Date | null,
  ) {
    const pages = (source.extraction as { pages: string[] }).pages;
    return prisma.legalSourceDocument.create({
      data: {
        legalSourceVersionId: versionId,
        documentId: source.documentId,
        title: source.title,
        sourceUrl: `https://example.test/${source.documentId}`,
        sourceSha256: `sha256:${source.documentId}`,
        sourceEffectStatus: "EFFECTIVE",
        effectiveDate,
        extraction: { pages, pageCount: pages.length },
      },
    });
  }
  async function seed(
    actingEffectiveDate: Date | null = new Date("2026-03-01T00:00:00.000Z"),
    chunkStatus: { status: LegalEffectStatus; ref: string | null } = {
      status: LegalEffectStatus.EFFECTIVE,
      ref: "gazette:original",
    },
  ) {
    const version = await prisma.legalSourceVersion.create({
      data: {
        version: `v-${randomUUID()}`,
        status: LegalSourceLifecycleStatus.DRAFT,
        sourceManifest: {},
      },
    });
    const law71Row = await addDocument(version.id, law71, null);
    await addDocument(version.id, law134, actingEffectiveDate);
    await addDocument(version.id, decree142, null);
    for (const [locator, content] of LAW71_CHUNKS)
      await prisma.legalDocumentChunk.create({
        data: {
          id: `${version.id}::law-71::${locator}`,
          legalSourceVersionId: version.id,
          legalSourceDocumentId: law71Row.id,
          documentId: "law-71",
          locator,
          content,
          contentSha256: `hash-${locator}`,
          hierarchy: {},
          legalStatus: "ACTIVE",
          legalEffectStatus: chunkStatus.status,
          legalStatusSourceRef: chunkStatus.ref,
        },
      });
    await graphs.materialize(version.id);
    return { version, law71Row };
  }
  const list = (versionId: string) =>
    relations.list(versionId, { direction: "BOTH" }, randomUUID());
  const chapterIv = (views: LegalDocumentRelationView[]) =>
    views.find(
      (v) => v.fromDocumentId === "law-134" && v.targetText === "Chương IV",
    )!;
  const confirm = (
    versionId: string,
    relationId: string,
    decision: "CONFIRMED" | "REJECTED" = S.CONFIRMED,
  ) =>
    relations.review({
      versionId,
      relationId,
      decision,
      actorId,
      correlationId: randomUUID(),
    });
  const chunkOf = (versionId: string, locator: string) =>
    prisma.legalDocumentChunk.findFirstOrThrow({
      where: { legalSourceVersionId: versionId, locator },
    });

  it("Law 134 Điều 33 repeals Law 71 Chương IV with no confirmation click and the chunks stop being eligible", async () => {
    // Why: A repealed AI chapter must stop being usable as a rule source without an administrator confirming it.
    // How: Leave the Chương IV repeal undecided while Law 134 has a past effective date, then apply effects.
    // Invariant: The relation is auto-confirmed; Điều 41-42 chunks become REPEALED with their recorded status and
    // Điều 33 of Law 71 is untouched.
    const { version } = await seed();
    const target = chapterIv(await list(version.id));
    expect(target.reviewState).toBe(S.CONFIRMED);
    expect(target.effectEligibility).toBe(E.ACTIVE);
    const applied = await prisma.$transaction((tx) =>
      effects.apply(tx, {
        legalSourceVersionId: version.id,
        evaluatedAt: new Date(),
      }),
    );
    expect(applied.written).toBeGreaterThan(0);
    for (const locator of ["art-41::cl-1", "art-42::cl-1"]) {
      const chunk = await chunkOf(version.id, locator);
      expect(chunk).toMatchObject({
        legalEffectStatus: LegalEffectStatus.REPEALED,
        recordedLegalEffectStatus: LegalEffectStatus.EFFECTIVE,
        legalEffectRelationId: target.id,
      });
      expect(isEligibleLegalChunkStatus(chunk.legalEffectStatus)).toBe(false);
    }
    const unrelated = await chunkOf(version.id, "art-33::cl-1");
    expect(unrelated.legalEffectStatus).toBe(LegalEffectStatus.EFFECTIVE);
    expect(isEligibleLegalChunkStatus(unrelated.legalEffectStatus)).toBe(true);
  });

  it("rejecting restores the recorded status of every descendant", async () => {
    const { version } = await seed();
    const target = chapterIv(await list(version.id));
    await confirm(version.id, target.id);
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.REPEALED,
    );
    await confirm(version.id, target.id, S.REJECTED);
    for (const locator of ["art-41::cl-1", "art-42::cl-1"]) {
      expect(await chunkOf(version.id, locator)).toMatchObject({
        legalEffectStatus: LegalEffectStatus.EFFECTIVE,
        recordedLegalEffectStatus: null,
        legalEffectRelationId: null,
      });
    }
  });

  it("setting a document effect after a confirmed repeal keeps the repealed provisions REPEALED", async () => {
    const { version, law71Row } = await seed();
    await confirm(version.id, chapterIv(await list(version.id)).id);
    await documents.updateEffect({
      versionId: version.id,
      documentRowId: law71Row.id,
      actorId,
      correlationId: randomUUID(),
      request: {
        status: "EFFECTIVE",
        sourceRef: "official gazette",
        provisionStatuses: {},
      },
    });
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.REPEALED,
    );
    expect((await chunkOf(version.id, "art-33::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.EFFECTIVE,
    );
  });

  it("a manual provision status on a repealed provision wins and the relation reports BLOCKED_BY_MANUAL_STATUS", async () => {
    const { version, law71Row } = await seed();
    await confirm(version.id, chapterIv(await list(version.id)).id);
    await documents.updateEffect({
      versionId: version.id,
      documentRowId: law71Row.id,
      actorId,
      correlationId: randomUUID(),
      request: {
        status: "EFFECTIVE",
        sourceRef: "official gazette",
        provisionStatuses: {
          "art-41::cl-1": {
            status: "EFFECTIVE",
            sourceRef: "administrator ruling",
          },
        },
      },
    });
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.EFFECTIVE,
    );
    expect((await chunkOf(version.id, "art-42::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.REPEALED,
    );
    const target = chapterIv(await list(version.id));
    expect(target.conflict).toBe(true);
    expect(target.effectEligibility).toBe(E.BLOCKED_BY_MANUAL_STATUS);
  });

  it("a repeal waits for the acting document's effective date and activation applies it", async () => {
    // Why: The spec evaluates effect when the draft is finalised, not at confirmation alone.
    // How: Confirm without an effective date, add the date, activate.
    // Invariant: Nothing changes while pending; activation repeals Chương IV.
    const { version } = await seed(null);
    const target = chapterIv(await list(version.id));
    const reviewed = await confirm(version.id, target.id);
    expect(reviewed.effectEligibility).toBe(E.PENDING_EFFECTIVE_DATE);
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.EFFECTIVE,
    );
    await prisma.legalSourceDocument.updateMany({
      where: { legalSourceVersionId: version.id, documentId: "law-134" },
      data: { effectiveDate: new Date("2026-03-01T00:00:00.000Z") },
    });
    await management.activate({
      versionId: version.id,
      actorId,
      correlationId: randomUUID(),
    });
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.REPEALED,
    );
  });

  it("activation audits how many auto-confirmed relations act on legal effect", async () => {
    // Why: Repeals now act without a click, so finalisation must leave a trace of what it let through.
    // How: Activate a draft whose acting document is already in force.
    // Invariant: One audit event carries the counts and reports the repeals as acting, none as waiting.
    const dated = await seed();
    const correlationId = randomUUID();
    await management.activate({
      versionId: dated.version.id,
      actorId,
      correlationId,
    });
    const event = await prisma.auditEvent.findFirstOrThrow({
      where: {
        eventType: "LEGAL_SOURCE_RELATION_EFFECTS_APPLIED",
        resourceId: dated.version.id,
        correlationId,
      },
    });
    expect(event.payload).toMatchObject({
      active: expect.any(Number),
      pendingEffectiveDate: 0,
    });
    expect((event.payload as { active: number }).active).toBeGreaterThan(0);

  });

  it("activation audits an auto-confirmed repeal that is still waiting for its effective date", async () => {
    // Why: An undated acting document silently does nothing, so the audit trail must show it as waiting.
    const undated = await seed(null);
    const correlationId = randomUUID();
    await management.activate({
      versionId: undated.version.id,
      actorId,
      correlationId,
    });
    const event = await prisma.auditEvent.findFirstOrThrow({
      where: {
        eventType: "LEGAL_SOURCE_RELATION_EFFECTS_APPLIED",
        correlationId,
      },
    });
    expect(event.payload).toMatchObject({ active: 0 });
    expect(
      (event.payload as { pendingEffectiveDate: number }).pendingEffectiveDate,
    ).toBeGreaterThan(0);
  });

  it("apply is idempotent on a draft", async () => {
    const { version } = await seed();
    await confirm(version.id, chapterIv(await list(version.id)).id);
    const again = await prisma.$transaction((tx) =>
      effects.apply(tx, {
        legalSourceVersionId: version.id,
        evaluatedAt: new Date(),
      }),
    );
    expect(again.written).toBe(0);
  });

  it("apply never writes a sealed version", async () => {
    // Why: Live rule sets must not change under an active version; the database also forbids it.
    // How: Confirm a repeal while pending, make it due, seal the version without applying, then apply.
    // Invariant: The plan wants to repeal, but nothing is written and the chunk stays EFFECTIVE.
    const { version } = await seed(null);
    await confirm(version.id, chapterIv(await list(version.id)).id);
    await prisma.legalSourceDocument.updateMany({
      where: { legalSourceVersionId: version.id, documentId: "law-134" },
      data: { effectiveDate: new Date("2026-03-01T00:00:00.000Z") },
    });
    await prisma.legalSourceVersion.update({
      where: { id: version.id },
      data: {
        status: LegalSourceLifecycleStatus.ACTIVE,
        activatedAt: new Date(),
      },
    });
    const sealed = await prisma.$transaction((tx) =>
      effects.apply(tx, {
        legalSourceVersionId: version.id,
        evaluatedAt: new Date(),
      }),
    );
    expect(sealed.written).toBe(0);
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.EFFECTIVE,
    );
  });
  it("a repealed chunk cites the acting relation and keeps its original reference for restoration", async () => {
    // Why: The rule-set integrity validator rejects known statuses without a source reference, and a REPEALED
    // chunk must not keep citing the gazette entry that said EFFECTIVE.
    // Invariant: Confirm sets the reference to the relation; reject restores the original reference exactly.
    const { version } = await seed();
    const target = chapterIv(await list(version.id));
    await confirm(version.id, target.id);
    expect(await chunkOf(version.id, "art-41::cl-1")).toMatchObject({
      legalEffectStatus: LegalEffectStatus.REPEALED,
      legalStatusSourceRef: `legal-relation:${target.id}`,
      recordedLegalStatusSourceRef: "gazette:original",
    });
    await confirm(version.id, target.id, S.REJECTED);
    expect(await chunkOf(version.id, "art-41::cl-1")).toMatchObject({
      legalEffectStatus: LegalEffectStatus.EFFECTIVE,
      legalStatusSourceRef: "gazette:original",
      recordedLegalStatusSourceRef: null,
    });
  });

  it("a chunk with UNKNOWN status and no reference gets a reference when repealed", async () => {
    // Why: Compliance rule-set integrity fails any known status with a blank reference, version-wide.
    const { version } = await seed(undefined, {
      status: LegalEffectStatus.UNKNOWN,
      ref: null,
    });
    const target = chapterIv(await list(version.id));
    await confirm(version.id, target.id);
    const chunk = await chunkOf(version.id, "art-41::cl-1");
    expect(chunk.legalEffectStatus).toBe(LegalEffectStatus.REPEALED);
    expect(chunk.legalStatusSourceRef?.trim()).toBeTruthy();
    await confirm(version.id, target.id, S.REJECTED);
    expect(await chunkOf(version.id, "art-41::cl-1")).toMatchObject({
      legalEffectStatus: LegalEffectStatus.UNKNOWN,
      legalStatusSourceRef: null,
    });
  });
  it("a sealed version evaluates relations at its own activation moment, not at today's date", async () => {
    // Why: A repeal dated after activation never changed the sealed chunks, so the panel must not claim it did.
    // How: Confirm while pending, seal the version with an activation date before the acting document's date.
    // Invariant: The relation stays PENDING_EFFECTIVE_DATE even though that date is now in the past.
    const { version } = await seed(null);
    const target = chapterIv(await list(version.id));
    await confirm(version.id, target.id);
    await prisma.legalSourceDocument.updateMany({
      where: { legalSourceVersionId: version.id, documentId: "law-134" },
      data: { effectiveDate: new Date("2026-03-01T00:00:00.000Z") },
    });
    await prisma.legalSourceVersion.update({
      where: { id: version.id },
      data: {
        status: LegalSourceLifecycleStatus.ACTIVE,
        activatedAt: new Date("2026-02-01T00:00:00.000Z"),
      },
    });
    const sealed = chapterIv(await list(version.id));
    expect(sealed.effectEligibility).toBe(E.PENDING_EFFECTIVE_DATE);
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.EFFECTIVE,
    );
  });
  it("setting the acting document's effective date applies a repeal that was waiting for it", async () => {
    // Why: The stored statuses must follow the decisions in a draft, not only at activation.
    // How: Confirm while Law 134 has no date, then give Law 134 its date through the document-effect update.
    // Invariant: Law 71 Chương IV chunks become REPEALED in the same update, matching what the panel reports.
    const { version } = await seed(null);
    const law134Row = await prisma.legalSourceDocument.findFirstOrThrow({
      where: { legalSourceVersionId: version.id, documentId: "law-134" },
    });
    const target = chapterIv(await list(version.id));
    expect((await confirm(version.id, target.id)).effectEligibility).toBe(
      E.PENDING_EFFECTIVE_DATE,
    );
    await documents.updateEffect({
      versionId: version.id,
      documentRowId: law134Row.id,
      actorId,
      correlationId: randomUUID(),
      request: {
        status: "EFFECTIVE",
        sourceRef: "official gazette",
        effectiveDate: "2026-03-01",
        provisionStatuses: {},
      },
    });
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.REPEALED,
    );
    expect(chapterIv(await list(version.id)).effectEligibility).toBe(E.ACTIVE);
  });

  it("two document-effect updates in a row keep the repealed provisions REPEALED", async () => {
    // Why: The first update discards the derived graph; the second must still recompute from the rows.
    const { version, law71Row } = await seed();
    await confirm(version.id, chapterIv(await list(version.id)).id);
    const update = () =>
      documents.updateEffect({
        versionId: version.id,
        documentRowId: law71Row.id,
        actorId,
        correlationId: randomUUID(),
        request: {
          status: "EFFECTIVE",
          sourceRef: "official gazette",
          provisionStatuses: {},
        },
      });
    await update();
    await update();
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.REPEALED,
    );
    expect((await chunkOf(version.id, "art-33::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.EFFECTIVE,
    );
  });

  it("removing the acting document restores the provisions it repealed", async () => {
    // Why: A repeal whose source document is gone must not keep the target REPEALED with a dangling reference.
    const { version } = await seed();
    const law134Row = await prisma.legalSourceDocument.findFirstOrThrow({
      where: { legalSourceVersionId: version.id, documentId: "law-134" },
    });
    await confirm(version.id, chapterIv(await list(version.id)).id);
    expect((await chunkOf(version.id, "art-41::cl-1")).legalEffectStatus).toBe(
      LegalEffectStatus.REPEALED,
    );
    await documents.remove({
      versionId: version.id,
      documentRowId: law134Row.id,
      actorId,
      correlationId: randomUUID(),
    });
    expect(await chunkOf(version.id, "art-41::cl-1")).toMatchObject({
      legalEffectStatus: LegalEffectStatus.EFFECTIVE,
      legalEffectRelationId: null,
      legalStatusSourceRef: "gazette:original",
    });
  });
});
