import { describe, expect, it } from "@jest/globals";
import { HttpException, HttpStatus } from "@nestjs/common";
import { GetAssessmentPinnedLegalSourceChunksHandler } from "../../application/queries/get-assessment-pinned-legal-source-chunks/get-assessment-pinned-legal-source-chunks.handler.js";
import { GetAssessmentPinnedLegalSourceChunksQuery } from "../../application/queries/get-assessment-pinned-legal-source-chunks/get-assessment-pinned-legal-source-chunks.query.js";
import { GetAssessmentPinnedLegalSourceOriginalHandler } from "../../application/queries/get-assessment-pinned-legal-source-original/get-assessment-pinned-legal-source-original.handler.js";
import { GetAssessmentPinnedLegalSourceOriginalQuery } from "../../application/queries/get-assessment-pinned-legal-source-original/get-assessment-pinned-legal-source-original.query.js";
import { AssessmentLegalSourceController } from "./assessment-legal-source.controller.js";

describe("AssessmentPinnedLegalSource CQRS (P10 P1-01 historical pinned access)", () => {
  const assessmentId = "11111111-1111-4111-8111-111111111111";
  const v1VersionId = "22222222-2222-4222-8222-222222222222";
  const v1DocRowId = "33333333-3333-4333-8333-333333333333";
  const ruleSetVersionId = "44444444-4444-4444-8444-444444444444";

  it("jumps to page 2+ for a deep-linked locator on a historical v1 document and serves v1 original PDF", async () => {
    const listChunksCalls: unknown[] = [];
    const readOriginalCalls: unknown[] = [];
    const tx = {
      assessment: {
        findUnique: () =>
          Promise.resolve({
            ownerId: "owner-1",
            domainCase: { ruleSetVersionId },
          }),
      },
      complianceRuleSetVersion: {
        findUnique: () =>
          Promise.resolve({
            legalSourceVersionId: v1VersionId,
          }),
      },
      legalSourceVersion: {
        findUnique: () =>
          Promise.resolve({
            version: "v1-2025",
            legalSource: { name: "Vietnamese Privacy Corpus" },
          }),
      },
      legalSourceDocument: {
        findFirst: ({
          where,
        }: {
          where: { id: string; legalSourceVersionId: string };
        }) =>
          Promise.resolve(
            where.id === v1DocRowId &&
              where.legalSourceVersionId === v1VersionId
              ? {
                  id: v1DocRowId,
                  documentId: "91-2025-QH15",
                  title: "Luật Bảo vệ dữ liệu cá nhân",
                  sourceUrl:
                    "https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm",
                  sourceEffectStatus: "EFFECTIVE",
                  effectiveDate: new Date("2026-01-01T00:00:00Z"),
                  originalFileName: "91-2025-QH15.pdf",
                  blobSha256: "a".repeat(64),
                  _count: { chunks: 3 },
                }
              : null,
          ),
      },
      legalDocumentChunk: {
        findMany: () =>
          Promise.resolve([
            { locator: "art-1::cl-1" },
            { locator: "art-10::cl-1" },
            { locator: "art-20::cl-2" },
          ]),
      },
    };
    const prisma = {
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    } as never;

    const documents = {
      listChunks: (input: {
        query: { page: number; pageSize: number };
        activeOnly?: boolean;
        versionId?: string;
      }) => {
        listChunksCalls.push(input);
        return Promise.resolve({
          items: [
            {
              id: "55555555-5555-4555-8555-555555555555",
              locator: "art-20::cl-2",
              content:
                "2. Cơ quan, tổ chức, cá nhân chuyển dữ liệu cá nhân xuyên biên giới...",
              contentSha256: "b".repeat(64),
              hierarchy: { article: "Điều 20", clause: "Khoản 2" },
              legalEffectStatus: "EFFECTIVE",
              legalStatusSourceRef: null,
              pageStart: 25,
              pageEnd: 25,
            },
          ],
          total: 3,
          page: input.query.page,
          pageSize: input.query.pageSize,
        });
      },
      readOriginal: (
        docId: string,
        scope: { versionId?: string; activeOnly?: boolean },
      ) => {
        readOriginalCalls.push({ docId, scope });
        return Promise.resolve({
          bytes: Buffer.from("%PDF-1.4-v1"),
          mediaType: "application/pdf",
          fileName: "91-2025-QH15.pdf",
          sha256: "a".repeat(64),
        });
      },
    } as never;

    const chunksHandler = new GetAssessmentPinnedLegalSourceChunksHandler(
      prisma,
      documents,
    );
    const originalHandler = new GetAssessmentPinnedLegalSourceOriginalHandler(
      prisma,
      documents,
    );

    const chunksResult = await chunksHandler.execute(
      new GetAssessmentPinnedLegalSourceChunksQuery(
        assessmentId,
        v1DocRowId,
        { userId: "owner-1" } as never,
        1,
        2,
        "art-20::cl-2",
        "corr-1",
      ),
    );
    expect(chunksResult.chunks.page).toBe(2);
    expect(chunksResult.matchedLocator).toBe("art-20::cl-2");
    expect(listChunksCalls[0]).toMatchObject({
      versionId: v1VersionId,
      activeOnly: false,
      query: { page: 2, pageSize: 2 },
    });

    const originalResult = await originalHandler.execute(
      new GetAssessmentPinnedLegalSourceOriginalQuery(
        assessmentId,
        v1DocRowId,
        { userId: "owner-1" } as never,
        "corr-1",
      ),
    );
    expect(readOriginalCalls[0]).toEqual({
      docId: v1DocRowId,
      scope: { versionId: v1VersionId, activeOnly: false },
    });
    expect(originalResult.sha256).toBe("a".repeat(64));

    // Thin controller delegates to QueryBus
    const dispatched: unknown[] = [];
    const controller = new AssessmentLegalSourceController({
      execute: (q: unknown) => {
        dispatched.push(q);
        return Promise.resolve(chunksResult);
      },
    } as never);
    const env = await controller.chunks(
      assessmentId,
      v1DocRowId,
      { page: 1, pageSize: 2, locator: "art-20::cl-2" },
      { correlationId: "corr-1", rbacContext: { userId: "owner-1" } } as never,
    );
    expect(env.ok).toBe(true);
    expect(dispatched[0]).toBeInstanceOf(
      GetAssessmentPinnedLegalSourceChunksQuery,
    );
  });

  it("denies cross-tenant actor with 404", async () => {
    const tx = {
      assessment: {
        findUnique: () =>
          Promise.resolve({
            ownerId: "owner-1",
            domainCase: { ruleSetVersionId },
          }),
      },
    };
    const prisma = {
      $transaction: <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    } as never;
    const handler = new GetAssessmentPinnedLegalSourceChunksHandler(
      prisma,
      {} as never,
    );
    try {
      await handler.execute(
        new GetAssessmentPinnedLegalSourceChunksQuery(
          assessmentId,
          v1DocRowId,
          { userId: "other-user" } as never,
          1,
          25,
          undefined,
          "corr-2",
        ),
      );
      throw new Error("Expected 404");
    } catch (err) {
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(HttpStatus.NOT_FOUND);
    }
  });
});
