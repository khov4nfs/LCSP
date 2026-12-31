import { createHash } from "node:crypto";
import { describe, expect, it, jest } from "@jest/globals";
import {
  LEGAL_SOURCE_CHUNK_STATUSES,
  LEGAL_SOURCE_INGESTION_OUTCOMES,
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  type LegalSourceLifecycleStatus,
} from "@lcsp/contracts/legal-source";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { LegalSourceDocumentService } from "./legal-source-document.service.js";
import { SafeUrlFetcherService } from "./safe-url-fetcher.service.js";

const versionId = "b763597d-0d3c-4ef5-b792-889a7dab413a";
const documentId = "58988598-ffef-460a-a40d-a38599d3f8ef";

function fixture(
  status: LegalSourceLifecycleStatus = LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
) {
  const document = {
    id: documentId,
    documentId: "law-text",
    provenance: { importedFrom: "snapshot" },
    chunks: [{ locator: "art-1" }, { locator: "art-2" }],
  };
  const updateArguments: { data?: Record<string, unknown> }[] = [];
  const auditCalls: unknown[][] = [];
  const updateChunks = jest.fn(() => Promise.resolve({ count: 2 }));
  const updateDocument = jest.fn((args: { data?: Record<string, unknown> }) => {
    updateArguments.push(args);
    return Promise.resolve(document);
  });
  const findDocument = jest.fn(() => Promise.resolve(document));
  const tx = {
    $queryRaw: jest.fn(() =>
      Promise.resolve([{ id: versionId, version: "source.v2", status }]),
    ),
    legalSourceDocument: {
      findFirst: findDocument,
      update: updateDocument,
    },
    legalDocumentChunk: { updateMany: updateChunks },
    legalDocumentMaterialization: {
      findFirst: jest.fn(() => Promise.resolve(null)),
    },
  };
  const prisma = {
    $transaction: jest.fn((work: (client: unknown) => unknown) => work(tx)),
  } as unknown as PrismaService;
  const audit = {
    writeInTx: jest.fn((...args: unknown[]) => {
      auditCalls.push(args);
      return Promise.resolve(undefined);
    }),
  } as unknown as AuditWriterService;
  const service = new LegalSourceDocumentService(
    prisma,
    {} as OutboxRepository,
    audit,
    {} as SafeUrlFetcherService,
  );
  jest.spyOn(service, "ensureStructuralIndex").mockResolvedValue(null);
  const view = jest
    .spyOn(
      service as unknown as {
        view: (...args: unknown[]) => Promise<unknown>;
      },
      "view",
    )
    .mockResolvedValue({ id: documentId });
  return {
    service,
    tx,
    updateChunks,
    updateDocument,
    updateArguments,
    auditCalls,
    findDocument,
    audit,
    view,
  };
}

