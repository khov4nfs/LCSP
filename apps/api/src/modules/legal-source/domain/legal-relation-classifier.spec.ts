import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_RELATION_GRANULARITIES as G,
  LEGAL_RELATION_KINDS as K,
} from "@lcsp/contracts/legal-source";
import {
  buildLegalDocumentGraph,
  type StructuralSourceDocument,
} from "./document-graph.js";
import { classifyLegalRelations } from "./legal-relation-classifier.js";
import {
  decree13,
  decree142,
  decree356,
  doc,
  law116,
  law134,
  law71,
} from "../../../../test/support/legal-relation-fixtures.js";

const version = "00000000-0000-4000-8000-000000000001";

function classify(...documents: StructuralSourceDocument[]) {
  const graph = buildLegalDocumentGraph(version, documents);
  const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const relations = classifyLegalRelations(graph);
  const path = (nodeId: string | null) =>
    nodeId ? nodes.get(nodeId)!.structuralPath : null;
  return { graph, relations, nodes, path };
}

describe("legal relation classifier", () => {
  it("Law 134 Điều 33 yields five REPEALS into Law 71 and none for its own heading", () => {
    const { relations, path } = classify(law71, law134);
    const repeals = relations.filter(
      (r) => r.kind === K.REPEALS && r.fromDocumentId === "law-134",
    );
    expect(repeals).toHaveLength(5);
    expect(repeals.every((r) => r.toDocumentId === "law-71")).toBe(true);
    const targets = repeals.map((r) => path(r.toNodeId)!).sort();
    expect(targets).toHaveLength(5);
    for (const needle of [
      /article\/3\/clause\/9$/,
      /article\/4\/clause\/7$/,
      /article\/12\/clause\/6$/,
      /article\/34\/clause\/2\/point\/đ$/,
      /chapter\/iv$/,
    ]) {
      expect(targets.some((t) => needle.test(t))).toBe(true);
    }
    expect(
      relations.some(
        (r) =>
          r.toDocumentId === "law-71" &&
          /article\/33$/.test(path(r.toNodeId) ?? ""),
      ),
    ).toBe(false);
  });

  it("phrase deletion under a point is AMENDS/PHRASE not REPEALS", () => {
    const { relations, path } = classify(law71, law116);
    const into71 = relations.filter(
      (r) => r.fromDocumentId === "law-116" && r.toDocumentId === "law-71",
    );
    expect(into71).toHaveLength(2);
    expect(into71.every((r) => r.kind === K.AMENDS)).toBe(true);
    expect(into71.every((r) => r.granularity === G.PHRASE)).toBe(true);
    expect(
      into71.some((r) => /article\/10$/.test(path(r.toNodeId) ?? "")),
    ).toBe(true);
  });

  it("preamble citations are LEGAL_BASIS", () => {
    const { relations } = classify(law134, decree142);
    const basis = relations.filter(
      (r) => r.kind === K.LEGAL_BASIS && r.fromDocumentId === "decree-142",
    );
    expect(basis.map((r) => r.toDocumentId).sort()).toEqual(["law-134", null]);
  });

  it("enumerated provisions of Điều 1 of an implementing decree are IMPLEMENTS", () => {
    const { relations, path } = classify(law134, decree142);
    const implementing = relations.filter((r) => r.kind === K.IMPLEMENTS);
    expect(implementing).toHaveLength(2);
    expect(implementing.every((r) => r.toDocumentId === "law-134")).toBe(true);
    const targets = implementing.map((r) => path(r.toNodeId)!);
    expect(targets.some((t) => /article\/8\/clause\/4$/.test(t))).toBe(true);
    expect(targets.some((t) => /article\/9$/.test(t))).toBe(true);
  });

  it("an ordinary cross-document mention is CITES", () => {
    const { relations, path } = classify(law134, decree142);
    const cites = relations.filter((r) => r.kind === K.CITES);
    expect(cites).toHaveLength(1);
    expect(path(cites[0].toNodeId)).toMatch(/article\/10\/clause\/1$/);
    expect(cites[0].granularity).toBeNull();
  });

  it("a whole-instrument expiry is REPLACES and resolves to the document when it is in the library", () => {
    const { relations, nodes } = classify(decree13, decree356);
    const replaces = relations.filter((r) => r.kind === K.REPLACES);
    expect(replaces).toHaveLength(1);
    expect(replaces[0].fromDocumentId).toBe("decree-356");
    expect(replaces[0].toDocumentId).toBe("decree-13");
    expect(nodes.get(replaces[0].toNodeId!)!.nodeType).toBe("DOCUMENT");
    const alone = classify(decree356).relations.filter(
      (r) => r.kind === K.REPLACES,
    );
    expect(alone).toHaveLength(1);
    expect(alone[0].toDocumentId).toBeNull();
    expect(alone[0].toNodeId).toBeNull();
  });

  it("recognises formulas whose letters PDF extraction split with stray spaces", () => {
    const noisy116 = doc(
      "law-116",
      "Luật số 116/2025/QH15 Luật An ninh mạng",
      [
        "Luật số: 116/2025/QH15",
        "LUẬT",
        "AN NINH MẠNG",
        "Chương VIII",
        "ĐIỀU KHOẢN THI HÀNH",
        "Điều 43. Sửa đổi, bổ sung một số điều của các luật có liên quan",
        "4. Thay th ế, bãi b ỏ một s ố cụm t ừ của Luật Công nghiệp công nghệ số số 71/2025/QH15 như sau:",
        "b) Bãi b ỏ cụm t ừ “an toàn thông tin mạng,” tại Điều 10.",
      ].join("\n"),
    );
    const noisy356 = doc(
      "decree-356",
      "Nghị định số 356/2025/NĐ-CP",
      [
        "Số: 356/2025/NĐ-CP",
        "NGHỊ ĐỊNH",
        "Chương V",
        "ĐIỀU KHOẢN THI HÀNH",
        "Điều 40. Hiệu lực thi hành",
        "2. Nghị định số 13/2023/NĐ-CP ngày 17 tháng 4 năm 2023 c ủa Chính",
        "phủ về bảo vệ dữ liệu cá nhân h ết hiệu lực kể từ ngày Nghị định này có hi ệu",
        "lực thi hành.",
      ].join("\n"),
    );
    const phrase = classify(law71, noisy116).relations.filter(
      (r) => r.toDocumentId === "law-71",
    );
    expect(phrase).toHaveLength(1);
    expect(phrase[0].kind).toBe(K.AMENDS);
    expect(phrase[0].granularity).toBe(G.PHRASE);
    expect(
      classify(decree13, noisy356).relations.filter(
        (r) => r.kind === K.REPLACES,
      ),
    ).toHaveLength(1);
  });

  it("a chapter, article list, annex or section of another instrument expiring is not a whole-instrument REPLACES", () => {
    // Why: Confirming a false whole-instrument REPLACES would repeal every node of the cited document.
    const expiry = (unit: string) =>
      doc(
        "decree-x",
        "Nghị định số 9/2026/NĐ-CP",
        [
          "Số: 9/2026/NĐ-CP",
          "NGHỊ ĐỊNH",
          "Chương V",
          "ĐIỀU KHOẢN THI HÀNH",
          "Điều 40. Hiệu lực thi hành",
          `2. ${unit} của Nghị định số 13/2023/NĐ-CP ngày 17 tháng 4 năm 2023 của Chính phủ hết hiệu lực kể từ ngày Nghị định này có hiệu lực.`,
        ].join("\n"),
      );
    for (const unit of [
      "Chương II",
      "Điều 3, 4",
      "Phụ lục I",
      "Mục 2",
      "khoản 2 và khoản 3 Điều 7",
    ]) {
      const replaces = classify(decree13, expiry(unit)).relations.filter(
        (r) => r.kind === K.REPLACES,
      );
      expect(replaces).toHaveLength(0);
    }
  });

  it("the evidence of a whole-instrument expiry is the whole sentence", () => {
    const sentence = doc(
      "decree-y",
      "Nghị định số 9/2026/NĐ-CP",
      [
        "Số: 9/2026/NĐ-CP",
        "NGHỊ ĐỊNH",
        "Chương V",
        "ĐIỀU KHOẢN THI HÀNH",
        "Điều 40. Hiệu lực thi hành",
        "2. Kể từ ngày Nghị định này có hiệu lực, Nghị định số 13/2023/NĐ-CP ngày 17 tháng 4 năm 2023 hết hiệu lực.",
      ].join("\n"),
    );
    const [replaces] = classify(decree13, sentence).relations.filter(
      (r) => r.kind === K.REPLACES,
    );
    expect(replaces.evidenceText).toContain(
      "Kể từ ngày Nghị định này có hiệu lực",
    );
    expect(replaces.evidenceText).toContain("hết hiệu lực");
  });

  it("output is deterministic across input order", () => {
    const a = classify(law71, law134, law116, decree142).relations;
    const b = classify(decree142, law116, law134, law71).relations;
    expect(b).toEqual(a);
  });
});
