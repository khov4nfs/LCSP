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