describe("LegalSourceDocumentService.updateEffect", () => {
  it("sets a cited default and exact-locator legal effect overrides on a draft version", async () => {
    const state = fixture();
    await state.service.updateEffect({
      versionId,
      documentRowId: documentId,
      actorId: "admin-1",
      correlationId: "corr-1",
      request: {
        status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
        sourceRef: "official source metadata, effective date",
        effectiveDate: "2026-03-01",
        provisionStatuses: {
          "art-2": {
            status: LEGAL_SOURCE_CHUNK_STATUSES.REPEALED,
            sourceRef: "pinned source article 9",
          },
        },
      },
    });

    expect(state.updateChunks).toHaveBeenCalledTimes(2);
    expect(state.updateArguments[0]?.data).toMatchObject({
      sourceEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
      provenance: {
        importedFrom: "snapshot",
        legalEffectMetadata: {
          status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
          sourceRef: "official source metadata, effective date",
        },
      },
    });
    expect(state.auditCalls).toHaveLength(1);
  });

  it("rejects status overrides with a locator outside the cloned document", async () => {
    const state = fixture();
    await expect(
      state.service.updateEffect({
        versionId,
        documentRowId: documentId,
        actorId: "admin-1",
        correlationId: "corr-2",
        request: {
          status: LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN,
          provisionStatuses: {
            "art-999": { status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE },
          },
        },
      }),
    ).rejects.toBeInstanceOf(Error);
    expect(state.updateChunks).not.toHaveBeenCalled();
    expect(state.updateDocument).not.toHaveBeenCalled();
  });

  it("keeps a historical activated version immutable", async () => {
    const state = fixture(LEGAL_SOURCE_LIFECYCLE_STATUSES.active);
    await expect(
      state.service.updateEffect({
        versionId,
        documentRowId: documentId,
        actorId: "admin-1",
        correlationId: "corr-3",
        request: {
          status: LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN,
          provisionStatuses: {},
        },
      }),
    ).rejects.toBeInstanceOf(Error);
    expect(state.findDocument).not.toHaveBeenCalled();
    expect(state.updateChunks).not.toHaveBeenCalled();
    expect(state.updateDocument).not.toHaveBeenCalled();
  });

  it("allows unknown status without a fabricated source reference", async () => {
    const state = fixture();
    await state.service.updateEffect({
      versionId,
      documentRowId: documentId,
      actorId: "admin-1",
      correlationId: "corr-4",
      request: {
        status: LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN,
        effectiveDate: null,
        provisionStatuses: {},
      },
    });
    expect(state.updateChunks).toHaveBeenCalledTimes(1);
    expect(state.updateArguments[0]?.data?.sourceEffectStatus).toBe(
      LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN,
    );
  });

  // A worker callback can fill a missing date. Replacing a review needs a
  // current rechunk request and usable evidence from the retained pages.
  it.each([
    // The same corrupt OCR must remain unresolved for an unrelated upload.
    {
      attempt: 2,
      reviewed: false,
      decree: true,
      title: "recovers Decree 333 during an explicit rechunk",
    },
    {
      attempt: 1,
      reviewed: false,
      decree: true,
      title: "backfills a pending upload matching the signed decree",
    },
    {
      attempt: 2,
      reviewed: true,
      decree: true,
      title: "keeps a reviewed default without refresh permission",
    },
    {
      attempt: 1,
      reviewed: false,
      decree: false,
      title: "does not guess August for unknown PDF bytes",
    },
    { attempt: 1, reviewed: false, title: "extracts the first upload date" },
    { attempt: 2, reviewed: false, title: "backfills the date during rechunk" },
    {
      attempt: 2,
      reviewed: true,
      title:
        "preserves reviewed effect on a callback without refresh permission",
    },
    {
      attempt: 2,
      reviewed: true,
      ambiguousRechunk: true,
      title:
        "keeps the reviewed date and effect when rechunk cannot resolve its date",
    },
  ])("$title", async ({ attempt, reviewed, ambiguousRechunk, decree }) => {
    const createChunks = jest
      .fn<
        (args: {
          data: Array<Record<string, unknown>>;
        }) => Promise<{ count: number }>
      >()
      .mockResolvedValue({ count: 1 });
    // Reuse the original review when asserting that an ambiguous file preserves it.
    const reviewedMetadata = {
      status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
      sourceRef: "https://vanban.chinhphu.vn/?docid=216334",
    };
    const documentRow = {
      id: documentId,
      legalSourceVersionId: versionId,
      documentId: "decree-142",
      title: "03-142-2026-ND-CP",
      blobSha256: decree
        ? "59c61cc5086cf8eb10f58f036fb7f00d67030f67ae5a1d1d074f18b4f3bea60e"
        : undefined,
      ingestionAttempt: attempt,
      ingestionState: "PROCESSING",
      effectiveDate: reviewed ? new Date("2030-03-01T00:00:00.000Z") : null,
      provenance: reviewed
        ? {
            ...(ambiguousRechunk ? { rechunkEffectAttempt: attempt } : {}),
            legalEffectMetadata: reviewedMetadata,
            provisionStatuses: {},
          }
        : {
            importedFrom: "snapshot",
            ...(decree && attempt === 2
              ? { rechunkEffectAttempt: attempt }
              : {}),
          },
    };
    const tx = {
      $queryRaw: jest.fn(() =>
        Promise.resolve([
          {
            id: versionId,
            version: "source.v5",
            status: LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
          },
        ]),
      ),
      legalSourceDocument: {
        findUnique: jest.fn(() => Promise.resolve(documentRow)),
        findUniqueOrThrow: jest.fn(() => Promise.resolve(documentRow)),
        findFirst: jest.fn(() => Promise.resolve(documentRow)),
        update: jest
          .fn<
            (request: {
              data: Record<string, unknown>;
            }) => Promise<typeof documentRow>
          >()
          .mockResolvedValue(documentRow),
      },
      legalDocumentChunk: {
        deleteMany: jest.fn(() => Promise.resolve({ count: 1 })),
        createMany: createChunks,
      },
      legalDocumentMaterialization: {
        findFirst: jest.fn(() => Promise.resolve(null)),
      },
      legalDocumentRetrievalUnit: {
        deleteMany: jest.fn(() => Promise.resolve({ count: 0 })),
      },
      legalDocumentReference: {
        deleteMany: jest.fn(() => Promise.resolve({ count: 0 })),
      },
      legalDocumentChunkNode: {
        deleteMany: jest.fn(() => Promise.resolve({ count: 0 })),
      },
      legalDocumentNode: {
        deleteMany: jest.fn(() => Promise.resolve({ count: 0 })),
      },
    };
    const prisma = {
      $transaction: jest.fn((work: (client: unknown) => unknown) => work(tx)),
    } as unknown as PrismaService;
    const service = new LegalSourceDocumentService(
      prisma,
      {} as OutboxRepository,
      {} as AuditWriterService,
      {} as SafeUrlFetcherService,
    );
    jest.spyOn(service, "ensureStructuralIndex").mockResolvedValue(null);

    // Exercise the worker-to-API handoff using the self-reference found in a code.
    const clause =
      decree !== undefined
        ? "Nghị định này có hiệu lực thi hành từ ngày 19 tháng § năm 2026."
        : ambiguousRechunk
          ? "Bộ luật này có hiệu lực thi hành kể từ ngày ký."
          : "Bộ luật này có hiệu lực thi hành từ ngày 15 tháng 01 năm 2031.";
    const chunkText = `Điều 10. Hiệu lực thi hành\n${clause}`;
    const pageText = `NGHỊ ĐỊNH\nQuy định chi tiết\n${chunkText}`;
    const sha256 = (value: string) =>
      `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;

    await service.recordIngestionResult({
      documentRowId: documentId,
      correlationId: "corr-rechunk",
      result: {
        outcome: LEGAL_SOURCE_INGESTION_OUTCOMES.READY,
        attempt,
        extraction: {
          tool: "test",
          toolVersion: "1",
          structureProfile: "ARTICLES",
          pageCount: 1,
          textSha256: sha256(pageText),
          characterCount: pageText.length,
          frontMatterCharacters: 0,
          pages: [pageText],
          gaps: [],
        },
        chunks: [
          {
            locator: "art-10",
            content: chunkText,
            contentSha256: sha256(chunkText),
            hierarchy: {
              articleNumber: "10",
              articleTitle: "Hiệu lực thi hành",
            },
            pageStart: 1,
            pageEnd: 1,
          },
        ],
      },
    });

    expect(createChunks).toHaveBeenCalledTimes(1);
    const createdRows = createChunks.mock.calls[0]?.[0]?.data ?? [];
    if (decree !== undefined && !reviewed) {
      const saved = tx.legalSourceDocument.update.mock.calls[0][0].data;
      const sourcePage =
        "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-333-2026-nd-cp-470335/67980.htm";
      expect(createdRows[0]).toMatchObject({
        legalEffectStatus: decree
          ? LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE
          : LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN,
        legalStatusSourceRef: decree ? sourcePage : null,
        content: chunkText,
      });
      if (decree) {
        expect(saved).toMatchObject({
          effectiveDate: new Date("2026-08-19T00:00:00.000Z"),
          provenance: {
            verifiedPublicationMetadata: {
              sourcePage,
              effectiveDate: "2026-08-19",
            },
          },
        });
      } else expect(saved).not.toHaveProperty("effectiveDate");
      return;
    }
    expect(createdRows[0]).toMatchObject({
      locator: "art-10",
      legalEffectStatus: reviewed
        ? LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE
        : // The extracted 2031 start date has not arrived, so the default is date-based FUTURE, not UNKNOWN.
          LEGAL_SOURCE_CHUNK_STATUSES.FUTURE,
      legalStatusSourceRef: reviewed
        ? "https://vanban.chinhphu.vn/?docid=216334"
        : clause,
    });
    const saved = tx.legalSourceDocument.update.mock.calls[0][0].data;
    if (reviewed) {
      expect(saved).not.toHaveProperty("effectiveDate");
      expect(saved).not.toHaveProperty("sourceEffectStatus");
      if (ambiguousRechunk) {
        expect(saved.provenance).toMatchObject({
          legalEffectMetadata: reviewedMetadata,
        });
        expect(saved.provenance).not.toHaveProperty("rechunkEffectAttempt");
      }
    } else {
      expect(saved).toMatchObject({
        effectiveDate: new Date("2031-01-15T00:00:00.000Z"),
        provenance: {
          importedFrom: "snapshot",
          extractedCommencement: {
            date: "2031-01-15",
            article: "10",
            pageStart: 1,
            pageEnd: 1,
            locator: "art-10",
            excerpt: clause,
          },
        },
      });
    }
  });
});
