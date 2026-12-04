import { describe, expect, it } from "@jest/globals";
import { LegalEffectStatus, LegalSourceLifecycleStatus } from "@prisma/client";
import {
  LEGAL_DOCUMENT_NODE_TYPES as N,
  LEGAL_REFERENCE_RESOLUTION_STATES as R,
  LEGAL_REFERENCE_RESOLUTION_STATES as ReferenceStates,
} from "@lcsp/contracts/legal-source";
import {
  LEGAL_RULE_REFERENCE_PREVIEW_LIMITS as ReferenceLimits,
  legalRuleSourceProvisionPageSchema,
} from "@lcsp/contracts/legal-rule-catalog";
import { buildLegalDocumentGraph } from "../../../legal-source/domain/document-graph.js";
import { fullPreparationReferences } from "./legal-rule-reference-context.js";
import {
  composeLegalSourceProvisions,
  LegalRuleCatalogService,
} from "./legal-rule-catalog.service.js";

const documentId = "134-2025-QH15";
const clauseLeadIn =
  "Nhà cung cấp hệ thống trí tuệ nhân tạo có rủi ro cao có trách nhiệm sau đây:";
const hierarchy = {
  articleNumber: 14,
  articleTitle: "Quản lý hệ thống trí tuệ nhân tạo có rủi ro cao",
  clauseNumber: 1,
  clauseHeading: `1. ${clauseLeadIn}`,
  clauseLeadIn,
};

function chunk(
  locator: string,
  content: string,
  legalEffectStatus: LegalEffectStatus = LegalEffectStatus.EFFECTIVE,
) {
  return {
    id: locator,
    documentId,
    locator,
    content,
    contentSha256: `hash-${locator}`,
    hierarchy,
    legalEffectStatus,
  };
}

const principle = {
  ...chunk(
    "art-4::cl-1",
    "1. Lấy con người làm trung tâm; bảo đảm quyền con người.",
  ),
  hierarchy: { articleNumber: 4, clauseNumber: 1 },
};
const point = chunk(
  "art-14::cl-1::pt-d",
  "d) Thiết kế hệ thống bảo đảm khả năng giám sát và can thiệp của con người đối với hệ thống;",
);
const sibling = chunk("art-14::cl-1::pt-g", "g) Phối hợp trong kiểm tra.");
const article = chunk("art-14", `Điều 14. ${hierarchy.articleTitle}`);

