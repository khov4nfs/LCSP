import { expect, it, jest } from "@jest/globals";
import { LegalSourceLifecycleStatus } from "@prisma/client";
import {
  LEGAL_DOCUMENT_NODE_TYPES as Nodes,
  LEGAL_RELATION_GRANULARITIES,
  LEGAL_RELATION_DIRECTIONS,
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
} from "@lcsp/contracts/legal-source";

import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import type { LegalDocumentGraphService } from "./legal-document-graph.service.js";
import type { LegalRelationEffectsService } from "./legal-relation-effects.service.js";
import { LegalRelationService } from "./legal-relation.service.js";

it("names the external law from the enclosing clause even when no target node exists", async () => {
  // The point names three provisions. Only its parent clause names their law.
  const pointContent =
    "a) Thay thế cụm từ tại điểm b khoản 1 Điều 35, điểm b khoản 2 Điều 36 và khoản 3 Điều 60.";
  const targetText = "khoản 3 Điều 60";
  const reference = {
    referenceId: "reference",
    fromNodeId: "point",
    text: targetText,
    charStart: pointContent.indexOf(targetText),
  };
  const rows = [
    {
      nodeId: "point",
      parentNodeId: "clause",
      nodeType: Nodes.POINT,
      structuralPath: "/document/security/article/43/clause/1/point/a",
      label: "a",
      content: pointContent,
    },
    {
      nodeId: "clause",
      parentNodeId: null,
      nodeType: Nodes.CLAUSE,
      structuralPath: "/document/security/article/43/clause/1",
      label: "1",
      content: "1. Thay thế cụm từ của Luật Lưu trữ số\n33/2024/QH15 như sau:",
    },
  ].map((row) => ({ ...row, title: "", documentId: "security" }));
  // Model the Prisma query argument so call assertions retain their typed contract.
  const findReferences = jest
    .fn<(query: unknown) => Promise<(typeof reference)[]>>()
    .mockResolvedValue([reference]);
  const prisma = {
    legalSourceVersion: {
      findUnique: () =>
        Promise.resolve({
          id: "version",
          status: LegalSourceLifecycleStatus.DRAFT,
        }),
    },
    legalDocumentNode: {
      findMany: ({ where }: { where: { nodeId: { in: string[] } } }) =>
        Promise.resolve(
          rows.filter((row) => where.nodeId.in.includes(row.nodeId)),
        ),
    },
    legalDocumentReference: { findMany: findReferences },
    legalSourceDocument: { findMany: () => Promise.resolve([]) },
  } as unknown as PrismaService;
  const graphs = {
    current: () => Promise.resolve({ id: "graph" }),
  } as unknown as LegalDocumentGraphService;
  const effects = {
    evaluate: () =>
      Promise.resolve({
        states: new Map(),
        relations: [
          {
            id: "relation",
            referenceId: reference.referenceId,
            kind: LEGAL_RELATION_KINDS.AMENDS,
            granularity: LEGAL_RELATION_GRANULARITIES.PHRASE,
            reviewState: LEGAL_RELATION_REVIEW_STATES.CONFIRMED,
            fromDocumentId: "security",
            fromNodeId: "point",
            toDocumentId: null,
            toNodeId: null,
            targetText,
            evidenceText: pointContent,
          },
        ],
      }),
  } as unknown as LegalRelationEffectsService;
  const service = new LegalRelationService(
    prisma,
    {} as AuditWriterService,
    graphs,
    effects,
  );

  const [relation] = await service.list(
    "version",
    // Direct service calls receive parsed filters, including the schema default.
    { direction: LEGAL_RELATION_DIRECTIONS.BOTH },
    "request",
  );

  expect(relation).toMatchObject({
    toDocumentTitle: "Luật Lưu trữ số 33/2024/QH15",
    targetText,
    toDocumentId: null,
    toNodeId: null,
  });
  expect(findReferences).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        legalSourceVersionId: "version",
        materializationId: "graph",
        referenceId: { in: ["reference"] },
      },
    }),
  );
});

