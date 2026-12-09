import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  LEGAL_SOURCE_VERSION_BLOCKERS as Blockers,
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES as Errors,
  LEGAL_SOURCE_CHUNK_STATUSES,
  LEGAL_SOURCE_DOCUMENT_INGEST_COMMAND,
  LEGAL_SOURCE_ERROR_CODES,
  LEGAL_SOURCE_LIFECYCLE_STATUSES as Lifecycle,
  LEGAL_SOURCE_INGESTION_OUTCOMES as Outcomes,
  LEGAL_SOURCE_STRUCTURE_PROFILES as Profiles,
  LEGAL_SOURCE_IMPORT_REJECTION_REASONS as Reasons,
  LEGAL_SOURCE_DOCUMENT_INGESTION_STATES as States,
  type LegalSourceChunkStatus,
  type LegalSourceIngestionResult,
} from "@lcsp/contracts/legal-source";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fixtureSourceAuthority } from "../../../../../test/support/fixture-source-authority.js";
import { LegalDocumentGraphService } from "./legal-document-graph.service.js";

import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { OFFICIAL_LEGAL_CORPUS } from "../../domain/official-legal-authority.js";
import { LegalSourceDocumentService } from "./legal-source-document.service.js";
import { LegalSourceManagementService } from "./legal-source-management.service.js";
import { sha256Ref } from "./legal-source-structure.js";
import { LegalSourceService } from "./legal-source.service.js";
import {
  ImportRejectedError,
  type FetchedDocument,
  type SafeUrlFetcherService,
} from "./safe-url-fetcher.service.js";

// The single legal library is the whole version table and activation supersedes every other ACTIVE
// version, so this proof owns a whole database and resets the library before each test.
// Run: LCSP_TEST_POSTGRES_PORT=55445 LCSP_TEST_POSTGRES_DB=lcsp_legal_source_mgmt_test node ./test/scripts/ensure-test-postgres.mjs
//      DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55445/lcsp_legal_source_mgmt_test?schema=public pnpm exec prisma migrate deploy
//      DATABASE_URL=… NODE_OPTIONS=--experimental-vm-modules pnpm exec jest --config jest.config.ts <this file>
const url = new URL(process.env.DATABASE_URL ?? "postgresql://unused/unused");
const isolated =
  url.hostname === "127.0.0.1" &&
  url.port === "55445" &&
  url.pathname === "/lcsp_legal_source_mgmt_test";
const database = isolated ? describe : describe.skip;

const ADMIN = "00000000-0000-4000-8000-000000000001";
const text = (value: string) => Buffer.from(value, "utf8");

function readyResult(
  attempt: number,
  chunks: Array<{ locator: string; content: string }>,
): Extract<LegalSourceIngestionResult, { outcome: typeof Outcomes.READY }> {
  return {
    outcome: "READY",
    attempt,
    extraction: {
      tool: "test-extractor",
      toolVersion: "1",
      structureProfile: Profiles.PARAGRAPHS,
      pageCount: null,
      textSha256: sha256Ref("text"),
      characterCount: 10,
    },
    chunks: chunks.map((chunk, index) => ({
      locator: chunk.locator,
      content: chunk.content,
      contentSha256: sha256Ref(chunk.content),
      hierarchy: { ordinal: index },
      pageStart: null,
      pageEnd: null,
    })),
  };
}

