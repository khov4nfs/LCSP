import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_EFFECTIVE_PROVISION_ISSUES as I,
  LEGAL_EFFECT_OPERATIONS as O,
  LEGAL_RELATION_REVIEW_STATES as S,
} from "@lcsp/contracts/legal-source";
import {
  resolveEffectiveProvisions,
  type AmendmentOperationInput,
  type ProvisionSource,
} from "./effective-provision-resolver.js";

const NOW = new Date("2026-12-10T00:00:00.000Z");
const PAST = new Date("2026-03-01T00:00:00.000Z");
const FUTURE = new Date("2027-03-01T00:00:00.000Z");

/** Law A, article 10 clause 2 sets a 30-day retention duty; clause 3 is untouched. */
const SOURCES: ProvisionSource[] = [
  {
    nodeId: "a10k2",
    documentId: "law-a",
    content: "Nghĩa vụ lưu trữ nhật ký trong 30 ngày.",
  },
  {
    nodeId: "a10k3",
    documentId: "law-a",
    content: "Tổ chức báo cáo cho cơ quan có thẩm quyền.",
  },
];

const op = (
  overrides: Partial<AmendmentOperationInput> = {},
): AmendmentOperationInput => ({
  relationId: "rel-1",
  operation: O.REPLACE_TEXT,
  targetNodeId: "a10k2",
  sourceNodeId: "lawB-a1",
  reviewState: S.CONFIRMED,
  actingEffectiveDate: PAST,
  oldText: "30 ngày",
  newText: "60 ngày",
  replacementContent: null,
  ...overrides,
});

