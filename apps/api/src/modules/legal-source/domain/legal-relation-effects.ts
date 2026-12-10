import { LegalEffectStatus } from "@prisma/client";
import {
  LEGAL_RELATION_EFFECT_STATES as E,
  LEGAL_RELATION_KINDS as K,
  LEGAL_RELATION_AUTO_CONFIRMED_KINDS,
  LEGAL_RELATION_REVIEW_STATES as S,
  type LegalRelationEffectState,
  type LegalRelationGranularity,
  type LegalRelationKind,
  type LegalRelationReviewState,
} from "@lcsp/contracts/legal-source";

export interface RelationEffectInput {
  relationId: string;
  kind: LegalRelationKind;
  granularity: LegalRelationGranularity | null;
  reviewState: LegalRelationReviewState;
  targetNodeId: string | null;
  targetDocumentId: string | null;
  actingEffectiveDate: Date | null;
}

export interface ChunkEffectState {
  chunkId: string;
  status: LegalEffectStatus;
  /** Status before any relation acted; non-null on a relation-set chunk and on a manually set one. */
  recordedStatus: LegalEffectStatus | null;
  /** The relation that set the current status; null when no relation acts on the chunk. */
  relationId: string | null;
  /** Source reference shown for the current status; a relation-set chunk cites the relation. */
  statusSourceRef: string | null;
  /** Source reference the chunk had before a relation acted; restored exactly when the relation stops acting. */
  recordedStatusSourceRef: string | null;
}

export interface NodeEffectState {
  nodeId: string;
  documentId: string;
  parentNodeId: string | null;
  chunks: ChunkEffectState[];
}

export interface ChunkEffectWrite {
  chunkId: string;
  status: LegalEffectStatus;
  recordedStatus: LegalEffectStatus | null;
  relationId: string | null;
  statusSourceRef: string | null;
  recordedStatusSourceRef: string | null;
}

/**
 * Business purpose: Name the source reference a chunk shows once a legal relation has repealed it, so the repealed
 * status stays citable and compliance rule-set integrity validation finds provenance.
 *
 * Business rules:
 * - The reference is the relation id with a fixed prefix; it is stable for the same relation and never empty.
 *
 * Execution flow:
 * 1. Prefix the relation id with the legal-relation marker.
 *
 * Failure cases:
 * - An empty relation id would yield a bare prefix; relation ids are never empty.
 *
 * Side effects:
 * - None: pure string construction.
 */
export const legalRelationSourceRef = (relationId: string): string =>
  `legal-relation:${relationId}`;

/**
 * Business purpose: Decide the review state of a derived legal relation so repeals and replacements take legal
 * effect automatically, while an amendment that rewrites wording waits for an administrator's confirmation.
 *
 * Business rules:
 * - A stored administrator decision (CONFIRMED or REJECTED) always wins over the default.
 * - Without a decision, REPEALS and REPLACES are treated as CONFIRMED; rejecting is the opt-out.
 * - Without a decision, AMENDS stays SUGGESTED: a wrongly read amendment would silently rewrite an obligation.
 * - Informational kinds (LEGAL_BASIS, IMPLEMENTS, CITES) need no review and stay SUGGESTED.
 * - The effect planner still applies its own guards (resolved target, acting effective date, manual status), so
 *   auto-confirmation never repeals anything that a confirmed relation could not repeal.
 *
 * Execution flow:
 * 1. Return the administrator's decision when one exists.
 * 2. Otherwise return CONFIRMED for an auto-confirmed kind and SUGGESTED for every other kind.
 *
 * Failure cases:
 * - Nothing is thrown; an unknown kind falls into the informational default and cannot change legal effect.
 *
 * Side effects:
 * - None: pure decision; persistence of the resulting legal effect stays with the caller.
 */
export const resolveRelationReviewState = (
  kind: LegalRelationKind,
  decision: LegalRelationReviewState | null | undefined,
): LegalRelationReviewState =>
  decision ??
  (LEGAL_RELATION_AUTO_CONFIRMED_KINDS.has(kind) ? S.CONFIRMED : S.SUGGESTED);