database("Legal Source management on PostgreSQL", () => {
  let prisma: PrismaClient;
  let management: LegalSourceManagementService;
  let documents: LegalSourceDocumentService;
  let fetcher: {
    fetch: jest.Mock<
      (
        url: string,
        options?: { additionalContentTypes?: readonly string[] },
      ) => Promise<FetchedDocument>
    >;
  };

  const correlation = () => `corr-${randomUUID()}`;

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg(url.toString()) });
    await prisma.$connect();
    const service = prisma as unknown as PrismaService;
    const outbox = new OutboxRepository(service);
    const audit = new AuditWriterService(service);
    fetcher = { fetch: jest.fn() };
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
    fetcher.fetch.mockReset();
    // The library allows one open draft, and activated versions are immutable row by row, so each
    // test starts from an empty library.
    // Reset the sole draft slot via the version table and its owned rows.
    await prisma.$executeRawUnsafe(
      'TRUNCATE "LegalSourceVersion", "LegalSourceDocumentBlob", "OutboxMessage" CASCADE',
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function newDraft(basedOnVersionId?: string) {
    return management.createNextVersion({
      actorId: ADMIN,
      correlationId: correlation(),
      request: { basedOnVersionId },
    });
  }

  async function upload(
    versionId: string,
    fileName: string,
    body: string,
    declaredType: string | null = "text/plain",
    provisionStatuses?: Record<
      string,
      { status: LegalSourceChunkStatus; sourceRef: string }
    >,
  ) {
    return documents.addUpload({
      versionId,
      actorId: ADMIN,
      correlationId: correlation(),
      bytes: text(body),
      declaredType,
      metadata: {
        fileName,
        structureProfile: Profiles.AUTO,
        provisionStatuses,
      },
    });
  }

  async function ingest(
    documentRowId: string,
    attempt: number,
    locators: string[],
  ) {
    return documents.recordIngestionResult({
      documentRowId,
      result: readyResult(
        attempt,
        locators.map((locator) => ({ locator, content: `text of ${locator}` })),
      ),
      correlationId: correlation(),
    });
  }

  async function readyDraft(
    name: string,
    locators = ["p-1", "p-2"],
    provisionStatuses?: Record<
      string,
      { status: LegalSourceChunkStatus; sourceRef: string }
    >,
  ) {
    const draft = await newDraft();
    const document = await upload(
      draft.id,
      `${name}.txt`,
      `Document ${name} ${randomUUID()}`,
      "text/plain",
      provisionStatuses,
    );
    await ingest(document.id, 1, locators);
    return { versionId: draft.id, documentRowId: document.id };
  }

  describe("library versions", () => {
    it("keeps one open draft in the library and labels it as a library version", async () => {
      const draft = await newDraft();
      expect(draft.status).toBe(Lifecycle.draft);
      expect(draft.version).toBe("legal-library.v1");
      expect(draft.canAddDocuments).toBe(true);
      expect(draft.blockers).toEqual([Blockers.NO_DOCUMENTS]);
      expect(draft).not.toHaveProperty("source");

      const again = await newDraft();
      expect(again.id).toBe(draft.id);
      const list = await management.listVersions();
      expect(list.items.map((item) => item.id)).toEqual([draft.id]);
      expect(list.canCreateVersion).toBe(false);
      expect(list.openDraftVersionId).toBe(draft.id);
    });
  });

  describe("adding documents", () => {
    it("stores the original once, queues ingestion and exposes the pending state", async () => {
      const draft = await newDraft();

      const document = await upload(
        draft.id,
        "Luật mẫu 01.txt",
        "Điều 1. Phạm vi\nNội dung",
      );

      expect(document.ingestionState).toBe(States.PENDING);
      expect(document.attempt).toBe(1);
      expect(document.documentId).toBe("luat-mau-01");
      expect(document.hasOriginal).toBe(true);
      expect(document.mediaType).toBe("text/plain");
      expect(document.sourceSha256).toBe(
        sha256Ref(text("Điều 1. Phạm vi\nNội dung")),
      );

      const queued = await prisma.outboxMessage.findMany({
        where: {
          eventType: LEGAL_SOURCE_DOCUMENT_INGEST_COMMAND,
          aggregateId: draft.id,
        },
      });
      expect(queued).toHaveLength(1);
      expect(queued[0].payload).toMatchObject({
        documentRowId: document.id,
        attempt: 1,
        legalSourceVersionId: draft.id,
      });

      const blob = await prisma.legalSourceDocumentBlob.findUnique({
        where: { sha256: document.sourceSha256.replace("sha256:", "") },
      });
      expect(blob?.byteLength).toBe(text("Điều 1. Phạm vi\nNội dung").length);
    });

    it("refuses duplicates, unsupported bytes, empty files and oversize files", async () => {
      const draft = await newDraft();
      await upload(draft.id, "a.txt", "same words");

      await expect(
        upload(draft.id, "b.txt", "same words"),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.documentDuplicate } },
      });
      await expect(
        documents.addUpload({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
          bytes: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]),
          declaredType: "application/x-msdownload",
          metadata: { fileName: "tool.exe", structureProfile: Profiles.AUTO },
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.documentUnsupportedMediaType } },
      });
      await expect(
        documents.addUpload({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
          bytes: Buffer.alloc(0),
          declaredType: "text/plain",
          metadata: { fileName: "e.txt", structureProfile: Profiles.AUTO },
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.documentEmpty } },
      });
      await expect(
        documents.addUpload({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
          bytes: Buffer.alloc(25 * 1024 * 1024 + 1, 0x61),
          declaredType: "text/plain",
          metadata: { fileName: "big.txt", structureProfile: Profiles.AUTO },
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.documentTooLarge } },
      });
    });

    it("gives two documents with the same title distinct ids", async () => {
      const draft = await newDraft();
      const first = await upload(draft.id, "Law.txt", "first body");
      const second = await upload(
        draft.id,
        "Law.md",
        "second body",
        "text/markdown",
      );
      expect([first.documentId, second.documentId]).toEqual(["law", "law-2"]);
    });

    it("imports a URL as a snapshot with provenance and never re-fetches it", async () => {
      const draft = await newDraft();
      fetcher.fetch.mockResolvedValue({
        bytes: text("<!doctype html><html><body>Quy định</body></html>"),
        contentType: "text/html",
        requestedUrl: "https://example.org/short",
        finalUrl: "https://example.org/long/quy-dinh.html",
        status: 200,
        redirects: 1,
        etag: '"v1"',
        lastModified: null,
        fileName: "quy-dinh.html",
        retrievedAt: new Date("2026-10-14T01:00:00.000Z"),
      });

      const document = await documents.importFromUrl({
        versionId: draft.id,
        actorId: ADMIN,
        correlationId: correlation(),
        request: {
          url: "https://example.org/short",
          structureProfile: Profiles.AUTO,
          sourceEffectStatus: "IN_FORCE",
        },
      });

      expect(document.origin).toBe("URL_IMPORT");
      expect(document.sourceUrl).toBe("https://example.org/long/quy-dinh.html");
      expect(document.mediaType).toBe("text/html");
      expect(document.sourceEffectStatus).toBe("IN_FORCE");
      expect(document.provenance).toMatchObject({
        requestedUrl: "https://example.org/short",
        finalUrl: "https://example.org/long/quy-dinh.html",
        retrievedAt: "2026-10-14T01:00:00.000Z",
        redirects: 1,
        etag: '"v1"',
      });
      expect(fetcher.fetch).toHaveBeenCalledTimes(1);

      // Retrying ingestion reads the stored snapshot; the live URL is not requested again.
      await documents.retry({
        versionId: draft.id,
        documentRowId: document.id,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      expect(fetcher.fetch).toHaveBeenCalledTimes(1);
    });

    describe("VBPL documents", () => {
      const UUID = "5469b4b0-e98a-4b3c-9f3d-0a1b2c3d4e5f";
      const PORTAL = `https://vbpl.vn/van-ban/chi-tiet/thong-tu-quy-dinh-ve-quan-trac--${UUID}`;
      const GATEWAY = `https://vbpl-bientap-gateway.moj.gov.vn/api/qtdc/public/doc/${UUID}`;
      const gatewayDocument = () =>
        JSON.parse(
          readFileSync(
            new URL(
              "../../../../../test/fixtures/vbpl-document.json",
              import.meta.url,
            ),
            "utf8",
          ),
        ) as { data: { documentContent: { content: string } } };
      const gatewayResponse = (body: unknown): FetchedDocument => ({
        bytes: text(JSON.stringify(body)),
        contentType: "application/json",
        requestedUrl: GATEWAY,
        finalUrl: GATEWAY,
        status: 200,
        redirects: 0,
        etag: null,
        lastModified: null,
        fileName: UUID,
        retrievedAt: new Date("2026-12-09T01:00:00.000Z"),
      });
      const importVbpl = (versionId: string) =>
        documents.importFromUrl({
          versionId,
          actorId: ADMIN,
          correlationId: correlation(),
          request: { url: PORTAL, structureProfile: Profiles.AUTO },
        });

      it("imports the gateway text as an HTML snapshot that keeps the portal address and VBPL's effect status", async () => {
        const draft = await newDraft();
        fetcher.fetch.mockResolvedValue(gatewayResponse(gatewayDocument()));
        const document = await importVbpl(draft.id);
        expect(fetcher.fetch).toHaveBeenCalledWith(GATEWAY, {
          additionalContentTypes: ["application/json"],
        });
        expect(document.origin).toBe("URL_IMPORT");
        expect(document.mediaType).toBe("text/html");
        expect(document.sourceUrl).toBe(PORTAL);
        expect(document.effectiveDate).toContain("2027-01-01");
        expect(document.provenance).toMatchObject({
          requestedUrl: PORTAL,
          finalUrl: GATEWAY,
          retrievedAt: "2026-12-09T01:00:00.000Z",
          httpStatus: 200,
        });
        const stored = await prisma.legalSourceDocument.findUniqueOrThrow({
          where: { id: document.id },
        });
        expect(stored.sourceEffectStatus).toBe("Còn hiệu lực");
        expect(stored.title).toContain("70/2026/TT-BKHCN");
      });

      it.each([
        [
          "text that is not JSON",
          () => ({ ...gatewayResponse({}), bytes: text("<html>") }),
          Reasons.SOURCE_RESPONSE_INVALID,
        ],
        [
          "JSON without the expected shape",
          () => gatewayResponse({ data: {} }),
          Reasons.SOURCE_RESPONSE_INVALID,
        ],
        [
          "a document without text",
          () => {
            const body = gatewayDocument();
            body.data.documentContent.content = "";
            return gatewayResponse(body);
          },
          Reasons.RESPONSE_EMPTY,
        ],
      ])(
        "turns %s into a rejected import and keeps nothing",
        async (_label, response, reason) => {
          const draft = await newDraft();
          fetcher.fetch.mockResolvedValue(response());
          await expect(importVbpl(draft.id)).rejects.toMatchObject({
            response: {
              problem: { code: Errors.importUrlRejected, meta: { reason } },
            },
          });
          expect(
            (await management.getVersion(draft.id, correlation())).documents,
          ).toEqual([]);
        },
      );

      it("fails an oversized snapshot as too large instead of cutting it", async () => {
        const draft = await newDraft();
        const body = gatewayDocument();
        body.data.documentContent.content = `<p>${"a".repeat(25 * 1024 * 1024)}</p>`;
        fetcher.fetch.mockResolvedValue(gatewayResponse(body));
        await expect(importVbpl(draft.id)).rejects.toMatchObject({
          response: { problem: { code: Errors.documentTooLarge } },
        });
      });

      it("does not take the VBPL path for another host", async () => {
        const draft = await newDraft();
        fetcher.fetch.mockResolvedValue({
          ...gatewayResponse({}),
          bytes: text("<!doctype html><html><body>x</body></html>"),
          contentType: "text/html",
          finalUrl: "https://example.org/x.html",
        });
        await documents.importFromUrl({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
          request: {
            url: "https://example.org/x.html",
            structureProfile: Profiles.AUTO,
          },
        });
        expect(fetcher.fetch).toHaveBeenCalledWith(
          "https://example.org/x.html",
        );
      });
    });

    it("imports the owner-approved official page as its pinned original PDF", async () => {
      const draft = await newDraft();
      const official = OFFICIAL_LEGAL_CORPUS[0];
      const original = readFileSync(
        new URL(
          "../../../../../../../deepagents/evals/corpora/vn-cong-bao-v1/01-134-2025-QH15.pdf",
          import.meta.url,
        ),
      );
      fetcher.fetch.mockResolvedValue({
        bytes: original,
        contentType: "application/pdf",
        requestedUrl: official.downloadUrl,
        finalUrl: official.downloadUrl,
        status: 200,
        redirects: 0,
        etag: null,
        lastModified: null,
        fileName: "original.pdf",
        retrievedAt: new Date("2026-11-28T08:30:59Z"),
      });

      const document = await documents.importFromUrl({
        versionId: draft.id,
        actorId: ADMIN,
        correlationId: correlation(),
        request: {
          url: official.sourcePage,
          structureProfile: Profiles.AUTO,
        },
      });

      expect(fetcher.fetch).toHaveBeenCalledWith(official.downloadUrl);
      expect(document.sourceUrl).toBe(official.sourcePage);
      expect(document.mediaType).toBe("application/pdf");
      expect(document.provenance).toMatchObject({
        requestedUrl: official.sourcePage,
        finalUrl: official.downloadUrl,
        officialPublication: official.sourcePage,
        originalDownload: official.downloadUrl,
        documentNumber: official.number,
      });
      const stored = await prisma.legalSourceDocument.findUniqueOrThrow({
        where: { id: document.id },
      });
      expect(stored.blobSha256).toBe(official.sha256);
    });

    it("rejects substituted bytes for a known official page before persistence", async () => {
      const draft = await newDraft();
      const official = OFFICIAL_LEGAL_CORPUS[0];
      fetcher.fetch.mockResolvedValue({
        bytes: text("Unrelated bytes; not a legal source"),
        contentType: "text/plain",
        requestedUrl: official.downloadUrl,
        finalUrl: official.downloadUrl,
        status: 200,
        redirects: 0,
        etag: null,
        lastModified: null,
        fileName: "substitute.txt",
        retrievedAt: new Date("2026-11-28T08:30:59Z"),
      });

      await expect(
        documents.importFromUrl({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
          request: {
            url: official.sourcePage,
            structureProfile: Profiles.AUTO,
          },
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.importUrlRejected } },
      });
      expect(
        (await management.getVersion(draft.id, correlation())).documents,
      ).toEqual([]);
    });

    it("turns a rejected import into a problem and keeps nothing", async () => {
      const draft = await newDraft();
      fetcher.fetch.mockRejectedValue(
        new ImportRejectedError(Reasons.ADDRESS_NOT_PUBLIC),
      );

      await expect(
        documents.importFromUrl({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
          request: {
            url: "https://internal.example/x",
            structureProfile: Profiles.AUTO,
          },
        }),
      ).rejects.toMatchObject({
        response: {
          problem: {
            code: Errors.importUrlRejected,
            meta: { reason: Reasons.ADDRESS_NOT_PUBLIC },
          },
        },
      });
      const detail = await management.getVersion(draft.id, correlation());
      expect(detail.documents).toEqual([]);
    });
  });

  describe("ingestion results", () => {
    it.each([
      {
        fileName: "05-2026-TT-BKHCN.txt",
        header:
          "Số: 05/2026/TT-BKHCN\nTHÔNG TƯ\nBan hành Khung đạo đức trí tuệ nhân tạo quốc gia",
        legacyTitle: "05-2026-TT-BKHCN",
        expectedTitle:
          "THÔNG TƯ Ban hành Khung đạo đức trí tuệ nhân tạo quốc gia",
      },
      {
        fileName: "91-2025-QH15.txt",
        header:
          "Luật số: 91/2025/QH15\nCỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM\nĐộc lập - Tự do - Hạnh phúc\nLUẬT BẢO VỆ DỮ LIỆU CÁ NHÂN",
        legacyTitle:
          "Luật số: 91/2025/QH15 CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM Độc lập - Tự do - Hạnh phúc LUẬT BẢO VỆ DỮ LIỆU CÁ NHÂN",
        expectedTitle: "LUẬT BẢO VỆ DỮ LIỆU CÁ NHÂN",
      },
    ])(
      "uses the instrument heading from $fileName for new and existing documents",
      async ({ fileName, header, legacyTitle, expectedTitle }) => {
        const draft = await newDraft();
        const provision = "Điều 1. Phạm vi điều chỉnh";
        const page = `${header}\nCăn cứ Hiến pháp;\n${provision}`;
        const document = await upload(draft.id, fileName, page);
        const result = readyResult(1, [
          { locator: "art-1", content: provision },
        ]);
        result.extraction.pages = [page];
        result.extraction.textSha256 = sha256Ref(page);

        await documents.recordIngestionResult({
          documentRowId: document.id,
          correlationId: correlation(),
          result,
        });
        expect(
          await prisma.legalSourceDocument.findUniqueOrThrow({
            where: { id: document.id },
          }),
        ).toMatchObject({ title: expectedTitle });

        // Simulate a row ingested before the fix. Its existing chunk must stay pinned.
        await prisma.legalSourceDocument.update({
          where: { id: document.id },
          data: { title: legacyTitle },
        });
        const detail = await management.getVersion(draft.id, correlation());
        expect(detail.documents).toEqual([
          expect.objectContaining({ title: expectedTitle, chunkCount: 1 }),
        ]);
        expect(
          await prisma.legalSourceDocument.findUniqueOrThrow({
            where: { id: document.id },
            include: { chunks: true },
          }),
        ).toMatchObject({
          title: legacyTitle,
          chunks: [{ locator: "art-1", contentSha256: sha256Ref(provision) }],
        });
      },
    );

    it("rejects retained structural text whose hash differs from the extraction receipt", async () => {
      const draft = await newDraft();
      const document = await upload(
        draft.id,
        "hash.txt",
        `body ${randomUUID()}`,
      );
      const result = readyResult(1, [
        { locator: "art-1", content: "Article 1. Text" },
      ]);
      result.extraction.pages = ["A different immutable extracted text"];
      await expect(
        documents.recordIngestionResult({
          documentRowId: document.id,
          correlationId: correlation(),
          result,
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.ingestionResultInvalid } },
      });
      expect(
        await prisma.legalDocumentChunk.count({
          where: { legalSourceVersionId: draft.id },
        }),
      ).toBe(0);
    });
    it("writes version-qualified chunks, marks the document READY and validates the version", async () => {
      const draft = await newDraft();
      const document = await upload(draft.id, "a.txt", `body ${randomUUID()}`);

      const applied = await ingest(document.id, 1, ["sec-1", "sec-2", "sec-3"]);
      expect(applied).toEqual({ applied: true, state: States.READY });

      const detail = await management.getVersion(draft.id, correlation());
      expect(detail.documents[0]).toMatchObject({
        ingestionState: States.READY,
        chunkCount: 3,
        structureProfile: Profiles.PARAGRAPHS,
        extraction: expect.objectContaining({ tool: "test-extractor" }),
      });
      expect(detail.index?.status).toBe("VALID");
      expect(detail.blockers).toEqual([Blockers.OFFICIAL_CORPUS_REQUIRED]);
      expect(detail.canActivate).toBe(false);

      const chunks = await prisma.legalDocumentChunk.findMany({
        where: { legalSourceVersionId: draft.id },
        orderBy: { locator: "asc" },
      });
      expect(chunks.map((chunk) => chunk.id)).toEqual(
        ["sec-1", "sec-2", "sec-3"].map(
          (locator) => `${draft.id}::a::${locator}`,
        ),
      );
      expect(chunks.every((chunk) => chunk.legalStatus === "UNKNOWN")).toBe(
        true,
      );
      expect(
        chunks.every((chunk) => chunk.legalEffectStatus === "UNKNOWN"),
      ).toBe(true);
    });

    it("persists per-provision effect only when pinned source metadata supplies it", async () => {
      const draft = await newDraft();
      const supplied = {
        "p-effective": {
          status: "EFFECTIVE" as const,
          sourceRef: "metadata:provision-a",
        },
        "p-repealed": {
          status: "REPEALED" as const,
          sourceRef: "metadata:provision-b",
        },
        "p-future": {
          status: "FUTURE" as const,
          sourceRef: "metadata:provision-c",
        },
      };
      const document = await upload(
        draft.id,
        "effect.txt",
        `body ${randomUUID()}`,
        "text/plain",
        supplied,
      );
      await ingest(document.id, 1, [
        "p-effective",
        "p-repealed",
        "p-future",
        "p-unknown",
      ]);
      const chunks = await prisma.legalDocumentChunk.findMany({
        where: { legalSourceVersionId: draft.id },
      });
      expect(
        Object.fromEntries(
          chunks.map((chunk) => [
            chunk.locator,
            [chunk.legalEffectStatus, chunk.legalStatusSourceRef],
          ]),
        ),
      ).toEqual({
        "p-effective": ["EFFECTIVE", "metadata:provision-a"],
        "p-repealed": ["REPEALED", "metadata:provision-b"],
        "p-future": ["FUTURE", "metadata:provision-c"],
        "p-unknown": ["UNKNOWN", null],
      });
    });

    it("ignores a stale or duplicated result and keeps the newer outcome", async () => {
      const draft = await newDraft();
      const document = await upload(draft.id, "a.txt", `body ${randomUUID()}`);

      await documents.recordIngestionResult({
        documentRowId: document.id,
        result: {
          outcome: "FAILED",
          attempt: 1,
          failureCode: "EXTRACTION_FAILED",
        },
        correlationId: correlation(),
      });
      const retried = await documents.retry({
        versionId: draft.id,
        documentRowId: document.id,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      expect(retried.attempt).toBe(2);
      expect(retried.ingestionState).toBe(States.PENDING);
      expect(retried.failureCode).toBeNull();

      // The first attempt answers late.
      const stale = await ingest(document.id, 1, ["late"]);
      expect(stale.applied).toBe(false);
      expect(
        await prisma.legalDocumentChunk.count({
          where: { legalSourceVersionId: draft.id },
        }),
      ).toBe(0);

      const current = await ingest(document.id, 2, ["now"]);
      expect(current.applied).toBe(true);
      const duplicate = await ingest(document.id, 2, ["now"]);
      expect(duplicate.applied).toBe(false);
    });

    it("records a failure with its code, blocks activation, and allows a retry only until READY", async () => {
      const draft = await newDraft();
      const document = await upload(draft.id, "a.txt", `body ${randomUUID()}`);

      await documents.recordIngestionResult({
        documentRowId: document.id,
        result: {
          outcome: "FAILED",
          attempt: 1,
          failureCode: "NO_EXTRACTABLE_TEXT",
        },
        correlationId: correlation(),
      });
      const failed = await management.getVersion(draft.id, correlation());
      expect(failed.documents[0]).toMatchObject({
        ingestionState: States.FAILED,
        failureCode: "NO_EXTRACTABLE_TEXT",
        canRetry: true,
      });
      expect(failed.blockers).toContain(Blockers.DOCUMENT_NOT_READY);
      await expect(
        management.activate({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.versionNotReady } },
      });

      await documents.retry({
        versionId: draft.id,
        documentRowId: document.id,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      await ingest(document.id, 2, ["ok"]);
      await expect(
        documents.retry({
          versionId: draft.id,
          documentRowId: document.id,
          actorId: ADMIN,
          correlationId: correlation(),
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.documentNotRetryable } },
      });
    });

    it("re-chunks only READY documents: drops chunks, bumps the attempt, fences stale results and rejects non-READY documents", async () => {
      const draft = await newDraft();
      // Rechunk a legacy ingestion with no retained pages. The new attempt
      // must cite both the decision's heading date and its signing clause.
      const clause =
        "Quyết định này có hiệu lực thi hành kể từ ngày ký ban hành.";
      const signingLine = "Hà Nội, ngày 15 tháng 01 năm 2099";
      const article = `Điều 8. Điều khoản thi hành\n${clause}`;
      const original = `Số: 1671/QĐ-TTg\n${signingLine}\nQUYẾT ĐỊNH\n${article}`;
      const document = await upload(draft.id, "a.txt", original);

      // A PENDING document is not re-chunkable; it uses retry/ingestion instead.
      await expect(
        documents.rechunk({
          versionId: draft.id,
          documentRowId: document.id,
          actorId: ADMIN,
          correlationId: correlation(),
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.documentNotRetryable } },
      });

      await ingest(document.id, 1, ["art-8", "art-9"]);
      // The new explicit rechunk request can replace the reviewed document
      // default, while a separately cited ruling stays on its original locator.
      await documents.updateEffect({
        versionId: draft.id,
        documentRowId: document.id,
        actorId: ADMIN,
        correlationId: correlation(),
        request: {
          status: LEGAL_SOURCE_CHUNK_STATUSES.REPEALED,
          sourceRef: "Previous document review",
          effectiveDate: "2098-01-15",
          provisionStatuses: {
            "art-9": {
              status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
              sourceRef: "Separate provision review",
            },
          },
        },
      });
      const ready = await management.getVersion(draft.id, correlation());
      expect(ready.documents[0]).toMatchObject({
        ingestionState: States.READY,
        canRechunk: true,
        canRetry: false,
      });

      const rechunked = await documents.rechunk({
        versionId: draft.id,
        documentRowId: document.id,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      expect(rechunked).toMatchObject({
        attempt: 2,
        ingestionState: States.PENDING,
        failureCode: null,
        chunkCount: 0,
        canRechunk: false,
        // The original blob and effect metadata survive the rebuild.
        hasOriginal: true,
        sourceEffectStatus: ready.documents[0].sourceEffectStatus,
        effectiveDate: "2098-01-15T00:00:00.000Z",
      });

      // The previous attempt answers late and is ignored.
      const stale = await ingest(document.id, 1, ["late"]);
      expect(stale.applied).toBe(false);
      const result = readyResult(2, [
        { locator: "art-8", content: article },
        { locator: "art-9", content: "text of art-9" },
      ]);
      const current = await documents.recordIngestionResult({
        documentRowId: document.id,
        correlationId: correlation(),
        result: {
          ...result,
          extraction: {
            ...result.extraction,
            pages: [original],
            textSha256: sha256Ref(original),
            characterCount: original.length,
          },
          chunks: result.chunks.map((chunk) => ({
            ...chunk,
            pageStart: 1,
            pageEnd: 1,
          })),
        },
      });
      expect(current.applied).toBe(true);
      const backfilled = await management.getVersion(draft.id, correlation());
      expect(backfilled.documents[0]).toMatchObject({
        ingestionState: States.READY,
        effectiveDate: "2099-01-15T00:00:00.000Z",
        sourceEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.FUTURE,
        provenance: {
          extractedCommencement: {
            locator: "art-8",
            excerpt: clause,
            signingDateSource: { page: 1, excerpt: signingLine },
          },
        },
      });
      expect(backfilled.documents[0].provenance).not.toHaveProperty(
        "legalEffectMetadata",
      );
      const chunkPage = await documents.listChunks({
        versionId: draft.id,
        documentRowId: document.id,
        query: { page: 1, pageSize: 10 },
        correlationId: correlation(),
      });
      expect(chunkPage.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            locator: "art-8",
            legalEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.FUTURE,
            legalStatusSourceRef: `${clause} ${signingLine}`,
          }),
          expect.objectContaining({
            locator: "art-9",
            legalEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
            legalStatusSourceRef: "Separate provision review",
          }),
        ]),
      );
    });

    it("records CHUNK_LIMIT_EXCEEDED failure when document exceeds 20,000 chunks, blocks activation, and permits idempotent retry", async () => {
      const draft = await newDraft();
      const document = await upload(
        draft.id,
        "oversized.txt",
        `body ${randomUUID()}`,
      );

      const recordResult = await documents.recordIngestionResult({
        documentRowId: document.id,
        result: {
          outcome: "FAILED",
          attempt: 1,
          failureCode: "CHUNK_LIMIT_EXCEEDED",
        },
        correlationId: correlation(),
      });
      expect(recordResult.applied).toBe(true);

      const failedVersion = await management.getVersion(
        draft.id,
        correlation(),
      );
      expect(failedVersion.documents[0]).toMatchObject({
        ingestionState: States.FAILED,
        failureCode: "CHUNK_LIMIT_EXCEEDED",
        canRetry: true,
      });
      expect(failedVersion.blockers).toContain(Blockers.DOCUMENT_NOT_READY);

      // Activation must be blocked
      await expect(
        management.activate({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.versionNotReady } },
      });

      // Retrying resets state to PENDING and clears failureCode
      const retried = await documents.retry({
        versionId: draft.id,
        documentRowId: document.id,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      expect(retried.attempt).toBe(2);
      expect(retried.ingestionState).toBe(States.PENDING);
      expect(retried.failureCode).toBeNull();

      // Late stale attempt 1 with CHUNK_LIMIT_EXCEEDED is ignored idempotently
      const stale = await documents.recordIngestionResult({
        documentRowId: document.id,
        result: {
          outcome: "FAILED",
          attempt: 1,
          failureCode: "CHUNK_LIMIT_EXCEEDED",
        },
        correlationId: correlation(),
      });
      expect(stale.applied).toBe(false);

      // Valid attempt 2 succeeds and clears blockers
      await ingest(document.id, 2, ["bounded-rule-1", "bounded-rule-2"]);
      const readyVersion = await management.getVersion(draft.id, correlation());
      expect(readyVersion.documents[0].ingestionState).toBe(States.READY);
      expect(readyVersion.blockers).not.toContain(Blockers.DOCUMENT_NOT_READY);
    });

    it("rejects a result whose chunk hash does not match its text", async () => {
      const draft = await newDraft();
      const document = await upload(draft.id, "a.txt", `body ${randomUUID()}`);
      const result = readyResult(1, [{ locator: "x", content: "text" }]);
      if (result.outcome !== "READY") throw new Error("fixture");
      result.chunks[0].contentSha256 = sha256Ref("different");

      await expect(
        documents.recordIngestionResult({
          documentRowId: document.id,
          result,
          correlationId: correlation(),
        }),
      ).rejects.toBeDefined();
      expect(
        await prisma.legalDocumentChunk.count({
          where: { legalSourceVersionId: draft.id },
        }),
      ).toBe(0);
    });

    it("removing a document drops its chunks and the version's validation", async () => {
      const { versionId, documentRowId } = await readyDraft("removable");
      expect(
        (await management.getVersion(versionId, correlation())).index?.status,
      ).toBe("VALID");
      await new LegalDocumentGraphService(
        prisma as unknown as PrismaService,
      ).materialize(versionId);

      await documents.remove({
        versionId,
        documentRowId,
        actorId: ADMIN,
        correlationId: correlation(),
      });

      const detail = await management.getVersion(versionId, correlation());
      expect(detail.documents).toEqual([]);
      expect(detail.index).toBeNull();
      expect(
        await prisma.legalDocumentMaterialization.count({
          where: { legalSourceVersionId: versionId },
        }),
      ).toBe(0);
      expect(
        await prisma.legalDocumentChunk.count({
          where: { legalSourceVersionId: versionId },
        }),
      ).toBe(0);
    });
  });

  describe("activation, immutability and new versions", () => {
    it("enforces official-original admission at the real activation boundary without superseding the previous source", async () => {
      const service = prisma as unknown as PrismaService;
      const audit = new AuditWriterService(service);
      const strictManagement = new LegalSourceManagementService(
        service,
        audit,
        documents,
        new LegalSourceService(service, new OutboxRepository(service), audit),
      );

      // The approved original bytes are real; the structural callback is a
      // deliberately small fixture because this test proves admission, not extraction quality.
      const draft = await newDraft();
      const official = OFFICIAL_LEGAL_CORPUS[0];
      const original = readFileSync(
        new URL(
          "../../../../../../../deepagents/evals/corpora/vn-cong-bao-v1/01-134-2025-QH15.pdf",
          import.meta.url,
        ),
      );
      const document = await documents.addUpload({
        versionId: draft.id,
        actorId: ADMIN,
        correlationId: correlation(),
        bytes: original,
        declaredType: "application/pdf",
        metadata: {
          fileName: "official-original.pdf",
          structureProfile: Profiles.AUTO,
        },
      });
      await ingest(document.id, 1, ["p-1", "p-2"]);
      await expect(
        strictManagement.activate({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
        }),
      ).resolves.toMatchObject({ status: Lifecycle.active });
      expect(
        await prisma.legalSourceDocument.findUniqueOrThrow({
          where: { id: document.id },
        }),
      ).toMatchObject({ blobSha256: official.sha256 });

      const refuseAdmission = async (versionId: string) => {
        const preview = await management.getVersion(versionId, correlation());
        expect(preview.index?.status).toBe("VALID");
        expect(preview.canActivate).toBe(false);
        expect(preview.blockers).toEqual([Blockers.OFFICIAL_CORPUS_REQUIRED]);
        await expect(
          strictManagement.activate({
            versionId,
            actorId: ADMIN,
            correlationId: correlation(),
          }),
        ).rejects.toMatchObject({
          response: {
            problem: {
              code: LEGAL_SOURCE_ERROR_CODES.legalSourceIngestInvalid,
            },
          },
        });
        expect(
          await prisma.legalSourceVersion.findUniqueOrThrow({
            where: { id: versionId },
          }),
        ).toMatchObject({ status: "DRAFT" });
        expect(
          await prisma.legalSourceActivationRecord.count({
            where: { legalSourceVersionId: versionId },
          }),
        ).toBe(0);
        expect(
          await prisma.outboxMessage.count({
            where: {
              aggregateId: versionId,
              eventType: "event.legal-source.activated.v1",
            },
          }),
        ).toBe(0);
      };

      // A draft holding only an unapproved document: the copied official original is removed first.
      const foreign = await newDraft();
      expect(foreign.basedOnVersionId).toBe(draft.id);
      for (const copied of foreign.documents) {
        await documents.remove({
          versionId: foreign.id,
          documentRowId: copied.id,
          actorId: ADMIN,
          correlationId: correlation(),
        });
      }
      const alone = await upload(
        foreign.id,
        "foreign.txt",
        "Unapproved foreign authority",
      );
      await ingest(alone.id, 1, ["p-1", "p-2"]);
      await refuseAdmission(foreign.id);
      await management.discard({
        versionId: foreign.id,
        actorId: ADMIN,
        correlationId: correlation(),
      });

      // A draft mixing the approved original with an unapproved document.
      const mixed = await newDraft(draft.id);
      const extra = await upload(
        mixed.id,
        "foreign.txt",
        "Unapproved foreign authority",
      );
      await ingest(extra.id, 1, ["p-1", "p-2"]);
      await refuseAdmission(mixed.id);
      expect(
        await prisma.legalSourceVersion.findUniqueOrThrow({
          where: { id: draft.id },
        }),
      ).toMatchObject({ status: "ACTIVE" });
    });

    it("activates a validated draft, supersedes the previous active version, and freezes it", async () => {
      const first = await readyDraft("first");
      const activatedFirst = await management.activate({
        versionId: first.versionId,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      expect(activatedFirst.status).toBe(Lifecycle.active);
      expect(activatedFirst.canActivate).toBe(false);
      expect(activatedFirst.blockers).toEqual([Blockers.VERSION_NOT_DRAFT]);

      // Activation is idempotent.
      const again = await management.activate({
        versionId: first.versionId,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      expect(again.status).toBe(Lifecycle.active);

      // The announcement that starts rule-set preparation was queued exactly once.
      expect(
        await prisma.outboxMessage.count({
          where: {
            aggregateId: first.versionId,
            eventType: "event.legal-source.activated.v1",
          },
        }),
      ).toBe(1);

      // Frozen: no document can be added, removed, retried or discarded, and the database agrees.
      await expect(
        upload(first.versionId, "late.txt", "too late"),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.versionImmutable } },
      });
      await expect(
        documents.remove({
          versionId: first.versionId,
          documentRowId: first.documentRowId,
          actorId: ADMIN,
          correlationId: correlation(),
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.versionImmutable } },
      });
      await expect(
        management.discard({
          versionId: first.versionId,
          actorId: ADMIN,
          correlationId: correlation(),
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.versionImmutable } },
      });
      await expect(
        prisma.legalDocumentChunk.updateMany({
          where: { legalSourceVersionId: first.versionId },
          data: { content: "rewritten" },
        }),
      ).rejects.toThrow(/LEGAL_SOURCE_VERSION_IMMUTABLE/u);
      await expect(
        prisma.legalDocumentChunk.updateMany({
          where: { legalSourceVersionId: first.versionId },
          data: { legalEffectStatus: "EFFECTIVE" },
        }),
      ).rejects.toThrow(/LEGAL_SOURCE_VERSION_IMMUTABLE/u);
      await expect(
        prisma.legalSourceDocument.update({
          where: { id: first.documentRowId },
          data: { title: "rewritten" },
        }),
      ).rejects.toThrow(/LEGAL_SOURCE_VERSION_IMMUTABLE/u);

      // The next library version activates over it: the platform keeps one active version.
      const second = await readyDraft("second");
      await management.activate({
        versionId: second.versionId,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      expect(
        (await management.getVersion(first.versionId, correlation())).status,
      ).toBe(Lifecycle.superseded);
      expect(
        (await management.getVersion(second.versionId, correlation())).status,
      ).toBe(Lifecycle.active);
    });

    it("starts a new draft from an earlier version without touching it, with its own chunk ids", async () => {
      const base = await readyDraft("carried", ["art-1", "art-2"], {
        "art-1": { status: "REPEALED", sourceRef: "metadata:repeal" },
      });
      await management.activate({
        versionId: base.versionId,
        actorId: ADMIN,
        correlationId: correlation(),
      });

      const next = await newDraft(base.versionId);

      expect(next.id).not.toBe(base.versionId);
      expect(next.basedOnVersionId).toBe(base.versionId);
      expect(next.version).toBe("legal-library.v2");
      expect(next.documents).toHaveLength(1);
      expect(next.documents[0]).toMatchObject({
        ingestionState: States.READY,
        chunkCount: 2,
        hasOriginal: true,
      });
      expect(next.canActivate).toBe(false);
      expect(next.blockers).toEqual([Blockers.OFFICIAL_CORPUS_REQUIRED]);
      expect(next.index?.status).toBe("VALID");

      const baseChunks = await prisma.legalDocumentChunk.findMany({
        where: { legalSourceVersionId: base.versionId },
      });
      const nextChunks = await prisma.legalDocumentChunk.findMany({
        where: { legalSourceVersionId: next.id },
      });
      expect(nextChunks.map((chunk) => chunk.id).sort()).not.toEqual(
        baseChunks.map((chunk) => chunk.id).sort(),
      );
      expect(
        nextChunks
          .map((chunk) => [chunk.legalEffectStatus, chunk.legalStatusSourceRef])
          .sort(),
      ).toEqual(
        baseChunks
          .map((chunk) => [chunk.legalEffectStatus, chunk.legalStatusSourceRef])
          .sort(),
      );
      expect(
        baseChunks.find((chunk) => chunk.locator === "art-1")
          ?.legalEffectStatus,
      ).toBe("REPEALED");
      expect(nextChunks.map((chunk) => chunk.contentSha256).sort()).toEqual(
        baseChunks.map((chunk) => chunk.contentSha256).sort(),
      );

      // Adding a document to the new draft leaves the active base unchanged.
      const added = await upload(next.id, "extra.txt", `extra ${randomUUID()}`);
      await ingest(added.id, 1, ["x-1"]);
      const baseAfter = await management.getVersion(
        base.versionId,
        correlation(),
      );
      expect(baseAfter.documentCount).toBe(1);
      expect(baseAfter.chunkCount).toBe(2);
      const nextAfter = await management.getVersion(next.id, correlation());
      expect(nextAfter.documentCount).toBe(2);

      // Activating the new version supersedes the base, which stays readable forever.
      await management.activate({
        versionId: next.id,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      const superseded = await management.getVersion(
        base.versionId,
        correlation(),
      );
      expect(superseded.status).toBe(Lifecycle.superseded);
      expect(superseded.chunkCount).toBe(2);
    });
  });

  describe("discarding drafts", () => {
    it("deletes an unreferenced draft and its orphaned originals", async () => {
      const { versionId, documentRowId } = await readyDraft("temp");
      await new LegalDocumentGraphService(
        prisma as unknown as PrismaService,
      ).materialize(versionId);
      const document = await prisma.legalSourceDocument.findUniqueOrThrow({
        where: { id: documentRowId },
      });
      expect(
        await prisma.legalSourceDocumentBlob.count({
          where: { sha256: document.blobSha256! },
        }),
      ).toBe(1);

      await management.discard({
        versionId,
        actorId: ADMIN,
        correlationId: correlation(),
      });

      expect(
        await prisma.legalSourceVersion.findUnique({
          where: { id: versionId },
        }),
      ).toBeNull();
      expect(
        await prisma.legalDocumentMaterialization.count({
          where: { legalSourceVersionId: versionId },
        }),
      ).toBe(0);
      expect(
        await prisma.legalDocumentChunk.count({
          where: { legalSourceVersionId: versionId },
        }),
      ).toBe(0);
      expect(
        await prisma.legalSourceDocumentBlob.count({
          where: { sha256: document.blobSha256! },
        }),
      ).toBe(0);
      expect(await management.listVersions()).toEqual({
        items: [],
        canCreateVersion: true,
        openDraftVersionId: null,
      });
    });

    it("keeps an original that another version still references", async () => {
      const base = await readyDraft("shared");
      await management.activate({
        versionId: base.versionId,
        actorId: ADMIN,
        correlationId: correlation(),
      });
      const copy = await newDraft(base.versionId);
      const sha = (
        await prisma.legalSourceDocument.findFirstOrThrow({
          where: { legalSourceVersionId: copy.id },
        })
      ).blobSha256!;

      await management.discard({
        versionId: copy.id,
        actorId: ADMIN,
        correlationId: correlation(),
      });

      expect(
        await prisma.legalSourceDocumentBlob.count({ where: { sha256: sha } }),
      ).toBe(1);
    });

    it("refuses to delete a draft that a Preparation run points at", async () => {
      const draft = await newDraft();
      await prisma.ruleSetPreparationRun.create({
        data: {
          idempotencyKey: `pin-${randomUUID()}`,
          legalSourceVersionId: draft.id,
          requestedBy: ADMIN,
          correlationId: "pin",
        },
      });
      const detail = await management.getVersion(draft.id, correlation());
      expect(detail.canDiscard).toBe(false);

      await expect(
        management.discard({
          versionId: draft.id,
          actorId: ADMIN,
          correlationId: correlation(),
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.versionInUse } },
      });
      expect(
        await prisma.legalSourceVersion.findUnique({ where: { id: draft.id } }),
      ).not.toBeNull();
    });
  });

  describe("reading", () => {
    it("serves chunks page by page and the stored original", async () => {
      const { versionId, documentRowId } = await readyDraft("readable", [
        "p-1",
        "p-2",
        "p-3",
      ]);

      const page = await documents.listChunks({
        documentRowId,
        versionId,
        query: { page: 2, pageSize: 2 },
        correlationId: correlation(),
      });
      expect(page.total).toBe(3);
      expect(page.items).toHaveLength(1);

      const original = await documents.readOriginal(
        documentRowId,
        { versionId },
        correlation(),
      );
      expect(original.mediaType).toBe("text/plain");
      expect(original.bytes.toString("utf8")).toMatch(/^Document readable /u);
      expect(sha256Ref(original.bytes)).toBe(`sha256:${original.sha256}`);

      // Other versions' documents are not reachable through this one, nor through the public view.
      await expect(
        documents.listChunks({
          documentRowId,
          versionId: randomUUID(),
          query: { page: 1, pageSize: 10 },
          correlationId: correlation(),
        }),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.documentNotFound } },
      });
      await expect(
        documents.readOriginal(
          documentRowId,
          { activeOnly: true },
          correlation(),
        ),
      ).rejects.toMatchObject({
        response: { problem: { code: Errors.documentNotFound } },
      });
    });

    it("lists the active library with document metadata after activation", async () => {
      const { versionId } = await readyDraft("public");
      await management.activate({
        versionId,
        actorId: ADMIN,
        correlationId: correlation(),
      });

      const library = await management.getActiveLibrary(correlation());

      expect(library.versionId).toBe(versionId);
      expect(library.version).toBe("legal-library.v1");
      expect(library.documents).toHaveLength(1);
      expect(library.documents[0]).toMatchObject({
        chunkCount: 2,
        hasOriginal: true,
      });
    });
  });
});
