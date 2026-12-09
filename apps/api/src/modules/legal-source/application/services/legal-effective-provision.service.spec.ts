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

function build(reviewState: string) {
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
    evidenceText: 'Thay cụm từ "30 ngày" bằng "60 ngày" tại khoản 2 Điều 10',
    matchKey: "k",
    actingEffectiveDate: new Date("2026-03-01T00:00:00.000Z"),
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
});