export interface RelationEffectCounts {
  active: number;
  pendingEffectiveDate: number;
  blockedByManualStatus: number;
}

/**
 * Business purpose: Summarise how many auto-confirmed relations change legal effect, wait for an effective date or
 * are overruled by a manual status, so activation can be audited and an administrator can be warned.
 *
 * Business rules:
 * - Only the three effect states that matter to an administrator are counted; relations that never act on legal
 *   effect (NOT_APPLICABLE) are ignored.
 *
 * Execution flow:
 * 1. Walk the evaluated effect state of every relation once.
 * 2. Increment the matching counter and return the three totals.
 *
 * Failure cases:
 * - Nothing is thrown; an empty evaluation yields zero counts.
 *
 * Side effects:
 * - None: pure counting over the supplied evaluation.
 */
export const countRelationEffectStates = (
  states: ReadonlyMap<string, LegalRelationEffectState>,
): RelationEffectCounts => {
  const counts: RelationEffectCounts = {
    active: 0,
    pendingEffectiveDate: 0,
    blockedByManualStatus: 0,
  };
  for (const state of states.values()) {
    if (state === E.ACTIVE) counts.active += 1;
    else if (state === E.PENDING_EFFECTIVE_DATE)
      counts.pendingEffectiveDate += 1;
    else if (state === E.BLOCKED_BY_MANUAL_STATUS)
      counts.blockedByManualStatus += 1;
  }
  return counts;
};

export interface RelationEffectPlan {
  writes: ChunkEffectWrite[];
  states: Map<string, LegalRelationEffectState>;
}

/** A chunk whose status an administrator set by hand: it has a recorded status but no acting relation. */
/**
 * Business purpose: Recognise a chunk whose legal status an administrator set by hand, so no relation overrides it.
 *
 * Business rules:
 * - A manual chunk has a recorded status and no acting relation.
 *
 * Execution flow:
 * 1. Compare the recorded status and the acting relation of the chunk.
 *
 * Failure cases:
 * - A chunk with no recorded status or with an acting relation simply answers false; nothing is rejected.
 *
 * Side effects:
 * - None: pure predicate.
 */
const isManual = (chunk: ChunkEffectState) =>
  chunk.recordedStatus !== null && chunk.relationId === null;

/**
 * Business purpose: Decide which chunks become REPEALED because a confirmed repeal or replacement relation
 * reaches them, and which previously relation-set chunks must return to their recorded status.
 *
 * Business rules:
 * - Only CONFIRMED relations of kind REPEALS or REPLACES with a resolved target can change status; amendments,
 *   citations, legal basis and implementation relations never do.
 * - A relation acts only when its acting document has an effective date that is not after the evaluation moment.
 * - A REPLACES relation with a document target repeals every node of that document; a node target repeals the
 *   node and all its descendants.
 * - A chunk an administrator set by hand is never overridden; its relation is reported as blocked.
 * - When several relations reach one chunk the relation with the smallest id wins, so the outcome is stable.
 * - A chunk set by a relation that no longer acts returns to its recorded status and recorded source reference.
 * - A chunk a relation repeals cites that relation as its status source, so the status never loses provenance.
 *
 * Execution flow:
 * 1. Index nodes by id, parent and document.
 * 2. Evaluate each relation to NOT_APPLICABLE, PENDING_EFFECTIVE_DATE, BLOCKED_BY_MANUAL_STATUS or ACTIVE and
 *    collect the chunks it claims.
 * 3. Compare the claimed chunks with their current state and emit only the writes that change something.
 *
 * Failure cases:
 * - Nothing is thrown; relations with unknown targets are NOT_APPLICABLE and leave all chunks untouched.
 *
 * Side effects:
 * - None: pure planning over the supplied snapshots; the caller persists the returned writes.
 */
