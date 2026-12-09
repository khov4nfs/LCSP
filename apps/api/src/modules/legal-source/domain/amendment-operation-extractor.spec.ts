import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_EFFECT_OPERATIONS as O,
  LEGAL_RELATION_GRANULARITIES as G,
  LEGAL_RELATION_KINDS as K,
  LEGAL_RELATION_REVIEW_STATES as S,
} from "@lcsp/contracts/legal-source";
import {
  buildAmendmentOperations,
  extractAmendmentOperation,
  type AmendmentRelationShape,
} from "./amendment-operation-extractor.js";

const phraseAmendment = (
  evidenceText: string,
): AmendmentRelationShape => ({
  kind: K.AMENDS,
  granularity: G.PHRASE,
  targetIsDocument: false,
  evidenceText,
});

describe("extractAmendmentOperation", () => {
  it("reads the old and new wording of a phrase replacement", () => {
    expect(
      extractAmendmentOperation(
        phraseAmendment(
          'Thay cụm từ "30 ngày" bằng cụm từ "60 ngày" tại khoản 2 Điều 10',
        ),
      ),
    ).toEqual({
      operation: O.REPLACE_TEXT,
      oldText: "30 ngày",
      newText: "60 ngày",
      replacementContent: null,
    });
  });

  it("accepts typographic quotes and a replacement without the words cụm từ", () => {
    expect(
      extractAmendmentOperation(
        phraseAmendment("Thay thế cụm từ “30 ngày” bằng “60 ngày” tại khoản 2"),
      ),
    ).toMatchObject({ oldText: "30 ngày", newText: "60 ngày" });
  });

  it("tolerates a PDF line break and a stray space inside the verb", () => {
    expect(
      extractAmendmentOperation(
        phraseAmendment('Thay th ế cụm\ntừ "30 ngày" bằng cụm từ "60 ngày"'),
      ),
    ).toMatchObject({ oldText: "30 ngày", newText: "60 ngày" });
  });

  it("reads the deletion of a quoted phrase as replacing it with nothing", () => {
    expect(
      extractAmendmentOperation(
        phraseAmendment("Bãi bỏ cụm từ “an toàn thông tin mạng,” tại Điều 10"),
      ),
    ).toEqual({
      operation: O.REPLACE_TEXT,
      oldText: "an toàn thông tin mạng,",
      newText: "",
      replacementContent: null,
    });
  });

  it("refuses an evidence sentence with more than one replacement pair", () => {
    expect(
      extractAmendmentOperation(
        phraseAmendment(
          'Thay cụm từ "30 ngày" bằng "60 ngày"; thay cụm từ "5 người" bằng "7 người" tại khoản 2',
        ),
      ),
    ).toBeNull();
  });

  it("returns nothing when the sentence has no recognisable replacement pair", () => {
    expect(
      extractAmendmentOperation(
        phraseAmendment("Sửa đổi một số cụm từ tại khoản 2 Điều 10"),
      ),
    ).toBeNull();
  });

  it("reads a provision-level repeal as removing that provision", () => {
    expect(
      extractAmendmentOperation({
        kind: K.REPEALS,
        granularity: null,
        targetIsDocument: false,
        evidenceText: "Bãi bỏ khoản 3 Điều 10",
      }),
    ).toEqual({
      operation: O.REMOVE_PROVISION,
      oldText: null,
      newText: null,
      replacementContent: null,
    });
  });

  it("leaves a repeal of a whole document to the status engine", () => {
    expect(
      extractAmendmentOperation({
        kind: K.REPEALS,
        granularity: null,
        targetIsDocument: true,
        evidenceText: "Bãi bỏ Nghị định số 10/2020/NĐ-CP",
      }),
    ).toBeNull();
  });

  it("does not derive wording from citations or replacements", () => {
    for (const kind of [K.CITES, K.IMPLEMENTS, K.LEGAL_BASIS, K.REPLACES]) {
      expect(
        extractAmendmentOperation({
          kind,
          granularity: null,
          targetIsDocument: false,
          evidenceText: 'Thay cụm từ "a" bằng "b"',
        }),
      ).toBeNull();
    }
  });
});

describe("buildAmendmentOperations", () => {
  const relation = (overrides: Record<string, unknown> = {}) => ({
    id: "rel-1",
    kind: K.AMENDS,
    granularity: G.PHRASE,
    reviewState: S.CONFIRMED,
    fromNodeId: "lawB-a1",
    toNodeId: "a10k2",
    evidenceText: 'Thay cụm từ "30 ngày" bằng "60 ngày" tại khoản 2',
    actingEffectiveDate: new Date("2026-03-01T00:00:00.000Z"),
    ...overrides,
  });

  it("turns a resolved amendment into an operation carrying its review state and acting date", () => {
    expect(buildAmendmentOperations([relation()], new Set())).toEqual([
      {
        relationId: "rel-1",
        operation: O.REPLACE_TEXT,
        targetNodeId: "a10k2",
        sourceNodeId: "lawB-a1",
        reviewState: S.CONFIRMED,
        actingEffectiveDate: new Date("2026-03-01T00:00:00.000Z"),
        oldText: "30 ngày",
        newText: "60 ngày",
        replacementContent: null,
      },
    ]);
  });

  it("skips relations without a resolved target or without a readable operation", () => {
    expect(
      buildAmendmentOperations(
        [
          relation({ toNodeId: null }),
          relation({ id: "rel-2", evidenceText: "Sửa đổi khoản 2" }),
        ],
        new Set(),
      ),
    ).toEqual([]);
  });

  it("does not turn the repeal of a whole document into a provision removal", () => {
    expect(
      buildAmendmentOperations(
        [
          relation({
            kind: K.REPEALS,
            granularity: null,
            toNodeId: "doc-x",
            evidenceText: "Bãi bỏ Nghị định số 10/2020/NĐ-CP",
          }),
        ],
        new Set(["doc-x"]),
      ),
    ).toEqual([]);
  });
});
