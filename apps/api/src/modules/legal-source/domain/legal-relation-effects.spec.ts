import { describe, expect, it } from "@jest/globals";
import { LegalEffectStatus } from "@prisma/client";
import {
  LEGAL_RELATION_EFFECT_STATES as E,
  LEGAL_RELATION_GRANULARITIES as G,
  LEGAL_RELATION_KINDS as K,
  LEGAL_RELATION_REVIEW_STATES as S,
} from "@lcsp/contracts/legal-source";
import {
  planRelationEffects,
  type NodeEffectState,
  type RelationEffectInput,
} from "./legal-relation-effects.js";

const NOW = new Date("2026-12-04T00:00:00.000Z");
const PAST = new Date("2026-03-01T00:00:00.000Z");
const FUTURE = new Date("2027-03-01T00:00:00.000Z");

/** Law 71: chapter IV (node c4) holds articles a41 and a42; a33 is unrelated. */
function law71(
  overrides: Record<string, Partial<NodeEffectState["chunks"][number]>> = {},
): NodeEffectState[] {
  const chunk = (id: string) => ({
    chunkId: id,
    status: LegalEffectStatus.EFFECTIVE,
    recordedStatus: null,
    relationId: null,
    statusSourceRef: "gazette:original",
    recordedStatusSourceRef: null,
    ...overrides[id],
  });
  return [
    { nodeId: "doc71", documentId: "law-71", parentNodeId: null, chunks: [] },
    { nodeId: "c4", documentId: "law-71", parentNodeId: "doc71", chunks: [] },
    {
      nodeId: "a41",
      documentId: "law-71",
      parentNodeId: "c4",
      chunks: [chunk("ch-a41")],
    },
    {
      nodeId: "a41k1",
      documentId: "law-71",
      parentNodeId: "a41",
      chunks: [chunk("ch-a41k1")],
    },
    {
      nodeId: "a42",
      documentId: "law-71",
      parentNodeId: "c4",
      chunks: [chunk("ch-a42")],
    },
    {
      nodeId: "a33",
      documentId: "law-71",
      parentNodeId: "doc71",
      chunks: [chunk("ch-a33")],
    },
  ];
}

const repeal = (
  overrides: Partial<RelationEffectInput> = {},
): RelationEffectInput => ({
  relationId: "rel-1",
  kind: K.REPEALS,
  granularity: null,
  reviewState: S.CONFIRMED,
  targetNodeId: "c4",
  targetDocumentId: "law-71",
  actingEffectiveDate: PAST,
  ...overrides,
});

