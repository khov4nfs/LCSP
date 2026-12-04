import {
  LEGAL_DOCUMENT_NODE_TYPES as N,
  LEGAL_REFERENCE_RESOLUTION_STATES as R,
} from "@lcsp/contracts/legal-source";
import {
  resolveChunkReferenceContexts,
  type ChunkReferenceNodeRow,
} from "./legal-source-chunk-references.js";

describe("resolveChunkReferenceContexts", () => {
  const docId = "doc-decree";
  const targetDocId = "doc-law";

  function makeNode(
    overrides: Partial<ChunkReferenceNodeRow> & {
      nodeId: string;
      nodeType: string;
    },
  ): ChunkReferenceNodeRow {
    return {
      documentId: docId,
      parentNodeId: null,
      ordinal: 1,
      structuralPath: overrides.nodeId,
      title: "",
      content: "",
      ...overrides,
    };
  }

  it("includes outgoing references from legal ancestor ARTICLE and CLAUSE nodes on a leaf POINT chunk", () => {
    const docNode = makeNode({
      nodeId: "node-doc",
      nodeType: N.DOCUMENT,
      title: "Nghị định 142",
    });
    const articleNode = makeNode({
      nodeId: "node-art-7",
      nodeType: N.ARTICLE,
      parentNodeId: "node-doc",
      structuralPath: "art-7",
      content: "Điều 7. Danh mục theo khoản 2 Điều 10",
    });
    const clauseNode = makeNode({
      nodeId: "node-cl-1",
      nodeType: N.CLAUSE,
      parentNodeId: "node-art-7",
      structuralPath: "art-7::cl-1",
      content:
        "1. Danh mục theo quy định tại khoản 4 Điều 13 của Luật Trí tuệ nhân tạo bao gồm:",
    });
    const pointNode = makeNode({
      nodeId: "node-pt-a",
      nodeType: N.POINT,
      parentNodeId: "node-cl-1",
      structuralPath: "art-7::cl-1::pt-a",
      content: "a) Danh mục các hệ thống trí tuệ nhân tạo có rủi ro cao;",
    });
    const targetDocNode = makeNode({
      nodeId: "node-target-doc",
      documentId: targetDocId,
      nodeType: N.DOCUMENT,
      title: "Luật Trí tuệ nhân tạo",
    });
    const targetNode = makeNode({
      nodeId: "node-target-art-13-cl-4",
      documentId: targetDocId,
      nodeType: N.CLAUSE,
      parentNodeId: "node-target-doc",
      structuralPath: "art-13::cl-4",
      content: "4. Thủ tướng Chính phủ ban hành danh mục.",
    });

    const contexts = resolveChunkReferenceContexts({
      chunkIds: ["chunk-pt-a"],
      chunkMappings: [
        { chunkId: "chunk-pt-a", legalDocumentNodeId: "node-pt-a" },
      ],
      nodes: [
        docNode,
        articleNode,
        clauseNode,
        pointNode,
        targetDocNode,
        targetNode,
      ],
      references: [
        {
          referenceId: "ref-from-article",
          text: "khoản 2 Điều 10",
          charStart: 21,
          fromNodeId: "node-art-7",
          toNodeId: null,
          resolutionState: R.UNRESOLVED,
        },
        {
          referenceId: "ref-from-clause",
          text: "khoản 4 Điều 13",
          charStart: 31,
          fromNodeId: "node-cl-1",
          toNodeId: "node-target-art-13-cl-4",
          resolutionState: R.RESOLVED,
        },
      ],
    });

    const refs = contexts.get("chunk-pt-a") ?? [];
    expect(refs.map((r) => r.referenceId)).toEqual([
      "ref-from-clause",
      "ref-from-article",
    ]);
    expect(refs[0]?.target?.locator).toBe("art-13::cl-4");
  });

  it("populates requiredInstrument with name and number from Căn cứ preamble when target is missing", () => {
    const docNode = makeNode({
      nodeId: "node-doc",
      nodeType: N.DOCUMENT,
      title: "Nghị định 142",
      content:
        "CHÍNH PHỦ\nSố: 142/2026/NĐ-CP\nCăn cứ Luật Trí tuệ nhân tạo số 134/2025/QH15;",
    });
    const clauseNode = makeNode({
      nodeId: "node-cl-1",
      nodeType: N.CLAUSE,
      parentNodeId: "node-doc",
      structuralPath: "art-1::cl-1",
      content:
        "1. Nghị định này quy định chi tiết một số điều của Luật Trí tuệ nhân tạo bao gồm:",
    });
    const pointNode = makeNode({
      nodeId: "node-pt-c",
      nodeType: N.POINT,
      parentNodeId: "node-cl-1",
      structuralPath: "art-1::cl-1::pt-c",
      content: "c) Khoản 7 Điều 10 về nội dung cần thông báo;",
    });

    const contexts = resolveChunkReferenceContexts({
      chunkIds: ["chunk-pt-c"],
      chunkMappings: [
        { chunkId: "chunk-pt-c", legalDocumentNodeId: "node-pt-c" },
      ],
      nodes: [docNode, clauseNode, pointNode],
      references: [
        {
          referenceId: "ref-missing-law",
          text: "Khoản 7 Điều 10",
          charStart: 3,
          fromNodeId: "node-pt-c",
          toNodeId: null,
          resolutionState: R.UNRESOLVED,
        },
      ],
    });

    const refs = contexts.get("chunk-pt-c") ?? [];
    expect(refs).toHaveLength(1);
    expect(refs[0]?.target).toBeNull();
    expect(refs[0]?.requiredInstrument).toBe(
      "Luật Trí tuệ nhân tạo số 134/2025/QH15",
    );
  });

  it("follows transitive 2-hop references (ref inside ref) with cycle protection", () => {
    const docNode = makeNode({
      nodeId: "node-doc",
      nodeType: N.DOCUMENT,
      title: "Nghị định 142",
    });
    const ptNode = makeNode({
      nodeId: "node-pt-a",
      nodeType: N.POINT,
      parentNodeId: "node-doc",
      structuralPath: "art-17::cl-5::pt-a",
      content: "a) Thực hiện nghĩa vụ quy định tại khoản 1 Điều này;",
    });
    const cl1Node = makeNode({
      nodeId: "node-cl-1",
      nodeType: N.CLAUSE,
      parentNodeId: "node-doc",
      structuralPath: "art-17::cl-1",
      content:
        "1. Áp dụng theo quy định tại khoản 2 Điều 11 của Luật Trí tuệ nhân tạo.",
    });
    const targetLawDoc = makeNode({
      nodeId: "node-law-doc",
      documentId: targetDocId,
      nodeType: N.DOCUMENT,
      title: "Luật Trí tuệ nhân tạo",
    });
    const targetLawCl2 = makeNode({
      nodeId: "node-law-art11-cl2",
      documentId: targetDocId,
      nodeType: N.CLAUSE,
      parentNodeId: "node-law-doc",
      structuralPath: "art-11::cl-2",
      content: "2. Nội dung khoản 2 Điều 11 Luật Trí tuệ nhân tạo.",
    });

    const contexts = resolveChunkReferenceContexts({
      chunkIds: ["chunk-pt-a"],
      chunkMappings: [
        { chunkId: "chunk-pt-a", legalDocumentNodeId: "node-pt-a" },
      ],
      nodes: [docNode, ptNode, cl1Node, targetLawDoc, targetLawCl2],
      references: [
        {
          referenceId: "ref-hop-1",
          text: "khoản 1",
          charStart: 36,
          fromNodeId: "node-pt-a",
          toNodeId: "node-cl-1",
          resolutionState: R.RESOLVED,
        },
        {
          referenceId: "ref-hop-2",
          text: "khoản 2 Điều 11",
          charStart: 31,
          fromNodeId: "node-cl-1",
          toNodeId: "node-law-art11-cl2",
          resolutionState: R.RESOLVED,
        },
      ],
    });

    const refs = contexts.get("chunk-pt-a") ?? [];
    expect(refs.map((r) => r.referenceId)).toEqual(["ref-hop-1", "ref-hop-2"]);
    expect(refs[1]?.target?.locator).toBe("art-11::cl-2");
  });
});
