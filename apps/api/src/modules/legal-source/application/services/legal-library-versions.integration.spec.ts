import { fixtureSourceAuthority } from "../../../../../test/support/fixture-source-authority.js";
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { AUDIT_EVENT_TYPES } from "@lcsp/contracts/audit";
import {
  LEGAL_LIBRARY_VERSION_LABEL_PREFIX,
  LEGAL_SOURCE_DOCUMENT_INGESTION_STATES as States,
  LEGAL_SOURCE_LIFECYCLE_STATUSES as Lifecycle,
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES as Errors,
  LEGAL_SOURCE_STRUCTURE_PROFILES as Profiles,
  LEGAL_SOURCE_VERSION_BLOCKERS as Blockers,
} from "@lcsp/contracts/legal-source";

import { toPrismaLegalSourceLifecycleStatus } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { LegalSourceDocumentService } from "./legal-source-document.service.js";
import { LegalSourceManagementService } from "./legal-source-management.service.js";
import { sha256Ref } from "./legal-source-structure.js";
import { LegalSourceService } from "./legal-source.service.js";
import type {
  FetchedDocument,
  SafeUrlFetcherService,
} from "./safe-url-fetcher.service.js";

// The single legal library is the whole table, so every test truncates the library and this proof
// owns a whole database.
// Run: LCSP_TEST_POSTGRES_PORT=55446 LCSP_TEST_POSTGRES_DB=lcsp_legal_library_versions_test node ./test/scripts/ensure-test-postgres.mjs
//      DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55446/lcsp_legal_library_versions_test?schema=public pnpm exec prisma migrate deploy
//      DATABASE_URL=… NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config jest.config.ts <this file>
const url = new URL(process.env.DATABASE_URL ?? "postgresql://unused/unused");
const isolated =
  url.hostname === "127.0.0.1" &&
  url.port === "55446" &&
  url.pathname === "/lcsp_legal_library_versions_test";
const database = isolated ? describe : describe.skip;

const ADMIN = "00000000-0000-4000-8000-000000000001";