it("returns the full destination article once, including points and later clauses", async () => {
  // Clause 1 also has its own relation. A shared descendant must still appear only once in the article.
  const articlePath = "/document/ai-law/chapter/iv/article/21";
  const articleHeading = "Điều 21. Cơ chế thử nghiệm có kiểm soát";
  const rows = [
    {
      nodeId: "source",
      parentNodeId: null,
      nodeType: Nodes.CLAUSE,
      ordinal: 0,
      label: "1",
      title: "",
      content: "1. Theo Điều 21.",
      structuralPath: "/document/decree/article/21/clause/1",
    },
    {
      nodeId: "article",
      parentNodeId: null,
      nodeType: Nodes.ARTICLE,
      ordinal: 0,
      label: "21",
      title: "Cơ chế thử nghiệm có kiểm soát",
      content: articleHeading,
      structuralPath: articlePath,
    },
    {
      nodeId: "clause-2",
      parentNodeId: "article",
      nodeType: Nodes.CLAUSE,
      ordinal: 1,
      label: "2",
      title: "",
      content: "2. Trách nhiệm báo cáo.",
      structuralPath: `${articlePath}/clause/2`,
    },
    {
      nodeId: "point-a",
      parentNodeId: "clause-1",
      nodeType: Nodes.POINT,
      ordinal: 0,
      label: "a",
      title: "",
      content: "a) Giới hạn thử nghiệm.",
      structuralPath: `${articlePath}/clause/1/point/a`,
    },
    {
      nodeId: "clause-1",
      parentNodeId: "article",
      nodeType: Nodes.CLAUSE,
      ordinal: 0,
      label: "1",
      title: "",
      content: "1. Phạm vi thử nghiệm:",
      structuralPath: `${articlePath}/clause/1`,
    },
  ].map((row) => ({
    ...row,
    documentId: row.nodeId === "source" ? "decree" : "ai-law",
  }));
  const prisma = {
    legalSourceVersion: {
      findUnique: () =>
        Promise.resolve({
          id: "version",
          status: LegalSourceLifecycleStatus.DRAFT,
        }),
    },
    legalDocumentNode: {
      findMany: ({
        where,
      }: {
        where: { nodeId?: { in: string[] }; parentNodeId?: { in: string[] } };
      }) =>
        Promise.resolve(
          rows.filter(
            (row) =>
              where.nodeId?.in.includes(row.nodeId) ||
              (row.parentNodeId &&
                where.parentNodeId?.in.includes(row.parentNodeId)),
          ),
        ),
    },
    legalSourceDocument: { findMany: () => Promise.resolve([]) },
  } as unknown as PrismaService;
  const graphs = {
    current: () => Promise.resolve({ id: "graph" }),
  } as unknown as LegalDocumentGraphService;
  const effects = {
    evaluate: () =>
      Promise.resolve({
        states: new Map(),
        relations: ["article", "clause-1"].map((toNodeId) => ({
          id: toNodeId,
          referenceId: null,
          fromNodeId: "source",
          fromDocumentId: "decree",
          toNodeId,
          toDocumentId: "ai-law",
          kind: LEGAL_RELATION_KINDS.CITES,
        })),
      }),
  } as unknown as LegalRelationEffectsService;
  const service = new LegalRelationService(
    prisma,
    {} as AuditWriterService,
    graphs,
    effects,
  );

  const [article, clause] = await service.list(
    "version",
    // Direct service calls receive parsed filters, including the schema default.
    { direction: LEGAL_RELATION_DIRECTIONS.BOTH },
    "request",
  );

  expect(article?.toHierarchy).toMatchObject({
    article: articleHeading,
    articleText: [
      articleHeading,
      "1. Phạm vi thử nghiệm:",
      "a) Giới hạn thử nghiệm.",
      "2. Trách nhiệm báo cáo.",
    ].join("\n"),
  });
  expect(clause?.toHierarchy).toEqual({
    article: articleHeading,
    clause: "1. Phạm vi thử nghiệm:\na) Giới hạn thử nghiệm.",
  });
});
