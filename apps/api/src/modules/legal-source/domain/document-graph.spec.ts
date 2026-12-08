import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_DOCUMENT_NODE_TYPES as N,
  LEGAL_REFERENCE_RESOLUTION_STATES as R,
} from "@lcsp/contracts/legal-source";
import { readFileSync } from "node:fs";
import {
  buildLegalDocumentGraph,
  buildLegalRetrievalUnits,
  resolveRequiredInstrumentLabel,
  type StructuralSourceDocument,
} from "./document-graph.js";
import { classifyLegalRelations } from "./legal-relation-classifier.js";

const version = "00000000-0000-4000-8000-000000000001";
function document(
  pages: string[],
  documentId = "synthetic",
): StructuralSourceDocument {
  return {
    documentId,
    title: "Synthetic structural fixture",
    sourceSha256: "synthetic-original-hash",
    snapshotPath: "synthetic.txt",
    extraction: { pages, pageCount: pages.length },
    chunks: [],
  };
}
const vn =
  "Chương I\nQuy định chung\nMục 1. Phạm vi\nĐiều 1. Định nghĩa\n1. Nội dung thứ nhất.\na) Nội dung điểm a.\nb) Xem khoản 1 Điều 2.\nĐiều 2. Nghĩa vụ\n1. Nội dung thứ hai.";
const eu =
  "Title I\nChapter I\nSection 1\nArticle 1 — Definitions\nParagraph 1. Text.\nPoint (a) Text.\nArticle 2 — Duty\nParagraph 1. See Article 1(1)(a).";
