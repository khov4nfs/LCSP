import { describe, expect, it, jest } from "@jest/globals";

import type { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import type { RbacRequestContext } from "../../../../../platform/rbac/interfaces/rbac-request.interface.js";
import type { LegalSourceDocumentService } from "../../../../legal-source/application/services/legal-source-document.service.js";
import { GetAssessmentPinnedLegalSourceChunksHandler } from "./get-assessment-pinned-legal-source-chunks.handler.js";
import { GetAssessmentPinnedLegalSourceChunksQuery } from "./get-assessment-pinned-legal-source-chunks.query.js";

const OWNER = "user-1";
const ASSESSMENT = "assessment-1";
const RULE_SET = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SOURCE_VERSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DOCUMENT_ROW = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOCUMENT_TITLE = "Law on Records Management";

function build() {
  const tx = {
    assessment: {
      findUnique: jest.fn((args: unknown) => {
        void args;
        return Promise.resolve({
          ownerId: OWNER,
          domainCase: { ruleSetVersionId: RULE_SET },
        });
      }),
    },
    complianceRuleSetVersion: {
      findUnique: jest.fn((args: unknown) => {
        void args;
        return Promise.resolve({ legalSourceVersionId: SOURCE_VERSION });
      }),
    },
    legalSourceVersion: {
      // Stored data still carries a parent row name; the handler must not use it as the label.
      findUnique: jest.fn((args: unknown) => {
        void args;
        return Promise.resolve({
          version: "legal-library.v3",
          legalSource: { name: "Legacy parent source name" },
        });
      }),
    },
    legalSourceDocument: {
      findFirst: jest.fn((args: unknown) => {
        void args;
        return Promise.resolve({
          id: DOCUMENT_ROW,
          documentId: "DOC-1",
          title: DOCUMENT_TITLE,
          sourceUrl: null,
          sourceEffectStatus: null,
          effectiveDate: null,
          originalFileName: null,
          blobSha256: null,
          _count: { chunks: 0 },
        });
      }),
    },
    legalDocumentChunk: {
      findMany: jest.fn((args: unknown) => {
        void args;
        return Promise.resolve([]);
      }),
    },
  };
  const listChunks = jest.fn((args: unknown) => {
    void args;
    return Promise.resolve({ items: [], total: 0, page: 1, pageSize: 20 });
  });
  const handler = new GetAssessmentPinnedLegalSourceChunksHandler(
    {
      $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    } as unknown as PrismaService,
    { listChunks } as unknown as LegalSourceDocumentService,
  );
  return { handler };
}

const actor = { userId: OWNER } as RbacRequestContext;

describe("Assessment pinned legal source chunks", () => {
  it("sourceName is the document title", async () => {
    const { handler } = build();

    const response = await handler.execute(
      new GetAssessmentPinnedLegalSourceChunksQuery(
        ASSESSMENT,
        DOCUMENT_ROW,
        actor,
        1,
        20,
        undefined,
        "correlation",
      ),
    );

    expect(response.sourceName).toBe(DOCUMENT_TITLE);
    expect(response.document.title).toBe(DOCUMENT_TITLE);
    expect(response.version).toBe("legal-library.v3");
  });

  it("forwards search to listChunks and skips locator page-jumping while searching", async () => {
    const tx = {
      assessment: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            ownerId: OWNER,
            domainCase: { ruleSetVersionId: RULE_SET },
          }),
        ),
      },
      complianceRuleSetVersion: {
        findUnique: jest.fn(() =>
          Promise.resolve({ legalSourceVersionId: SOURCE_VERSION }),
        ),
      },
      legalSourceVersion: {
        findUnique: jest.fn(() =>
          Promise.resolve({ version: "legal-library.v3" }),
        ),
      },
      legalSourceDocument: {
        findFirst: jest.fn(() =>
          Promise.resolve({
            id: DOCUMENT_ROW,
            documentId: "DOC-1",
            title: DOCUMENT_TITLE,
            sourceUrl: null,
            sourceEffectStatus: null,
            effectiveDate: null,
            originalFileName: null,
            blobSha256: null,
            _count: { chunks: 50 },
          }),
        ),
      },
      legalDocumentChunk: {
        findMany: jest.fn(() =>
          Promise.resolve([{ locator: "art-1" }, { locator: "art-27::cl-1" }]),
        ),
      },
    };
    const listChunks = jest.fn((args: unknown) => {
      void args;
      return Promise.resolve({ items: [], total: 0, page: 1, pageSize: 25 });
    });
    const handler = new GetAssessmentPinnedLegalSourceChunksHandler(
      {
        $transaction: (work: (client: typeof tx) => Promise<unknown>) =>
          work(tx),
      } as unknown as PrismaService,
      { listChunks } as unknown as LegalSourceDocumentService,
    );

    await handler.execute(
      new GetAssessmentPinnedLegalSourceChunksQuery(
        ASSESSMENT,
        DOCUMENT_ROW,
        actor,
        1,
        25,
        "art-27::cl-1",
        "correlation",
        "Điều 40",
      ),
    );

    expect(tx.legalDocumentChunk.findMany).not.toHaveBeenCalled();
    expect(listChunks).toHaveBeenCalledWith(
      expect.objectContaining({
        query: { page: 1, pageSize: 25, search: "Điều 40" },
      }),
    );
  });
});