export function planRelationEffects(
  relations: ReadonlyArray<RelationEffectInput>,
  nodes: ReadonlyArray<NodeEffectState>,
  evaluatedAt: Date,
): RelationEffectPlan {
  const children = new Map<string, NodeEffectState[]>();
  const byDocument = new Map<string, NodeEffectState[]>();
  const byId = new Map<string, NodeEffectState>();
  for (const node of nodes) {
    byId.set(node.nodeId, node);
    byDocument.set(node.documentId, [
      ...(byDocument.get(node.documentId) ?? []),
      node,
    ]);
    if (node.parentNodeId)
      children.set(node.parentNodeId, [
        ...(children.get(node.parentNodeId) ?? []),
        node,
      ]);
  }
  /**
   * Business purpose: Collect a repealed node together with everything below it, so a repealed chapter repeals its articles.
   *
   * Business rules:
   * - The result contains the root and all descendants through the parent links.
   *
   * Execution flow:
   * 1. Start from the root node.
   * 2. Visit children depth-first and collect every node.
   *
   * Failure cases:
   * - An unknown root returns an empty list.
   *
   * Side effects:
   * - None: read-only traversal of the indexed nodes.
   */
  const subtree = (rootId: string): NodeEffectState[] => {
    const root = byId.get(rootId);
    if (!root) return [];
    const result: NodeEffectState[] = [];
    const stack = [root];
    while (stack.length) {
      const current = stack.pop()!;
      result.push(current);
      stack.push(...(children.get(current.nodeId) ?? []));
    }
    return result;
  };

  const states = new Map<string, LegalRelationEffectState>();
  const claimedBy = new Map<string, string>();
  const ordered = [...relations].sort((a, b) =>
    a.relationId.localeCompare(b.relationId, "en"),
  );
  for (const relation of ordered) {
    const acts =
      relation.reviewState === S.CONFIRMED &&
      (relation.kind === K.REPEALS || relation.kind === K.REPLACES);
    const targets = !acts
      ? []
      : relation.targetNodeId
        ? subtree(relation.targetNodeId)
        : relation.kind === K.REPLACES && relation.targetDocumentId
          ? (byDocument.get(relation.targetDocumentId) ?? [])
          : [];
    if (!acts || targets.length === 0) {
      states.set(relation.relationId, E.NOT_APPLICABLE);
      continue;
    }
    if (
      relation.actingEffectiveDate === null ||
      relation.actingEffectiveDate.getTime() > evaluatedAt.getTime()
    ) {
      states.set(relation.relationId, E.PENDING_EFFECTIVE_DATE);
      continue;
    }
    let blocked = false;
    for (const chunk of targets.flatMap((node) => node.chunks)) {
      if (isManual(chunk)) {
        blocked = true;
        continue;
      }
      if (!claimedBy.has(chunk.chunkId))
        claimedBy.set(chunk.chunkId, relation.relationId);
    }
    states.set(
      relation.relationId,
      blocked ? E.BLOCKED_BY_MANUAL_STATUS : E.ACTIVE,
    );
  }

  const writes: ChunkEffectWrite[] = [];
  for (const chunk of nodes.flatMap((node) => node.chunks)) {
    const claim = claimedBy.get(chunk.chunkId) ?? null;
    if (claim) {
      if (
        chunk.relationId === claim &&
        chunk.status === LegalEffectStatus.REPEALED &&
        chunk.statusSourceRef === legalRelationSourceRef(claim)
      )
        continue;
      writes.push({
        chunkId: chunk.chunkId,
        status: LegalEffectStatus.REPEALED,
        recordedStatus: chunk.relationId ? chunk.recordedStatus : chunk.status,
        relationId: claim,
        statusSourceRef: legalRelationSourceRef(claim),
        recordedStatusSourceRef: chunk.relationId
          ? chunk.recordedStatusSourceRef
          : chunk.statusSourceRef,
      });
    } else if (chunk.relationId !== null) {
      writes.push({
        chunkId: chunk.chunkId,
        status: chunk.recordedStatus ?? chunk.status,
        recordedStatus: null,
        relationId: null,
        statusSourceRef: chunk.recordedStatusSourceRef,
        recordedStatusSourceRef: null,
      });
    }
  }
  writes.sort((a, b) => a.chunkId.localeCompare(b.chunkId, "en"));
  return { writes, states };
}