database("Legal library versions on PostgreSQL", () => {
  let prisma: PrismaClient;
  let management: LegalSourceManagementService;
  let documents: LegalSourceDocumentService;

  const correlation = () => `corr-${randomUUID()}`;

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg(url.toString()) });
    await prisma.$connect();
    const service = prisma as unknown as PrismaService;
    const outbox = new OutboxRepository(service);
    const audit = new AuditWriterService(service);
    const fetcher = {
      fetch: jest.fn<(url: string) => Promise<FetchedDocument>>(),
    };
    documents = new LegalSourceDocumentService(
      service,
      outbox,
      audit,
      fetcher as unknown as SafeUrlFetcherService,
    );
    management = new LegalSourceManagementService(
      service,
      audit,
      documents,
      new LegalSourceService(service, outbox, audit, fixtureSourceAuthority),
    );
  });

  beforeEach(async () => {
    // Activated versions are immutable row by row, so the library is reset wholesale.
    // Reset the sole draft slot via the version table and its owned rows.
    await prisma.$executeRawUnsafe(
      'TRUNCATE "LegalSourceVersion", "LegalSourceDocumentBlob", "OutboxMessage" CASCADE',
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function createNext(basedOnVersionId?: string) {
    return management.createNextVersion({
      actorId: ADMIN,
      correlationId: correlation(),
      request: { basedOnVersionId },
    });
  }

  async function addReadyDocument(versionId: string, name: string) {
    const document = await documents.addUpload({
      versionId,
      actorId: ADMIN,
      correlationId: correlation(),
      bytes: Buffer.from(`Document ${name} ${randomUUID()}`, "utf8"),
      declaredType: "text/plain",
      metadata: { fileName: `${name}.txt`, structureProfile: Profiles.AUTO },
    });
    await documents.recordIngestionResult({
      documentRowId: document.id,
      correlationId: correlation(),
      result: {
        outcome: "READY",
        attempt: 1,
        extraction: {
          tool: "test-extractor",
          toolVersion: "1",
          structureProfile: Profiles.PARAGRAPHS,
          pageCount: null,
          textSha256: sha256Ref("text"),
          characterCount: 10,
        },
        chunks: ["p-1", "p-2"].map((locator, index) => ({
          locator,
          content: `text of ${name} ${locator}`,
          contentSha256: sha256Ref(`text of ${name} ${locator}`),
          hierarchy: { ordinal: index },
          pageStart: null,
          pageEnd: null,
        })),
      },
    });
    return document;
  }

  async function activate(versionId: string) {
    return management.activate({
      versionId,
      actorId: ADMIN,
      correlationId: correlation(),
    });
  }

  /** Creates the next draft from the default base, adds one READY document and activates it. */
  async function activatedVersion(name: string) {
    const draft = await createNext();
    await addReadyDocument(draft.id, name);
    await activate(draft.id);
    return draft.id;
  }

  async function documentTitles(versionId: string) {
    const rows = await prisma.legalSourceDocument.findMany({
      where: { legalSourceVersionId: versionId },
      select: { originalFileName: true },
    });
    return rows.map((row) => row.originalFileName).sort();
  }

  it("first draft is legal-library.v1 and empty", async () => {
    const correlationId = correlation();
    const draft = await management.createNextVersion({
      actorId: ADMIN,
      correlationId,
      request: {},
    });

    expect(draft.version).toBe(`${LEGAL_LIBRARY_VERSION_LABEL_PREFIX}.v1`);
    expect(draft.status).toBe(Lifecycle.draft);
    expect(draft.basedOnVersionId).toBeNull();
    expect(draft.documents).toEqual([]);
    expect(draft.blockers).toEqual([Blockers.NO_DOCUMENTS]);

    const audit = await prisma.auditEvent.findFirst({
      where: { resourceId: draft.id, correlationId },
    });
    expect(audit).toMatchObject({
      // The committed version audit retains its canonical identity across export and replay.
      eventType: AUDIT_EVENT_TYPES.legalSourceVersionCreated,
      actorId: ADMIN,
    });

    const list = await management.listVersions();
    expect(list.items.map((item) => item.id)).toEqual([draft.id]);
    expect(list.canCreateVersion).toBe(false);
    expect(list.openDraftVersionId).toBe(draft.id);
  });

  it("second create returns the open draft and does not add a row", async () => {
    const first = await createNext();
    const second = await createNext();

    expect(second.id).toBe(first.id);
    expect(await prisma.legalSourceVersion.count()).toBe(1);
  });

  it("default base copies READY documents from the ACTIVE version", async () => {
    const activeId = await activatedVersion("active-law");

    const draft = await createNext();

    expect(draft.basedOnVersionId).toBe(activeId);
    expect(draft.version).toBe(`${LEGAL_LIBRARY_VERSION_LABEL_PREFIX}.v2`);
    expect(draft.documents).toHaveLength(1);
    expect(draft.documents[0]).toMatchObject({
      ingestionState: States.READY,
      chunkCount: 2,
    });
    expect(draft.index?.status).toBe("VALID");
    expect(await documentTitles(draft.id)).toEqual(["active-law.txt"]);

    const list = await management.listVersions();
    expect(list.items.map((item) => item.id)).toEqual([draft.id, activeId]);
    expect(list.items[1].status).toBe(Lifecycle.active);
  });

  it("with no ACTIVE the newest SUPERSEDED is the base", async () => {
    const olderId = await activatedVersion("older-law");
    const newerId = await activatedVersion("newer-law");
    // Retire the ACTIVE one so the library holds only superseded history.
    await prisma.legalSourceVersion.update({
      where: { id: newerId },
      data: {
        status: toPrismaLegalSourceLifecycleStatus(Lifecycle.superseded),
      },
    });

    const draft = await createNext();

    expect(draft.basedOnVersionId).toBe(newerId);
    expect(draft.basedOnVersionId).not.toBe(olderId);
    expect(await documentTitles(draft.id)).toEqual(
      await documentTitles(newerId),
    );
  });

  it("explicit base is honored", async () => {
    const olderId = await activatedVersion("first-law");
    await activatedVersion("second-law");

    const draft = await createNext(olderId);

    expect(draft.basedOnVersionId).toBe(olderId);
    expect(await documentTitles(draft.id)).toEqual(["first-law.txt"]);
  });

  it("unknown explicit base rejects with LEGAL_SOURCE_NOT_FOUND (404)", async () => {
    await expect(createNext(randomUUID())).rejects.toMatchObject({
      status: 404,
      response: { problem: { code: Errors.sourceNotFound, status: 404 } },
    });
    expect(await prisma.legalSourceVersion.count()).toBe(0);
  });

  it("open draft is returned even when a different base is requested", async () => {
    const activeId = await activatedVersion("base-law");
    const otherBaseId = await activatedVersion("other-law");
    expect(otherBaseId).not.toBe(activeId);
    const open = await createNext();
    expect(open.basedOnVersionId).toBe(otherBaseId);

    const again = await createNext(activeId);

    expect(again.id).toBe(open.id);
    expect(again.basedOnVersionId).toBe(otherBaseId);
  });

  it("two concurrent creates yield one draft id", async () => {
    await activatedVersion("concurrent-base");

    const [a, b] = await Promise.all([createNext(), createNext()]);

    expect(a.id).toBe(b.id);
    expect(
      await prisma.legalSourceVersion.count({
        where: { status: toPrismaLegalSourceLifecycleStatus(Lifecycle.draft) },
      }),
    ).toBe(1);
  });

  it("an empty draft cannot be activated (LEGAL_SOURCE_VERSION_NOT_READY)", async () => {
    const draft = await createNext();

    await expect(activate(draft.id)).rejects.toMatchObject({
      response: {
        problem: {
          code: Errors.versionNotReady,
          meta: { blockers: Blockers.NO_DOCUMENTS },
        },
      },
    });
    expect((await management.getVersion(draft.id, correlation())).status).toBe(
      Lifecycle.draft,
    );
  });
});