describe("planRelationEffects", () => {
  it("confirmed repeal marks target and all descendants REPEALED", () => {
    const plan = planRelationEffects([repeal()], law71(), NOW);
    expect(plan.writes.map((w) => w.chunkId).sort()).toEqual([
      "ch-a41",
      "ch-a41k1",
      "ch-a42",
    ]);
    for (const write of plan.writes) {
      expect(write).toMatchObject({
        status: LegalEffectStatus.REPEALED,
        recordedStatus: LegalEffectStatus.EFFECTIVE,
        relationId: "rel-1",
        statusSourceRef: "legal-relation:rel-1",
        recordedStatusSourceRef: "gazette:original",
      });
    }
    expect(plan.states.get("rel-1")).toBe(E.ACTIVE);
  });

  it("a chunk with no original status reference still cites the acting relation", () => {
    // Why: The rule-set integrity validator rejects any known status without a source reference.
    // Invariant: A repealed chunk always cites the relation; the original (null) reference is remembered.
    const nodes = law71({
      "ch-a41": { status: LegalEffectStatus.UNKNOWN, statusSourceRef: null },
    });
    const plan = planRelationEffects([repeal()], nodes, NOW);
    const write = plan.writes.find((w) => w.chunkId === "ch-a41")!;
    expect(write.statusSourceRef).toBe("legal-relation:rel-1");
    expect(write.recordedStatusSourceRef).toBeNull();
    expect(write.recordedStatus).toBe(LegalEffectStatus.UNKNOWN);
  });

  it("suggested or rejected repeal changes nothing", () => {
    for (const reviewState of [S.SUGGESTED, S.REJECTED]) {
      const plan = planRelationEffects([repeal({ reviewState })], law71(), NOW);
      expect(plan.writes).toEqual([]);
      expect(plan.states.get("rel-1")).toBe(E.NOT_APPLICABLE);
    }
  });

  it("missing or future acting date changes nothing and reports PENDING_EFFECTIVE_DATE", () => {
    for (const actingEffectiveDate of [null, FUTURE]) {
      const plan = planRelationEffects(
        [repeal({ actingEffectiveDate })],
        law71(),
        NOW,
      );
      expect(plan.writes).toEqual([]);
      expect(plan.states.get("rel-1")).toBe(E.PENDING_EFFECTIVE_DATE);
    }
  });

  it("manual status beats the relation and reports BLOCKED_BY_MANUAL_STATUS", () => {
    const nodes = law71({
      "ch-a42": {
        status: LegalEffectStatus.EFFECTIVE,
        recordedStatus: LegalEffectStatus.EFFECTIVE,
      },
    });
    const plan = planRelationEffects([repeal()], nodes, NOW);
    expect(plan.writes.map((w) => w.chunkId).sort()).toEqual([
      "ch-a41",
      "ch-a41k1",
    ]);
    expect(plan.states.get("rel-1")).toBe(E.BLOCKED_BY_MANUAL_STATUS);
  });

  it("un-confirming restores the recorded status", () => {
    const applied = planRelationEffects([repeal()], law71(), NOW);
    const overrides = Object.fromEntries(
      applied.writes.map((w) => [
        w.chunkId,
        {
          status: w.status,
          recordedStatus: w.recordedStatus,
          relationId: w.relationId,
          statusSourceRef: w.statusSourceRef,
          recordedStatusSourceRef: w.recordedStatusSourceRef,
        },
      ]),
    );
    const plan = planRelationEffects(
      [repeal({ reviewState: S.REJECTED })],
      law71(overrides),
      NOW,
    );
    expect(plan.writes.map((w) => w.chunkId).sort()).toEqual([
      "ch-a41",
      "ch-a41k1",
      "ch-a42",
    ]);
    for (const write of plan.writes) {
      expect(write).toMatchObject({
        status: LegalEffectStatus.EFFECTIVE,
        recordedStatus: null,
        relationId: null,
        statusSourceRef: "gazette:original",
        recordedStatusSourceRef: null,
      });
    }
  });

  it("removing the relation entirely also restores the recorded status", () => {
    const overrides = {
      "ch-a41": {
        status: LegalEffectStatus.REPEALED,
        recordedStatus: LegalEffectStatus.EFFECTIVE,
        relationId: "rel-1",
        statusSourceRef: "legal-relation:rel-1",
        recordedStatusSourceRef: "gazette:original",
      },
    };
    const plan = planRelationEffects([], law71(overrides), NOW);
    expect(plan.writes).toEqual([
      {
        chunkId: "ch-a41",
        status: LegalEffectStatus.EFFECTIVE,
        recordedStatus: null,
        relationId: null,
        statusSourceRef: "gazette:original",
        recordedStatusSourceRef: null,
      },
    ]);
  });

  it("whole-document REPLACES repeals every node of the target document", () => {
    const plan = planRelationEffects(
      [
        repeal({
          kind: K.REPLACES,
          targetNodeId: null,
          targetDocumentId: "law-71",
        }),
      ],
      law71(),
      NOW,
    );
    expect(plan.writes.map((w) => w.chunkId).sort()).toEqual([
      "ch-a33",
      "ch-a41",
      "ch-a41k1",
      "ch-a42",
    ]);
  });

  it("an unresolved target changes nothing", () => {
    const plan = planRelationEffects(
      [repeal({ targetNodeId: null, targetDocumentId: null })],
      law71(),
      NOW,
    );
    expect(plan.writes).toEqual([]);
    expect(plan.states.get("rel-1")).toBe(E.NOT_APPLICABLE);
  });

  it("planning is idempotent", () => {
    const first = planRelationEffects([repeal()], law71(), NOW);
    const overrides = Object.fromEntries(
      first.writes.map((w) => [
        w.chunkId,
        {
          status: w.status,
          recordedStatus: w.recordedStatus,
          relationId: w.relationId,
          statusSourceRef: w.statusSourceRef,
          recordedStatusSourceRef: w.recordedStatusSourceRef,
        },
      ]),
    );
    const second = planRelationEffects([repeal()], law71(overrides), NOW);
    expect(second.writes).toEqual([]);
    expect(second.states.get("rel-1")).toBe(E.ACTIVE);
  });

  it("PHRASE and PROVISION amendments never change status", () => {
    for (const granularity of [G.PHRASE, G.PROVISION]) {
      const plan = planRelationEffects(
        [repeal({ kind: K.AMENDS, granularity })],
        law71(),
        NOW,
      );
      expect(plan.writes).toEqual([]);
      expect(plan.states.get("rel-1")).toBe(E.NOT_APPLICABLE);
    }
  });
});
