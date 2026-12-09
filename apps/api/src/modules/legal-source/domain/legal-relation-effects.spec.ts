import { describe, expect, it } from "@jest/globals";
import { LegalEffectStatus } from "@prisma/client";
import {
  LEGAL_RELATION_EFFECT_STATES as E,
  LEGAL_RELATION_GRANULARITIES as G,
  LEGAL_RELATION_KINDS as K,
  LEGAL_RELATION_REVIEW_STATES as S,
} from "@lcsp/contracts/legal-source";
import {
  countRelationEffectStates,
  planRelationEffects,
  resolveRelationReviewState,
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

describe("resolveRelationReviewState", () => {
  it("auto-confirms repeals and replacements that have no administrator decision", () => {
    // Invariant: Status-changing relations act by default; an administrator opts out by rejecting.
    for (const kind of [K.REPEALS, K.REPLACES]) {
      expect(resolveRelationReviewState(kind, null)).toBe(S.CONFIRMED);
    }
  });

  it("keeps an amendment suggested until an administrator confirms it, because it rewrites wording", () => {
    expect(resolveRelationReviewState(K.AMENDS, null)).toBe(S.SUGGESTED);
    expect(resolveRelationReviewState(K.AMENDS, S.CONFIRMED)).toBe(S.CONFIRMED);
    expect(resolveRelationReviewState(K.AMENDS, S.REJECTED)).toBe(S.REJECTED);
  });

  it("keeps informational kinds suggested because they need no review", () => {
    for (const kind of [K.LEGAL_BASIS, K.IMPLEMENTS, K.CITES]) {
      expect(resolveRelationReviewState(kind, null)).toBe(S.SUGGESTED);
    }
  });

  it("an administrator decision always beats the default", () => {
    expect(resolveRelationReviewState(K.REPEALS, S.REJECTED)).toBe(S.REJECTED);
    expect(resolveRelationReviewState(K.REPEALS, S.CONFIRMED)).toBe(
      S.CONFIRMED,
    );
  });
});

describe("countRelationEffectStates", () => {
  it("counts relations that act, wait for a date or are blocked, and ignores the rest", () => {
    // Why: Activation is audited with how many auto-confirmed relations changed or will change legal effect.
    const counts = countRelationEffectStates(
      new Map([
        ["r1", E.ACTIVE],
        ["r2", E.ACTIVE],
        ["r3", E.PENDING_EFFECTIVE_DATE],
        ["r4", E.BLOCKED_BY_MANUAL_STATUS],
        ["r5", E.NOT_APPLICABLE],
      ]),
    );
    expect(counts).toEqual({
      active: 2,
      pendingEffectiveDate: 1,
      blockedByManualStatus: 1,
    });
  });

  it("returns zero counts for an empty evaluation", () => {
    expect(countRelationEffectStates(new Map())).toEqual({
      active: 0,
      pendingEffectiveDate: 0,
      blockedByManualStatus: 0,
    });
  });
});
