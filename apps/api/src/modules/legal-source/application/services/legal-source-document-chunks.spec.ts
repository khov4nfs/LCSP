import { expect, it, jest } from "@jest/globals";
import {
  LEGAL_DOCUMENT_GRAPH,
  LEGAL_SOURCE_CHUNK_STATUSES,
} from "@lcsp/contracts/legal-source";

import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import type { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import type { LegalDocumentGraphService } from "./legal-document-graph.service.js";
import { LegalSourceDocumentService } from "./legal-source-document.service.js";
import type { SafeUrlFetcherService } from "./safe-url-fetcher.service.js";

it("rebuilds stale graph references when reading existing chunks", async () => {
  const versionId = "version";
  const documentRowId = "document";
  // Simulate a source version with an old graph and no row at the deployed revisions.
  const findGraph = jest.fn(
    async ({
      where,
    }: {
      where: { materializationRevision?: string; parserRevision?: string };
    }) =>
      where.materializationRevision ===
        LEGAL_DOCUMENT_GRAPH.materializationRevision &&
      where.parserRevision === LEGAL_DOCUMENT_GRAPH.parserRevision
        ? null
        : { id: "old-graph" },
  );
  const findMappings = jest.fn(async (_args?: unknown) => []);
  const materialize = jest.fn(async (_versionId?: string) => ({
    materializationId: "new-graph",
  }));
  const prisma = {
    legalSourceDocument: {
      findFirst: jest.fn(async () => ({
        id: documentRowId,
        legalSourceVersionId: versionId,
      })),
    },
    legalDocumentChunk: {
      count: jest.fn(async () => 1),
      findMany: jest.fn(async () => [
        {
          id: "chunk",
          locator: "art-7::cl-1",
          content: "1. Xem khoản 2 Điều này.",
          contentSha256: "digest",
          legalEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
          pageStart: 1,
          pageEnd: 1,
        },
      ]),
    },
    legalDocumentMaterialization: { findFirst: findGraph },
    legalDocumentChunkNode: { findMany: findMappings },
    legalDocumentReference: { findMany: jest.fn(async () => []) },
    legalDocumentNode: { findMany: jest.fn(async () => []) },
  } as unknown as PrismaService;
  const service = new LegalSourceDocumentService(
    prisma,
    {} as OutboxRepository,
    {} as AuditWriterService,
    {} as SafeUrlFetcherService,
    { materialize } as unknown as LegalDocumentGraphService,
  );

  const page = await service.listChunks({
    documentRowId,
    versionId,
    query: { page: 1, pageSize: 25 },
    correlationId: "request",
  });

  expect(materialize).toHaveBeenCalledWith(versionId);
  expect(findMappings).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        materializationId: "new-graph",
        legalSourceVersionId: versionId,
        chunkId: { in: ["chunk"] },
      },
    }),
  );
  expect(page.items[0]?.contentSha256).toBe("digest");
});

it("filters chunks across the entire document when search is supplied", async () => {
  const versionId = "version";
  const documentRowId = "document";
  const allRows = [
    {
      id: "chunk-1",
      locator: "art-1::cl-1",
      content: "1. Phạm vi điều chỉnh.",
      contentSha256: "digest-1",
      hierarchy: { articleTitle: "Phạm vi điều chỉnh" },
      legalEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
      legalStatusSourceRef: null,
      pageStart: 1,
      pageEnd: 1,
    },
    {
      id: "chunk-27",
      locator: "art-27::cl-1::pt-b",
      content: "b) Không sử dụng thông tin tín dụng khi chưa có sự đồng ý.",
      contentSha256: "digest-27",
      hierarchy: {
        articleTitle: "Bảo vệ dữ liệu cá nhân trong hoạt động tài chính",
        clauseLeadIn: "Tổ chức, cá nhân hoạt động trong lĩnh vực tài chính:",
      },
      legalEffectStatus: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
      legalStatusSourceRef: null,
      pageStart: 12,
      pageEnd: 12,
    },
  ];
  const prisma = {
    legalSourceDocument: {
      findFirst: jest.fn(() =>
        Promise.resolve({
          id: documentRowId,
          legalSourceVersionId: versionId,
        }),
      ),
    },
    legalDocumentChunk: {
      count: jest.fn(() => Promise.resolve(allRows.length)),
      findMany: jest.fn(
        (args?: { where?: { id?: { in?: string[] } } }) => {
          if (args?.where?.id?.in) {
            const allowed = new Set(args.where.id.in);
            return Promise.resolve(
              allRows.filter((row) => allowed.has(row.id)),
            );
          }
          return Promise.resolve(allRows);
        },
      ),
    },
  } as unknown as PrismaService;
  const service = new LegalSourceDocumentService(
    prisma,
    {} as OutboxRepository,
    {} as AuditWriterService,
    {} as SafeUrlFetcherService,
  );

  // Search by Vietnamese human-readable locator ("Điều 27") even when pageSize=1 and chunk is outside page 1.
  const byLocator = await service.listChunks({
    documentRowId,
    versionId,
    query: { page: 1, pageSize: 1, search: "Điều 27" },
    correlationId: "request",
  });
  expect(byLocator.total).toBe(1);
  expect(byLocator.items.map((item) => item.locator)).toEqual([
    "art-27::cl-1::pt-b",
  ]);

  // Search by hierarchy metadata / content ("tín dụng").
  const byContent = await service.listChunks({
    documentRowId,
    versionId,
    query: { page: 1, pageSize: 1, search: "tín dụng" },
    correlationId: "request",
  });
  expect(byContent.total).toBe(1);
  expect(byContent.items[0]?.id).toBe("chunk-27");
});