describe("source provisions for selected preparation", () => {
  it("adds resolved, ambiguous and missing reference previews while keeping import citations exact", async () => {
    // Use extracted pages and the real resolver so the test covers chunk-to-node mapping.
    const sourceVersionId = "00000000-0000-4000-8000-000000000001";
    const referencedLeadIn = "Áp dụng Điều 21 theo các yêu cầu sau:";
    const sourcePoint = {
      ...point,
      content:
        "d) Áp dụng khoản 1 Điều 18; xem Điều 99; xem Điều 20; áp dụng khoản 9 Điều 3 của Luật số 71/2025/QH15.",
      hierarchy: {
        ...hierarchy,
        clauseLeadIn: referencedLeadIn,
        clauseHeading: `1. ${referencedLeadIn}`,
      },
      pageStart: null,
      pageEnd: null,
    };
    const title = "Luật Trí tuệ nhân tạo";
    const foreignTitle = "Luật số 71/2025/QH15";
    const foreignId = "71-2025-QH15";
    const graph = buildLegalDocumentGraph(sourceVersionId, [
      {
        documentId,
        title,
        sourceSha256: "fixture",
        snapshotPath: "fixture.txt",
        extraction: {
          pages: [
            `${article.content}\n1. ${referencedLeadIn}\n${sourcePoint.content}\nĐiều 18. Giám sát\n1. Thực hiện như sau:\na) Lưu hồ sơ giám sát.\nĐiều 20. Quy định thứ nhất\nNội dung thứ nhất.\nĐiều 20. Quy định thứ hai\nNội dung thứ hai.\nĐiều 21. Hồ sơ\nLưu hồ sơ theo hướng dẫn.`,
          ],
        },
        chunks: [sourcePoint],
      },
      {
        documentId: foreignId,
        title: foreignTitle,
        sourceSha256: "foreign-fixture",
        snapshotPath: "foreign.txt",
        extraction: {
          pages: [
            `Điều 3. Quy định đích\n9. ${"Nội dung nguồn. ".repeat(120)}`,
          ],
        },
        chunks: [],
      },
    ]);
    const full = fullPreparationReferences(graph, [sourcePoint.id]);
    const clauseRef = full.find((ref) => ref.text.includes("khoản 1 Điều 18"));
    expect(
      clauseRef?.target?.nodes.map((node) => node.content).join("\n"),
    ).toContain("Điều 18. Giám sát");
    expect(
      clauseRef?.target?.nodes.map((node) => node.content).join("\n"),
    ).toContain("a) Lưu hồ sơ giám sát.");
    const longRef = full.find((ref) => ref.target?.documentId === foreignId);
    expect(
      longRef?.target?.nodes.map((node) => node.content).join("\n").length,
    ).toBeGreaterThan(ReferenceLimits.excerptCharacters);
    expect(full.find((ref) => ref.text.includes("Điều 99"))?.target).toBeNull();
    // Resolve the fixtures as promises to match the Prisma query contract.
    const prisma = {
      legalSourceVersion: {
        findUnique: () =>
          Promise.resolve({
            id: sourceVersionId,
            status: LegalSourceLifecycleStatus.ACTIVE,
            retrievalIndexes: [{}],
          }),
      },
      legalSourceDocument: {
        findUnique: () => Promise.resolve({ documentId, title }),
      },
      legalDocumentChunk: { findMany: () => Promise.resolve([sourcePoint]) },
    };
    const service = Reflect.construct(LegalRuleCatalogService, [
      prisma,
      {},
      {
        // Check the requested identifiers before resolving the graph fixture.
        referenceEvidence: (
          version: string,
          document: string,
          chunkIds: string[],
        ) => {
          expect([version, document, chunkIds]).toEqual([
            sourceVersionId,
            documentId,
            [sourcePoint.id],
          ]);
          return Promise.resolve(graph);
        },
      },
    ]) as LegalRuleCatalogService;
    const page = await service.sourceProvisions(
      { sourceVersionId, documentId, page: 1, pageSize: 1 },
      "test",
    );
    expect(legalRuleSourceProvisionPageSchema.safeParse(page).success).toBe(
      true,
    );
    expect(page.items).toEqual([
      expect.objectContaining({
        locator: sourcePoint.locator,
        citationLocatorRefs: [{ documentId, locator: sourcePoint.locator }],
        referenceContext: [
          expect.objectContaining({
            resolutionState: ReferenceStates.RESOLVED,
            target: expect.objectContaining({
              documentId,
              excerpt: expect.stringContaining("Lưu hồ sơ giám sát."),
            }),
          }),
          expect.objectContaining({
            resolutionState: ReferenceStates.UNRESOLVED,
            target: null,
          }),
          expect.objectContaining({
            resolutionState: ReferenceStates.AMBIGUOUS,
            target: null,
          }),
          expect.objectContaining({
            resolutionState: ReferenceStates.RESOLVED,
            target: expect.objectContaining({
              documentId: foreignId,
              documentTitle: foreignTitle,
              locator: expect.stringContaining("/article/3/clause/9"),
              truncated: true,
            }),
          }),
          expect.objectContaining({
            text: "Điều 21",
            resolutionState: ReferenceStates.RESOLVED,
            target: expect.objectContaining({
              excerpt: expect.stringContaining("Lưu hồ sơ theo hướng dẫn."),
            }),
          }),
        ],
      }),
    ]);
    expect(page.items[0].referenceContext?.[3].target?.excerpt.length).toBe(
      ReferenceLimits.excerptCharacters,
    );
  });

  it("pins the selected point and exact effective ancestor chunks only", () => {
    const { items } = composeLegalSourceProvisions({
      sourceVersionId: "source",
      documentId,
      documentTitle: "Luật Trí tuệ nhân tạo",
      chunks: [
        principle,
        article,
        chunk("art-14::cl-1", `1. ${clauseLeadIn}`),
        point,
        sibling,
      ],
    });
    expect(
      items.find((item) => item.locator === point.locator)?.citationLocatorRefs,
    ).toEqual(
      [point.locator, "art-14::cl-1", article.locator].map((locator) => ({
        documentId,
        locator,
      })),
    );
    expect(
      items.find((item) => item.locator === principle.locator)
        ?.citationLocatorRefs,
    ).toEqual([{ documentId, locator: principle.locator }]);
  });

  it("offers only the deepest provisions even when the parent is substantive", () => {
    const parentArticle = {
      ...article,
      content: article.content + "\nQuy định chung phải được áp dụng.",
      hierarchy: { ...hierarchy, independentlySubstantive: true },
    };
    const parentClause = {
      ...chunk("art-14::cl-1", "1. Điều kiện chung phải được đáp ứng."),
      hierarchy: { ...hierarchy, independentlySubstantive: true },
    };
    const { items } = composeLegalSourceProvisions({
      sourceVersionId: "source",
      documentId,
      documentTitle: "Luật Trí tuệ nhân tạo",
      chunks: [parentArticle, parentClause, point, sibling, principle],
    });
    expect(items.map((item) => item.locator)).toEqual([
      principle.locator,
      point.locator,
      sibling.locator,
    ]);
    expect(items[1].description).toContain(parentArticle.content);
    expect(items[1].description).toContain(parentClause.content);
    expect(items[1].citationLocatorRefs.map((ref) => ref.locator)).toEqual([
      point.locator,
      parentClause.locator,
      parentArticle.locator,
    ]);
  });

  it("pins a retained setup-only parent without offering it as an independent rule", () => {
    const parent = {
      ...chunk("art-14::cl-1", `1. ${clauseLeadIn}`),
      hierarchy: { ...hierarchy, independentlySubstantive: false },
    };
    const { items } = composeLegalSourceProvisions({
      sourceVersionId: "source",
      documentId,
      documentTitle: "Luật Trí tuệ nhân tạo",
      chunks: [parent, point],
    });
    expect(items.map((item) => item.locator)).toEqual([point.locator]);
    expect(items[0]?.citationLocatorRefs).toEqual([
      { documentId, locator: point.locator },
      { documentId, locator: parent.locator },
    ]);
  });

  it("does not use an absent or non-effective lead-in as a pinned citation", () => {
    for (const chunks of [
      [point],
      [
        point,
        chunk("art-14::cl-1", `1. ${clauseLeadIn}`, LegalEffectStatus.UNKNOWN),
      ],
    ]) {
      const { items } = composeLegalSourceProvisions({
        sourceVersionId: "source",
        documentId,
        documentTitle: "Luật Trí tuệ nhân tạo",
        chunks,
      });
      expect(
        items.find((item) => item.locator === point.locator)
          ?.citationLocatorRefs,
      ).toEqual([{ documentId, locator: point.locator }]);
    }
  });

  it("ignores an unrelated ancestor chunk whose articleTitle conflicts with the provision", () => {
    const unrelatedArticle = {
      ...chunk(
        "art-1",
        "Điều 1. Thông tin tổ chức và hệ thống thử nghiệm\nTên tổ chức: ...",
      ),
      hierarchy: {
        ...hierarchy,
        articleNumber: "1",
        articleTitle: "Thông tin tổ chức và hệ thống thử nghiệm",
        articleHeading: "Điều 1. Thông tin tổ chức và hệ thống thử nghiệm",
        articleLeadIn: "",
        clauseNumber: undefined,
        clauseHeading: undefined,
        clauseNumbering: undefined,
        clauseLeadIn: undefined,
      },
    };
    const decreePoint = {
      ...chunk("art-1::cl-1::pt-a", "a) Khoản 4 Điều 8."),
      hierarchy: {
        articleNumber: "1",
        articleTitle: "Phạm vi điều chỉnh",
        articleHeading: "Điều 1. Phạm vi điều chỉnh",
        articleLeadIn: "",
        clauseNumber: "1",
        clauseHeading: "1. Nghị định này quy định chi tiết:",
        clauseNumbering: "1.",
        clauseLeadIn: "Nghị định này quy định chi tiết:",
      },
    };
    const { items } = composeLegalSourceProvisions({
      sourceVersionId: "source",
      documentId,
      documentTitle: "Nghị định",
      chunks: [unrelatedArticle, decreePoint],
    });
    const composed = items.find((item) => item.locator === decreePoint.locator);
    expect(composed?.description).toBeDefined();
    expect(composed?.description).not.toContain("Thông tin tổ chức");
    expect(composed?.citationLocatorRefs).toEqual([
      { documentId, locator: decreePoint.locator },
    ]);
  });

  it("includes transitive 2-hop deep references in fullPreparationReferences", () => {
    const graph = {
      materializationId: "mat-deep",
      legalSourceVersionId: "source",
      version: 1,
      contentHash: "hash-deep",
      createdAt: "2026-01-01T00:00:00.000Z",
      limitations: [],
      nodes: [
        {
          nodeId: "doc-1",
          documentId,
          nodeType: N.DOCUMENT,
          parentNodeId: null,
          ordinal: 0,
          label: "doc",
          title: "Nghị định 142",
          structuralPath: "/document/doc",
          content: "",
          contentHash: "h0",
          legalEffectStatus: LegalEffectStatus.EFFECTIVE,
          legalStatusSourceRef: null,
          pageStart: 1,
          pageEnd: 1,
          charStart: 0,
          charEnd: 0,
        },
        {
          nodeId: "node-pt-a",
          documentId,
          nodeType: N.POINT,
          parentNodeId: "doc-1",
          ordinal: 1,
          label: "a",
          title: "",
          structuralPath: "art-17::cl-5::pt-a",
          content: "a) Nghĩa vụ theo khoản 1 Điều này;",
          contentHash: "h1",
          legalEffectStatus: LegalEffectStatus.EFFECTIVE,
          legalStatusSourceRef: null,
          pageStart: 1,
          pageEnd: 1,
          charStart: 0,
          charEnd: 34,
        },
        {
          nodeId: "node-cl-1",
          documentId,
          nodeType: N.CLAUSE,
          parentNodeId: "doc-1",
          ordinal: 2,
          label: "1",
          title: "",
          structuralPath: "art-17::cl-1",
          content: "1. Áp dụng theo khoản 2 Điều 11.",
          contentHash: "h2",
          legalEffectStatus: LegalEffectStatus.EFFECTIVE,
          legalStatusSourceRef: null,
          pageStart: 1,
          pageEnd: 1,
          charStart: 35,
          charEnd: 67,
        },
        {
          nodeId: "node-cl-2",
          documentId,
          nodeType: N.CLAUSE,
          parentNodeId: "doc-1",
          ordinal: 3,
          label: "2",
          title: "",
          structuralPath: "art-11::cl-2",
          content: "2. Nội dung Điều 11 Khoản 2.",
          contentHash: "h3",
          legalEffectStatus: LegalEffectStatus.EFFECTIVE,
          legalStatusSourceRef: null,
          pageStart: 1,
          pageEnd: 1,
          charStart: 68,
          charEnd: 96,
        },
      ],
      chunkMappings: [
        {
          chunkId: "chunk-pt-a",
          documentId,
          locator: "art-17::cl-5::pt-a",
          legalDocumentNodeId: "node-pt-a",
        },
      ],
      references: [
        {
          referenceId: "ref-hop-1",
          fromNodeId: "node-pt-a",
          toNodeId: "node-cl-1",
          text: "khoản 1",
          charStart: 16,
          charEnd: 23,
          resolutionState: R.RESOLVED,
          candidateNodeIds: ["node-cl-1"],
        },
        {
          referenceId: "ref-hop-2",
          fromNodeId: "node-cl-1",
          toNodeId: "node-cl-2",
          text: "khoản 2 Điều 11",
          charStart: 16,
          charEnd: 31,
          resolutionState: R.RESOLVED,
          candidateNodeIds: ["node-cl-2"],
        },
      ],
    };

    const full = fullPreparationReferences(graph, ["chunk-pt-a"]);
    expect(new Set(full.map((r) => r.referenceId))).toEqual(
      new Set(["ref-hop-1", "ref-hop-2"]),
    );
  });
});