describe("resolveEffectiveProvisions", () => {
  it("applies two independent replacements on the same date in either order", () => {
    const changes = [
      op(),
      op({ relationId: "rel-2", oldText: "nhật ký", newText: "hồ sơ" }),
    ];
    for (const ordering of [changes, [...changes].reverse()]) {
      const result = resolveEffectiveProvisions(SOURCES, ordering, NOW);
      expect(result.issues).toEqual([]);
      expect(result.provisions[0].effectiveContent).toBe(
        "Nghĩa vụ lưu trữ hồ sơ trong 60 ngày.",
      );
      expect(result.provisions[0].provenance).toHaveLength(2);
    }
  });

  it("reports both sides of a same-date dependency without applying either amendment", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [
        op(),
        op({ relationId: "rel-2", oldText: "60 ngày", newText: "90 ngày" }),
      ],
      NOW,
    );
    expect(result.provisions).toEqual([]);
    expect(result.issues).toEqual(
      ["rel-1", "rel-2"].map((relationId) => ({
        relationId,
        targetNodeId: "a10k2",
        issue: I.SAME_DATE_CONFLICT,
      })),
    );
  });

  it("preserves earlier wording when two same-date amendments compete for it", () => {
    const later = new Date("2026-06-01T00:00:00.000Z");
    const result = resolveEffectiveProvisions(
      SOURCES,
      [
        op(),
        op({
          relationId: "rel-2",
          oldText: "60 ngày",
          newText: "90 ngày",
          actingEffectiveDate: later,
        }),
        op({
          relationId: "rel-3",
          oldText: "60 ngày",
          newText: "120 ngày",
          actingEffectiveDate: later,
        }),
      ],
      NOW,
    );
    expect(result.provisions[0].effectiveContent).toBe(
      "Nghĩa vụ lưu trữ nhật ký trong 60 ngày.",
    );
    expect(
      result.provisions[0].provenance.map((entry) => entry.relationId),
    ).toEqual(["rel-1"]);
    expect(result.issues.map((entry) => entry.issue)).toEqual([
      I.SAME_DATE_CONFLICT,
      I.SAME_DATE_CONFLICT,
    ]);
  });

  it("derives 60 days from a confirmed phrase replacement and keeps the original text", () => {
    const result = resolveEffectiveProvisions(SOURCES, [op()], NOW);

    expect(result.provisions).toEqual([
      {
        nodeId: "a10k2",
        documentId: "law-a",
        originalContent: "Nghĩa vụ lưu trữ nhật ký trong 30 ngày.",
        effectiveContent: "Nghĩa vụ lưu trữ nhật ký trong 60 ngày.",
        removed: false,
        provenance: [
          {
            relationId: "rel-1",
            sourceNodeId: "lawB-a1",
            operation: O.REPLACE_TEXT,
          },
        ],
      },
    ]);
    expect(result.issues).toEqual([]);
    // The input source is immutable: it is never rewritten.
    expect(SOURCES[0].content).toBe("Nghĩa vụ lưu trữ nhật ký trong 30 ngày.");
  });

  it("replaces a whole provision with the amending content", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [
        op({
          operation: O.REPLACE_PROVISION,
          oldText: null,
          newText: null,
          replacementContent: "Nghĩa vụ lưu trữ nhật ký trong 90 ngày.",
        }),
      ],
      NOW,
    );

    expect(result.provisions[0].effectiveContent).toBe(
      "Nghĩa vụ lưu trữ nhật ký trong 90 ngày.",
    );
    expect(result.provisions[0].removed).toBe(false);
  });

  it("removes a provision so it has no effective content", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [op({ operation: O.REMOVE_PROVISION, oldText: null, newText: null })],
      NOW,
    );

    expect(result.provisions[0]).toMatchObject({
      effectiveContent: null,
      removed: true,
    });
  });

  it("ignores an amendment an administrator has not confirmed", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [op({ reviewState: S.SUGGESTED })],
      NOW,
    );

    expect(result.provisions).toEqual([]);
    expect(result.issues).toEqual([
      { relationId: "rel-1", targetNodeId: "a10k2", issue: I.NOT_CONFIRMED },
    ]);
  });

  it("does not report an open review issue once an administrator has rejected the amendment", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [op({ reviewState: S.REJECTED })],
      NOW,
    );
    expect(result).toEqual({ provisions: [], issues: [] });
  });

  it("ignores an amendment that is not yet in force", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [op({ actingEffectiveDate: FUTURE })],
      NOW,
    );

    expect(result.provisions).toEqual([]);
    expect(result.issues[0].issue).toBe(I.NOT_YET_EFFECTIVE);
  });

  it("requires review when a confirmed wording amendment has an unknown effective date", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [op({ actingEffectiveDate: null })],
      NOW,
    );

    expect(result.issues[0].issue).toBe(I.INVALID_OPERATION);
  });

  it("refuses to guess when the old wording is not in the target", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [op({ oldText: "45 ngày" })],
      NOW,
    );

    expect(result.provisions).toEqual([]);
    expect(result.issues[0].issue).toBe(I.OLD_TEXT_NOT_FOUND);
  });

  it("refuses to guess when the old wording appears more than once", () => {
    const result = resolveEffectiveProvisions(
      [{ nodeId: "x", documentId: "law-a", content: "30 ngày hoặc 30 ngày." }],
      [op({ targetNodeId: "x" })],
      NOW,
    );

    expect(result.provisions).toEqual([]);
    expect(result.issues[0].issue).toBe(I.OLD_TEXT_AMBIGUOUS);
  });

  it("finds the old wording across a PDF line break and treats regex characters literally", () => {
    const result = resolveEffectiveProvisions(
      [
        {
          nodeId: "x",
          documentId: "law-a",
          content: "Lưu trữ trong 30\nngày (tối đa).",
        },
      ],
      [
        op({
          targetNodeId: "x",
          oldText: "30 ngày (tối đa)",
          newText: "60 ngày",
        }),
      ],
      NOW,
    );

    expect(result.provisions[0].effectiveContent).toBe(
      "Lưu trữ trong 60 ngày.",
    );
  });

  it("deleting a phrase leaves single spacing", () => {
    const result = resolveEffectiveProvisions(
      [
        {
          nodeId: "x",
          documentId: "law-a",
          content: "Bảo vệ an toàn thông tin mạng, an ninh mạng.",
        },
      ],
      [
        op({
          targetNodeId: "x",
          oldText: "an toàn thông tin mạng,",
          newText: "",
        }),
      ],
      NOW,
    );

    expect(result.provisions[0].effectiveContent).toBe("Bảo vệ an ninh mạng.");
  });

  it("reports a target that is not in the pinned sources", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [op({ targetNodeId: "missing" })],
      NOW,
    );

    expect(result.issues[0].issue).toBe(I.TARGET_NOT_FOUND);
  });

  it("applies several amendments to one provision in effective-date order with all provenance", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [
        op({
          relationId: "rel-2",
          sourceNodeId: "lawC-a1",
          oldText: "60 ngày",
          newText: "90 ngày",
          actingEffectiveDate: new Date("2026-06-01T00:00:00.000Z"),
        }),
        op(),
      ],
      NOW,
    );

    expect(result.provisions[0].effectiveContent).toBe(
      "Nghĩa vụ lưu trữ nhật ký trong 90 ngày.",
    );
    expect(result.provisions[0].provenance.map((p) => p.relationId)).toEqual([
      "rel-1",
      "rel-2",
    ]);
  });

  it("removing a provision also removes the provisions beneath it", () => {
    const tree: ProvisionSource[] = [
      {
        nodeId: "art",
        documentId: "law-a",
        parentNodeId: null,
        content: "Điều 10",
      },
      {
        nodeId: "k1",
        documentId: "law-a",
        parentNodeId: "art",
        content: "Khoản 1",
      },
      {
        nodeId: "p1",
        documentId: "law-a",
        parentNodeId: "k1",
        content: "Điểm a",
      },
      {
        nodeId: "other",
        documentId: "law-a",
        parentNodeId: null,
        content: "Điều 11",
      },
    ];
    const result = resolveEffectiveProvisions(
      tree,
      [
        op({
          operation: O.REMOVE_PROVISION,
          targetNodeId: "art",
          oldText: null,
          newText: null,
        }),
      ],
      NOW,
    );

    expect(result.provisions.map((p) => [p.nodeId, p.removed])).toEqual([
      ["art", true],
      ["k1", true],
      ["p1", true],
    ]);
    expect(result.provisions[2].provenance[0].relationId).toBe("rel-1");
  });

  it("reports an amendment aimed at a provision a previous amendment removed", () => {
    const result = resolveEffectiveProvisions(
      SOURCES,
      [
        op({ operation: O.REMOVE_PROVISION, oldText: null, newText: null }),
        op({
          relationId: "rel-2",
          actingEffectiveDate: new Date("2026-06-01T00:00:00.000Z"),
        }),
      ],
      NOW,
    );

    expect(result.issues).toEqual([
      { relationId: "rel-2", targetNodeId: "a10k2", issue: I.TARGET_REMOVED },
    ]);
  });

  it("does not report provisions that no amendment reaches", () => {
    const result = resolveEffectiveProvisions(SOURCES, [op()], NOW);

    expect(result.provisions.map((p) => p.nodeId)).toEqual(["a10k2"]);
  });
});