describe("Legal Document AST: structural interpretation only", () => {
  it.each(["a) Còn hiệu lực.", "a) Còn  hiệu lực."])(
    "maps point chunks precisely even when PDF whitespace differs: %s",
    (firstPoint) => {
      const input = document([
        `Điều 1. Nội dung\n1. Các điểm sau:\n${firstPoint}\nđ) Đã bãi bỏ.`,
      ]);
      input.chunks = [
        {
          id: "a",
          locator: "art-1::cl-1::pt-a",
          content: "a) Còn hiệu lực.",
          contentSha256: "a",
          hierarchy: {},
          pageStart: null,
          pageEnd: null,
          legalEffectStatus: "EFFECTIVE",
          legalStatusSourceRef: "official amendment",
        },
        {
          id: "d",
          locator: "art-1::cl-1::pt-đ",
          content: "đ) Đã bãi bỏ.",
          contentSha256: "d",
          hierarchy: {},
          pageStart: null,
          pageEnd: null,
          legalEffectStatus: "REPEALED",
          legalStatusSourceRef: "official amendment",
        },
      ];
      const graph = buildLegalDocumentGraph(version, [input]);
      const points = graph.nodes.filter((n) => n.nodeType === N.POINT);
      expect(points.map((n) => [n.label, n.legalEffectStatus])).toEqual([
        ["a", "EFFECTIVE"],
        ["đ", "REPEALED"],
      ]);
      expect(
        graph.chunkMappings.map(
          (m) => points.find((n) => n.nodeId === m.legalDocumentNodeId)?.label,
        ),
      ).toEqual(["a", "đ"]);
    },
  );
  it("materializes the final eight-Article fixture with real cross-page hierarchy and resolved references before model calls", () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL(
          "../../../../../../tests/fixtures/legal-graph/extraction.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { extraction: { pages: string[] } };
    const input = document(fixture.extraction.pages);
    input.provenance = {
      legalEffectMetadata: {
        status: "EFFECTIVE",
        sourceRef: "synthetic-fixture",
      },
    };
    const graph = buildLegalDocumentGraph(version, [input]);
    expect(graph.nodes.filter((n) => n.nodeType === N.ARTICLE)).toHaveLength(8);
    expect(graph.nodes.filter((n) => n.nodeType === N.CHAPTER)).toHaveLength(2);
    expect(graph.references.length).toBeGreaterThan(10);
    expect(
      graph.references.every((r) => r.resolutionState === R.RESOLVED),
    ).toBe(true);
    expect(
      graph.nodes.find((n) => n.nodeType === N.ARTICLE && n.label === "2"),
    ).toMatchObject({ pageStart: 1, pageEnd: 2 });
    expect(
      graph.nodes.find((n) => n.nodeType === N.ARTICLE && n.label === "4"),
    ).toMatchObject({ pageStart: 2, pageEnd: 3 });
  });
  it("preserves detected extraction gaps as immutable graph limitations, not missing legal claims", () => {
    const input = document(
      ["Article 1. An extracted legal sentence.", ""],
      "partially-extracted-source",
    );
    input.extraction = {
      pages: ["Article 1. An extracted legal sentence.", ""],
      pageCount: 2,
      gaps: [{ kind: "NO_TEXT_LAYER", page: 2 }],
    };
    const partial = buildLegalDocumentGraph(version, [input]);
    expect(partial.extractionGaps).toEqual([
      {
        documentId: "partially-extracted-source",
        kind: "NO_TEXT_LAYER",
        page: 2,
      },
    ]);
    input.extraction = {
      pages: ["Article 1. An extracted legal sentence.", ""],
      pageCount: 2,
      gaps: [],
    };
    const complete = buildLegalDocumentGraph(version, [input]);
    expect(complete.extractionGaps).toEqual([]);
    expect(complete.nodes.map((node) => node.nodeId)).toEqual(
      partial.nodes.map((node) => node.nodeId),
    );
    expect(complete.materializationId).not.toBe(partial.materializationId);
    expect(complete.graphDigest).not.toBe(partial.graphDigest);
  });
  it("propagates recorded effect without interpreting source wording and preserves status on point children", () => {
    const input = document([
      "Preface. A keeper must keep a ledger.\nArticle 1. Text\n1. A duty.\na) Detail.",
    ]);
    input.provenance = {
      legalEffectMetadata: {
        status: "EFFECTIVE",
        sourceRef: "source:synthetic-effect",
      },
    };
    const graph = buildLegalDocumentGraph(version, [input]);
    expect(
      graph.nodes.every(
        (n) =>
          n.legalEffectStatus === "EFFECTIVE" &&
          n.legalStatusSourceRefs[0] === "source:synthetic-effect",
      ),
    ).toBe(true);
    input.provenance = null;
    expect(
      buildLegalDocumentGraph(version, [input]).nodes.every(
        (n) => n.legalEffectStatus === "UNKNOWN",
      ),
    ).toBe(true);
  });
  it("retains Vietnam-like chapter/section/article/clause/point hierarchy and resolves intra-document references", () => {
    const g = buildLegalDocumentGraph(version, [document([vn])]);
    const point = g.nodes.find(
      (n) => n.nodeType === N.POINT && n.label === "b",
    )!;
    expect(g.nodes.find((n) => n.nodeId === point.parentNodeId)?.nodeType).toBe(
      N.CLAUSE,
    );
    expect(point.structuralPath).toContain(
      "/chapter/i/section/1/article/1/clause/1/point/b",
    );
    const ref = g.references.find((r) => r.text === "khoản 1 Điều 2")!;
    expect(ref.resolutionState).toBe(R.RESOLVED);
    expect(
      g.nodes.find((n) => n.nodeId === ref.toNodeId)?.structuralPath,
    ).toContain("/article/2/clause/1");
  });
  it("supports EU hierarchy, explicit paragraph/point and cross Article references", () => {
    const g = buildLegalDocumentGraph(version, [document([eu])]);
    const r = g.references.find((r) => r.text === "Article 1(1)(a)")!;
    expect(r.resolutionState).toBe(R.RESOLVED);
    expect(g.nodes.find((n) => n.nodeId === r.toNodeId)?.nodeType).toBe(
      N.POINT,
    );
    expect(g.nodes.some((n) => n.nodeType === N.TITLE)).toBe(true);
  });
  it("supports US title/chapter/subchapter/section/subsection/paragraph", () => {
    const g = buildLegalDocumentGraph(version, [
      document([
        "Title 1\nChapter 2\nSubchapter A\nSection 5. Records\n(a) Keep records.\n(1) First paragraph.\n(2) Second paragraph.",
      ]),
    ]);
    expect(
      g.nodes.find((n) => n.nodeType === N.PARAGRAPH)?.structuralPath,
    ).toContain(
      "/title/1/chapter/2/subchapter/a/section/5/subsection/a/paragraph/1",
    );
  });
  it("preserves identity across page boundaries and propagates article physical spans", () => {
    const text =
      "Article 1. Long article\n1. First paragraph.\nMore text here.\n2. Second paragraph.";
    const one = buildLegalDocumentGraph(version, [document([text])]);
    const split = buildLegalDocumentGraph(version, [
      document(
        text
          .split("\nMore text here.\n")
          .map((s, i) => (i === 0 ? s + "\nMore text here." : s)),
      ),
    ]);
    expect(split.nodes.map((n) => n.nodeId)).toEqual(
      one.nodes.map((n) => n.nodeId),
    );
    expect(split.nodes.find((n) => n.nodeType === N.ARTICLE)).toMatchObject({
      pageStart: 1,
      pageEnd: 2,
    });
    expect(one.nodes.filter((n) => n.nodeType === N.PARAGRAPH)).toHaveLength(2);
  });
  it("does not use page identity for multiple provisions on one page", () => {
    const g = buildLegalDocumentGraph(version, [
      document(["Article 1. One\nText one.\nArticle 2. Two\nText two."]),
    ]);
    const articles = g.nodes.filter((n) => n.nodeType === N.ARTICLE);
    expect(new Set(articles.map((n) => n.nodeId)).size).toBe(2);
    expect(articles.every((n) => n.pageStart === 1)).toBe(true);
  });
  it("retains unresolved and ambiguous references without classifying their semantic role", () => {
    const g = buildLegalDocumentGraph(version, [
      document([
        "Article 1. Duplicate\nFirst.\nArticle 1. Duplicate again\nSecond.\nArticle 2. Refs\nSubject to Article 1 and Article 99.",
      ]),
    ]);
    expect(
      g.references.find((r) => r.text === "Article 99")?.resolutionState,
    ).toBe(R.UNRESOLVED);
    expect(
      g.references.find(
        (r) => r.text === "Article 1" && r.resolutionState === R.AMBIGUOUS,
      )?.candidateNodeIds,
    ).toHaveLength(2);
    expect(g.references.every((r) => !("kind" in r))).toBe(true);
  });
  it("isolates forms from body Articles while keeping explicit instrument citations", () => {
    const decree = {
      ...document([
        "Số: 356/2025/NĐ-CP\nChương I. Quy định chung\nĐiều 3. Dữ liệu cơ bản\n1. Dữ liệu thuộc danh mục.\nChương VIII. Điều khoản thi hành\nĐiều 46. Hiệu lực\n1. Nghị định này có hiệu lực.",
        "Phụ lục\n\nDANH MỤC HỒ SƠ VÀ BIỂU MẪU\nMẫu AI09a Giấy xác nhận\nMẫu AI09b Giấy xác nhận dành cho cá nhân",
        "Mẫu AI09a:\nĐiều 7. Hiệu lực\n2. Giấy xác nhận chỉ có giá trị trong phạm vi thử nghiệm.\nNơi nhận:\n- Như Điều 1;",
        "Mẫu AI09b:\nCăn cứ Luật Trí tuệ nhân tạo số 134/2025/QH15;\nPHẦN A. Hồ sơ\n3.1. Dữ liệu cơ bản (căn cứ Điều 3 Nghị định số 356/2025/NĐ-CP).",
      ]),
      documentId: "decree",
      title: "Nghị định số 356/2025/NĐ-CP",
    };
    const law = {
      ...document(["Số: 134/2025/QH15\nĐiều 1. Phạm vi\n1. Quy định áp dụng."]),
      documentId: "law",
      title: "Luật Trí tuệ nhân tạo",
    };
    const graph = buildLegalDocumentGraph(version, [decree, law]);
    const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
    const forms = graph.nodes.filter((node) =>
      node.structuralPath.includes("/annex/forms/"),
    );
    const first = forms.find((node) => node.label === "AI09a")!;
    const second = forms.find((node) => node.label === "AI09b")!;

    // Form identifiers open their own blocks; body Articles and explicit
    // references retain their original meaning and source addresses.
    expect(first.content).toContain("Điều 7. Hiệu lực");
    expect(first.content).not.toContain("Mẫu AI09b");
    expect(second.pageStart).toBe(4);
    expect(forms.some((node) => node.nodeType === N.ARTICLE)).toBe(false);
    expect(
      graph.references.some((ref) => ref.fromNodeId === first.nodeId),
    ).toBe(false);
    const ref = graph.references.find((ref) => ref.text === "Điều 3")!;
    expect(ref.resolutionState).toBe(R.RESOLVED);
    expect(nodes.get(ref.toNodeId!)?.structuralPath).toBe(
      "/document/decree/chapter/i/article/3",
    );
    expect(
      classifyLegalRelations(graph).filter(
        (relation) => relation.fromNodeId === first.nodeId,
      ),
    ).toEqual([]);
  });

  it("keeps annex/schedule/table material navigable and source versions isolated", () => {
    const input = [
      document([
        "Article 1. Text\nBody.\nAnnex I\nTable 1. Records\nCell text.\nSchedule 2\nItem 1. More.",
      ]),
    ];
    const first = buildLegalDocumentGraph(version, input);
    expect(
      first.nodes.filter((n) =>
        [N.ANNEX, N.SCHEDULE, N.TABLE].includes(n.nodeType as typeof N.ANNEX),
      ),
    ).toHaveLength(3);
    expect(buildLegalDocumentGraph(version, input)).toEqual(first);
    expect(
      buildLegalDocumentGraph("00000000-0000-4000-8000-000000000002", input)
        .nodes[0].nodeId,
    ).not.toBe(first.nodes[0].nodeId);
  });
  it("maps extracted chunks to the narrowest source node even when locator names differ from document structure", () => {
    const input = document([
      "Section 1. Identity\nThe first section keeps a ledger.\nSection 2. Processing\nThe second section checks the ledger.",
    ]);
    input.chunks = [
      {
        id: "chunk-one",
        locator: "art-1",
        content: "Section 1. Identity\nThe first section keeps a ledger.",
        contentSha256: "source-owned-one",
        hierarchy: {},
        pageStart: 1,
        pageEnd: 1,
      },
      {
        id: "chunk-two",
        locator: "art-2",
        content: "Section 2. Processing\nThe second section checks the ledger.",
        contentSha256: "source-owned-two",
        hierarchy: {},
        pageStart: 1,
        pageEnd: 1,
      },
    ];
    const graph = buildLegalDocumentGraph(version, [input]);
    const owners = graph.chunkMappings.map((mapping) =>
      graph.nodes.find((node) => node.nodeId === mapping.legalDocumentNodeId),
    );
    expect(owners.map((node) => [node?.nodeType, node?.label])).toEqual([
      [N.SECTION, "1"],
      [N.SECTION, "2"],
    ]);
    // A repeated retrieval locator must not override exact source position.
    input.chunks[1].locator = "art-1";
    const repeatedLocator = buildLegalDocumentGraph(version, [input]);
    expect(repeatedLocator.chunkMappings[1].legalDocumentNodeId).toBe(
      repeatedLocator.nodes.find(
        (node) => node.nodeType === N.SECTION && node.label === "2",
      )!.nodeId,
    );
  });
  it("maps legacy retrieval parts to the same stable clause, ignoring semantic metadata", () => {
    const input = document([]);
    input.extraction = null;
    const chunk = {
      id: "retrieval-1",
      locator: "art-2::cl-1",
      content: "1. First.\na) Second.",
      contentSha256: "hash",
      hierarchy: { chapterNumber: "I", normativeClass: "UNTRUSTED_SEMANTICS" },
      pageStart: null,
      pageEnd: null,
    };
    input.chunks = [chunk];
    const first = buildLegalDocumentGraph(version, [input]);
    input.chunks = [
      { ...chunk, locator: "art-2::cl-1::part-1", content: "1. First." },
      {
        ...chunk,
        id: "retrieval-2",
        locator: "art-2::cl-1::part-2",
        content: "a) Second.",
      },
    ];
    const second = buildLegalDocumentGraph(version, [input]);
    expect(second.chunkMappings.map((m) => m.legalDocumentNodeId)).toEqual([
      first.chunkMappings[0].legalDocumentNodeId,
      first.chunkMappings[0].legalDocumentNodeId,
    ]);
    expect(
      second.nodes.every((n) => n.pageStart === null && n.charStart === null),
    ).toBe(true);
    expect(JSON.stringify(second.nodes)).not.toContain("UNTRUSTED_SEMANTICS");
  });
  it("regenerates retrieval windows without changing any document-node identity", () => {
    const graph = buildLegalDocumentGraph(version, [
      document(["Article 1. Long\n1. " + "word ".repeat(4000)]),
    ]);
    const identities = graph.nodes.map((n) => n.nodeId);
    const windows = buildLegalRetrievalUnits(graph.nodes, 1000);
    expect(windows.length).toBeGreaterThan(graph.retrievalUnits.length);
    expect(
      windows.every(
        (w) =>
          identities.includes(w.legalDocumentNodeId) &&
          w.content.length <= 1000,
      ),
    ).toBe(true);
    expect(graph.nodes.map((n) => n.nodeId)).toEqual(identities);
    expect(() => buildLegalRetrievalUnits(graph.nodes, 0)).toThrow();
  });
  it("resolves relative point references inside the current paragraph and retains foreign-instrument references unresolved", () => {
    const graph = buildLegalDocumentGraph(version, [
      document([
        "Article 1. Test\n1. First\na) One.\nb) See point (a).\n2. Second\na) Other point.\nb) See Article 1 of the Other Act.",
      ]),
    ]);
    const relative = graph.references.find((r) => r.text === "point (a)")!;
    expect(relative.resolutionState).toBe(R.RESOLVED);
    expect(
      graph.nodes.find((n) => n.nodeId === relative.toNodeId)?.structuralPath,
    ).toContain("/paragraph/1/point/a");
    expect(
      graph.references.find(
        (r) => r.text === "Article 1" && r.resolutionState === R.UNRESOLVED,
      ),
    ).toBeDefined();
  });
  it.each([true, false])(
    "inherits a named instrument from a parent clause with an empty title (target present: %s)",
    (includeTarget) => {
      const origin = document(
        [
          "Điều 3. Local text\n9. Local provision.\nĐiều 43. Amendments\n1. Bãi bỏ một số khoản của Luật số 71/2025/QH15 như sau:\na) Bãi bỏ khoản 9 Điều 3;\nb) Xem khoản 9 Điều 3 của Luật này.",
        ],
        "origin",
      );
      const target = {
        ...document(["Điều 3. Target\n9. Target provision."], "target"),
        title: "Luật số 71/2025/QH15",
      };
      const graph = buildLegalDocumentGraph(
        version,
        includeTarget ? [origin, target] : [origin],
      );
      expect(
        graph.nodes.find(
          (n) =>
            n.documentId === "origin" &&
            n.nodeType === N.CLAUSE &&
            n.label === "1",
        )?.title,
      ).toBe("");
      const inherited = graph.references.find((r) => {
        const node = graph.nodes.find((n) => n.nodeId === r.fromNodeId)!;
        return node.nodeType === N.POINT && node.label === "a";
      })!;
      expect(inherited.resolutionState).toBe(
        includeTarget ? R.RESOLVED : R.UNRESOLVED,
      );
      expect(
        graph.nodes.find((n) => n.nodeId === inherited.toNodeId)?.documentId,
      ).toBe(includeTarget ? "target" : undefined);
      const explicitSelf = graph.references.find((r) => {
        const node = graph.nodes.find((n) => n.nodeId === r.fromNodeId)!;
        return node.nodeType === N.POINT && node.label === "b";
      })!;
      expect(
        graph.nodes.find((n) => n.nodeId === explicitSelf.toNodeId)?.documentId,
      ).toBe("origin");
    },
  );
  it.each([
    "The operator must appoint a person to attend the annual public information session in person.",
    "The service may disappoint a reviewer at checkpoint b or subarticle 7.",
    "The model describes point alpha and Article 2unknown without a citation.",
  ])("does not extract citation fragments inside words: %s", (text) => {
    const graph = buildLegalDocumentGraph(version, [
      document([`Article 1. Context\n1. ${text}`]),
    ]);
    expect(graph.references).toEqual([]);
  });
  it("retains standalone English and Vietnamese citations with exact source offsets", () => {
    const graph = buildLegalDocumentGraph(version, [
      document([
        "Article 1. Context\n1. See (Article 2), khoản 1 Điều 2 and điểm b.\nb) A point.\nArticle 2. Target\n1. Text.",
      ]),
    ]);
    expect(graph.references.map((r) => r.text)).toEqual([
      "Article 2",
      "khoản 1 Điều 2",
      "điểm b",
    ]);
    for (const reference of graph.references) {
      const node = graph.nodes.find((n) => n.nodeId === reference.fromNodeId)!;
      expect(node.content.slice(reference.charStart, reference.charEnd)).toBe(
        reference.text,
      );
      expect(reference.resolutionState).toBe(R.RESOLVED);
    }
  });
  it("handles thousands of nodes/references deterministically without whole-source prompt expansion", () => {
    const text = Array.from(
      { length: 1500 },
      (_, i) => `Article ${i + 1}. Title\n1. See Article ${i || 1}.`,
    ).join("\n");
    const start = performance.now();
    const g = buildLegalDocumentGraph(version, [document([text])]);
    expect(g.nodes).toHaveLength(3001);
    expect(g.references.length).toBeGreaterThanOrEqual(1500);
    expect(performance.now() - start).toBeLessThan(5000);
  });
  it("inherits named instrument without number from Clause lead-in down to child Points", () => {
    const decree = {
      ...document([
        "Điều 1. Phạm vi điều chỉnh\n1. Nghị định này quy định chi tiết một số điều của Luật Trí tuệ nhân tạo bao gồm:\nc) Khoản 7 Điều 10 về nội dung cần thông báo;\nĐiều 10. Nội dung khác\n1. Một.\n2. Hai.",
      ]),
      documentId: "decree",
      title:
        "NGHỊ ĐỊNH Quy định chi tiết một số điều và biện pháp thi hành Luật Trí tuệ nhân tạo",
    };
    const law = {
      ...document(["Điều 10. Phân loại rủi ro\n7. Nội dung cần thông báo."]),
      documentId: "law",
      title: "Luật Trí tuệ nhân tạo (134/2025/QH15)",
    };
    const graph = buildLegalDocumentGraph(version, [decree, law]);
    const ref = graph.references.find((r) => r.text === "Khoản 7 Điều 10")!;
    expect(ref.resolutionState).toBe(R.RESOLVED);
    expect(graph.nodes.find((n) => n.nodeId === ref.toNodeId)?.documentId).toBe(
      "law",
    );
  });
  it("matches target document by PDF header title/number and origin preamble Căn cứ declaration", () => {
    const decree = {
      ...document([
        "CHÍNH PHỦ\nSố: 142/2026/NĐ-CP\nNGHỊ ĐỊNH\nCăn cứ Luật Trí tuệ nhân tạo số 134/2025/QH15;\nĐiều 1. Phạm vi\n1. Quy định chi tiết Luật Trí tuệ nhân tạo bao gồm:\nc) Khoản 7 Điều 10 về nội dung cần thông báo;",
      ]),
      documentId: "decree",
      title: "03-142-2026-ND-CP.pdf",
    };
    const law = {
      ...document([
        "QUỐC HỘI\nLuật số: 134/2025/QH15\nLUẬT\nTRÍ TUỆ NHÂN TẠO\nĐiều 10. Phân loại rủi ro\n7. Nội dung cần thông báo.",
      ]),
      documentId: "law",
      title: "01-134-2025-QH15.pdf",
    };
    const graph = buildLegalDocumentGraph(version, [decree, law]);
    const ref = graph.references.find((r) => r.text === "Khoản 7 Điều 10")!;
    expect(ref.resolutionState).toBe(R.RESOLVED);
    expect(graph.nodes.find((n) => n.nodeId === ref.toNodeId)?.documentId).toBe(
      "law",
    );
  });
  it("does not match a Decree whose title ends with the Law name when resolving a Law reference", () => {
    const decree = {
      ...document([
        "Điều 1. Phạm vi điều chỉnh\n1. Nghị định này quy định chi tiết một số điều của Luật Trí tuệ nhân tạo bao gồm:\na) Khoản 4 Điều 8 về cổng thông tin;\nĐiều 8. Cổng thông tin\n4. Quy định của Nghị định.",
      ]),
      documentId: "decree",
      title:
        "NGHỊ ĐỊNH Quy định chi tiết một số điều và biện pháp thi hành Luật Trí tuệ nhân tạo",
    };
    const law = {
      ...document([
        "Điều 8. Tiêu chí phân loại\n4. Quy định của Luật Trí tuệ nhân tạo.",
      ]),
      documentId: "law",
      title: "Luật Trí tuệ nhân tạo (134/2025/QH15)",
    };
    const graph = buildLegalDocumentGraph(version, [decree, law]);
    const ref = graph.references.find((r) => r.text === "Khoản 4 Điều 8")!;
    expect(ref.resolutionState).toBe(R.RESOLVED);
    expect(graph.nodes.find((n) => n.nodeId === ref.toNodeId)?.documentId).toBe(
      "law",
    );
  });
  it("links PDF glyph gaps without changing the quoted span or implanting cross-line words", () => {
    const decree = {
      ...document([
        "Số: 356/2025/NĐ-CP\nĐiều 3. Danh mục\n1. Nội dung khoản một.\n2. Nội dung khoản hai.",
      ]),
      documentId: "decree",
      title: "Nghị định số 356/2025/NĐ-CP",
    };
    const citing = {
      ...document([
        "Điều 1. Điều kiện\n1. Áp dụng kho ản 2 Đi ều 3 Nghị định số 356/2025/NĐ -CP.\n2. Xem kho ản 1 Đi ều này.\n3. Mã nội bộ Đi\nều 2.",
      ]),
      documentId: "decision",
    };
    const graph = buildLegalDocumentGraph(version, [decree, citing]);
    const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
    const refs = graph.references.filter(
      (ref) => nodes.get(ref.fromNodeId)?.documentId === "decision",
    );

    // Match the split words as they are printed and retain their original offsets.
    expect(
      refs.map((ref) => [
        ref.text,
        ref.resolutionState,
        nodes.get(ref.toNodeId!)?.structuralPath,
      ]),
    ).toEqual([
      ["kho ản 2 Đi ều 3", R.RESOLVED, "/document/decree/article/3/clause/2"],
      [
        "kho ản 1 Đi ều này",
        R.RESOLVED,
        "/document/decision/article/1/clause/1",
      ],
    ]);
    for (const ref of refs) {
      expect(
        nodes.get(ref.fromNodeId)?.content.slice(ref.charStart, ref.charEnd),
      ).toBe(ref.text);
    }
  });

  it("resolves bare points in a wrapped list using its shared trailing locator", () => {
    const law = {
      ...document([
        "Điều 17. Chuyển giao dữ liệu cá nhân\n1. Trường hợp áp dụng:\na) Trường hợp A.\nb) Trường hợp B.\nc) Trường hợp C.\nd) Trường hợp D.",
      ]),
      documentId: "law",
      title: "Luật Bảo vệ dữ liệu cá nhân",
    };
    const decree = {
      ...document([
        "Điều 7. Điều kiện áp dụng\n1. Xem đi ểm a, đi ểm c,\nđiểm d khoản 1 Đi ều 17 c ủa Luật Bảo vệ dữ liệu cá nhân.",
        "Điều 18. Hồ sơ đánh giá tác\nđộng chuyển dữ liệu cá nhân\n1. Lập hồ sơ trước khi nộp.",
      ]),
      documentId: "decree",
    };

    const graph = buildLegalDocumentGraph(version, [decree, law]);
    const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
    expect(
      graph.references.map((ref) => [
        ref.text,
        nodes.get(ref.toNodeId!)?.structuralPath,
      ]),
    ).toEqual([
      ["đi ểm a", "/document/law/article/17/clause/1/point/a"],
      ["đi ểm c", "/document/law/article/17/clause/1/point/c"],
      ["điểm d khoản 1 Đi ều 17", "/document/law/article/17/clause/1/point/d"],
    ]);
    expect(
      graph.nodes.find(
        (node) => node.structuralPath === "/document/decree/article/18",
      )?.title,
    ).toBe("Hồ sơ đánh giá tác động chuyển dữ liệu cá nhân");
  });

  it("resolves a spaced or wrapped self-instrument suffix before external names", () => {
    const origin = {
      ...document([
        "Điều 19. Quyền của chủ thể\n1. Nội dung khoản một.\nĐiều 24. Thực hiện quyền\n1. Thực hiện theo Điều 14 của Luật khác theo các phương thức sau đây:\na) Trừ trường hợp quy định tại khoản 1 Điề u 19 của Luật n ày.\nb) Áp dụng khoản 1 Điều 19 của Luật\nn ày. Xem Điều 99 của Luật n ày.",
      ]),
      documentId: "origin-law",
      title: "Luật Bảo vệ dữ liệu cá nhân",
    };
    const other = {
      ...document([
        "Điều 14. Quy định khác\n1. Nội dung.\nĐiều 19. Phạm vi khác\n1. Nội dung khác.",
      ]),
      documentId: "other-law",
      title: "Luật khác",
    };
    const graph = buildLegalDocumentGraph(version, [origin, other]);
    const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
    const refs = graph.references.filter(
      (ref) => nodes.get(ref.fromNodeId)?.nodeType === N.POINT,
    );
    expect(
      refs.map((ref) => [
        ref.text,
        ref.resolutionState,
        nodes.get(ref.toNodeId!)?.structuralPath,
        resolveRequiredInstrumentLabel({ ...ref, nodes }),
      ]),
    ).toEqual([
      [
        "khoản 1 Điề u 19",
        R.RESOLVED,
        "/document/origin-law/article/19/clause/1",
        undefined,
      ],
      [
        "khoản 1 Điều 19",
        R.RESOLVED,
        "/document/origin-law/article/19/clause/1",
        undefined,
      ],
      ["Điều 99", R.UNRESOLVED, undefined, undefined],
    ]);
    // Only the genuine cross-instrument citation should reach the Affects list.
    expect(
      classifyLegalRelations(graph).map((relation) => relation.targetText),
    ).toEqual(["Điều 14"]);
  });

  it("keeps wrapped relative provision references in the originating decree", () => {
    const decree = {
      ...document([
        "Điều 13. Đánh giá sự phù hợp\n1. Phạm vi đánh giá.\n2. Nhà cung cấp phải thực hiện đánh giá theo Điều 14 của Luật Trí tuệ nhân tạo theo các phương thức sau đây:\na) Đánh giá bắt buộc.\nb) Trừ điểm a khoản\nnày, áp dụng khoản 4 Điều\nnày và điểm a khoản 4 Điều này. Xem thêm khoản 9 Điều này.\n3. Đánh giá lại.\n4. Tổ chức đánh giá phải đáp ứng các yêu cầu sau đây:\na) Đã đăng ký hoạt động.",
      ]),
      documentId: "decree-142",
      title: "Nghị định số 142/2026/NĐ-CP",
    };
    const law = {
      ...document(["Điều 14. Đánh giá sự phù hợp\n1. Yêu cầu đánh giá."]),
      documentId: "law-134",
      title: "Luật Trí tuệ nhân tạo",
    };
    const graph = buildLegalDocumentGraph(version, [decree, law]);
    const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
    const origin = graph.nodes.find((node) =>
      node.structuralPath.endsWith("/article/13/clause/2/point/b"),
    )!;

    // The lead-in cites another instrument, but the references from point b
    // identify local provisions and must retain their full source spans.
    expect(
      graph.references
        .filter((ref) => ref.fromNodeId === origin.nodeId)
        .map((ref) => [
          ref.text,
          ref.resolutionState,
          nodes.get(ref.toNodeId ?? "")?.structuralPath,
          resolveRequiredInstrumentLabel({ ...ref, nodes }),
        ]),
    ).toEqual([
      [
        "điểm a khoản\nnày",
        R.RESOLVED,
        "/document/decree-142/article/13/clause/2/point/a",
        undefined,
      ],
      [
        "khoản 4 Điều\nnày",
        R.RESOLVED,
        "/document/decree-142/article/13/clause/4",
        undefined,
      ],
      [
        "điểm a khoản 4 Điều này",
        R.RESOLVED,
        "/document/decree-142/article/13/clause/4/point/a",
        undefined,
      ],
      ["khoản 9 Điều này", R.UNRESOLVED, undefined, undefined],
    ]);
    // The cross-document view must not manufacture a missing instrument
    // for either resolved local references or an absent local clause.
    expect(
      classifyLegalRelations(graph).filter(
        (relation) => relation.fromNodeId === origin.nodeId,
      ),
    ).toEqual([]);
    const external = graph.references.find((ref) => ref.text === "Điều 14")!;
    expect(nodes.get(external.toNodeId ?? "")?.documentId).toBe("law-134");
  });

  it("resolves an instrument named on the line after a wrapped locator", () => {
    const decree = {
      ...document([
        "Chương II\nĐiều 8. Loại trừ\n1. Tiêu chí thứ nhất.\n2. Tiêu chí thứ hai.",
      ]),
      documentId: "decree-142",
      title: "Nghị định số 142/2026/NĐ-CP",
    };
    const decision = {
      ...document([
        "Căn cứ Nghị định số 142/2026/NĐ-CP của Chính phủ quy định chi tiết một\nsố điều và biện pháp thi hành Luật Trí tuệ nhân tạo;\nĐiều 2. Tiêu chí\n1. Hệ thống rủi ro cao theo quy định tại khoản 1 Điều 8 \ncủa Nghị định số 142/2026/NĐ-CP quy định chi tiết một số điều và biện pháp \nthi hành Luật Trí tuệ nhân tạo.\n2. Hệ thống không được loại trừ theo quy định tại khoản 2 Điều 8 của Nghị \nđịnh số 142/2026/NĐ-CP quy định chi tiết.",
      ]),
      documentId: "decision-33",
      title: "Quyết định số 33/2026/QĐ-TTg",
    };
    const graph = buildLegalDocumentGraph(version, [decree, decision]);
    const nodes = new Map(graph.nodes.map((n) => [n.nodeId, n]));
    const wrapped = graph.references.find((r) =>
      r.text.startsWith("khoản 1 Điều 8"),
    )!;
    expect(wrapped.resolutionState).toBe(R.RESOLVED);
    expect(nodes.get(wrapped.toNodeId!)?.documentId).toBe("decree-142");
    expect(nodes.get(wrapped.toNodeId!)?.structuralPath).toMatch(
      /article\/8\/clause\/1$/,
    );
  });
  it("keeps an article heading's own label out of the references", () => {
    const law71 = {
      ...document([
        "Chương III\nĐiều 33. Quản lý nhà nước\n1. Chính phủ thống nhất quản lý.",
      ]),
      documentId: "law-71",
      title: "Luật số 71/2025/QH15 Luật Công nghiệp công nghệ số",
    };
    const law134 = {
      ...document([
        "Chương VIII\nĐiều 33. Bãi bỏ một số chương, điều của Luật Công nghiệp\ncông nghệ số số 71/2025/QH15\nBãi bỏ khoản 9 Điều 3 của Luật Công nghiệp công nghệ số.",
      ]),
      documentId: "law-134",
      title: "Luật số 134/2025/QH15 Luật Trí tuệ nhân tạo",
    };
    const graph = buildLegalDocumentGraph(version, [law71, law134]);
    expect(graph.references.some((r) => r.text === "Điều 33")).toBe(false);
  });
});
