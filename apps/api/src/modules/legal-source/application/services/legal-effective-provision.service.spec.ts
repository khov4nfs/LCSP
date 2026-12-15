import { describe, expect, it, jest } from "@jest/globals";
import { LegalDocumentNodeType } from "@prisma/client";
import {
  LEGAL_EFFECTIVE_PROVISION_ISSUES as I,
  LEGAL_RELATION_GRANULARITIES as G,
  LEGAL_RELATION_KINDS as K,
  LEGAL_RELATION_REVIEW_STATES as S,
} from "@lcsp/contracts/legal-source";

import { LegalEffectiveProvisionService } from "./legal-effective-provision.service.js";
import type { LegalRelationEffectsService } from "./legal-relation-effects.service.js";

const NOW = new Date("2026-12-10T00:00:00.000Z");

const NODES = [
  {
    nodeId: "docA",
    documentId: "law-a",
    parentNodeId: null,
    nodeType: LegalDocumentNodeType.DOCUMENT,
    content: "Luật A",
  },
  {
    nodeId: "a10k2",
    documentId: "law-a",
    parentNodeId: "docA",
    nodeType: LegalDocumentNodeType.CLAUSE,
    content: "Lưu trữ nhật ký trong 30 ngày.",
  },
];

function build(
  reviewState: string,
  evidenceText = 'Thay cụm từ "30 ngày" bằng "60 ngày" tại khoản 2 Điều 10',
  actingEffectiveDate: Date | null = new Date("2026-03-01T00:00:00.000Z"),
) {
  const relation = {
    id: "rel-1",
    referenceId: null,
    kind: K.AMENDS,
    granularity: G.PHRASE,
    reviewState,
    changedSinceRejection: false,
    fromDocumentId: "law-b",
    fromNodeId: "lawB-a1",
    toDocumentId: "law-a",
    toNodeId: "a10k2",
    targetText: "khoản 2 Điều 10",
    evidenceText,
    matchKey: "k",
    actingEffectiveDate,
  };
  const effects = {
    evaluate: jest.fn(async () => ({
      relations: [relation],
      plan: {},
      states: new Map(),
    })),
  } as unknown as LegalRelationEffectsService;
  const db = { legalDocumentNode: { findMany: jest.fn(async () => NODES) } };
  return {
    service: new LegalEffectiveProvisionService(effects),
    db: db as never,
  };
}

const input = {
  legalSourceVersionId: "v1",
  materializationId: "m1",
  evaluatedAt: NOW,
};

describe("LegalEffectiveProvisionService", () => {
  it("derives 60 days once an administrator has confirmed the amendment", async () => {
    const { service, db } = build(S.CONFIRMED);

    const result = await service.resolve(db, input);

    expect(result.provisions).toHaveLength(1);
    expect(result.provisions[0]).toMatchObject({
      nodeId: "a10k2",
      originalContent: "Lưu trữ nhật ký trong 30 ngày.",
      effectiveContent: "Lưu trữ nhật ký trong 60 ngày.",
    });
  });

  it("leaves the wording unchanged while the amendment is only suggested", async () => {
    const { service, db } = build(S.SUGGESTED);

    const result = await service.resolve(db, input);

    expect(result.provisions).toEqual([]);
    expect(result.issues).toEqual([
      { relationId: "rel-1", targetNodeId: "a10k2", issue: I.NOT_CONFIRMED },
    ]);
  });

  it("returns the review state from the same legal projection as the wording", async () => {
    const { service, db } = build(S.SUGGESTED);
    const result = await service.resolveWithRelations(db, input);
    expect(result.resolution).toEqual({
      provisions: [],
      issues: [
        { relationId: "rel-1", targetNodeId: "a10k2", issue: I.NOT_CONFIRMED },
      ],
    });
    expect(result.relations).toMatchObject([
      { id: "rel-1", reviewState: S.SUGGESTED },
    ]);
  });

  it("flags a suggested amendment with a resolved target even when its wording cannot be parsed", async () => {
    const { service, db } = build(
      S.SUGGESTED,
      "Sửa đổi quy định tại khoản 2 Điều 10.",
    );
    const result = await service.resolveWithRelations(db, input);
    expect(result.resolution).toEqual({
      provisions: [],
      issues: [
        { relationId: "rel-1", targetNodeId: "a10k2", issue: I.NOT_CONFIRMED },
      ],
    });
  });

  it.each([
    ["2026-03-01", I.INVALID_OPERATION],
    ["2027-03-01", I.NOT_YET_EFFECTIVE],
    [null, I.INVALID_OPERATION],
  ] as const)(
    "reports confirmed unsupported wording at %s as %s",
    async (date, issue) => {
      const { service, db } = build(
        S.CONFIRMED,
        "Sửa đổi quy định tại khoản 2 Điều 10.",
        date === null ? null : new Date(date),
      );
      const result = await service.resolveWithRelations(db, input);
      expect(result.resolution).toEqual({
        provisions: [],
        issues: [{ relationId: "rel-1", targetNodeId: "a10k2", issue }],
      });
    },
  );
});
