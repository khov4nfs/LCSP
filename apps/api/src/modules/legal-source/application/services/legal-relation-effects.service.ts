import { Injectable, Optional } from "@nestjs/common";
import { LegalSourceLifecycleStatus, Prisma } from "@prisma/client";
import {
  LEGAL_RELATION_REVIEW_STATES,
  type LegalRelationEffectState,
  type LegalRelationGranularity,
  type LegalRelationKind,
  type LegalRelationReviewState,
} from "@lcsp/contracts/legal-source";

import {
  fromPrismaLegalRelationGranularity,
  fromPrismaLegalRelationKind,
  fromPrismaLegalRelationReviewState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { discardDraftDocumentGraphs } from "./discard-draft-document-graph.js";
import { LegalDocumentGraphService } from "./legal-document-graph.service.js";
import {
  planRelationEffects,
  resolveRelationReviewState,
  type NodeEffectState,
  type RelationEffectPlan,
} from "../../domain/legal-relation-effects.js";

export interface EvaluatedRelation {
  id: string;
  // Keeps the exact reference span available for the relation's read projection.
  referenceId: string | null;
  kind: LegalRelationKind;
  granularity: LegalRelationGranularity | null;
  reviewState: LegalRelationReviewState;
  // Report previous rejections independently of the current review state.
  changedSinceRejection: boolean;
  fromDocumentId: string;
  fromNodeId: string;
  toDocumentId: string | null;
  toNodeId: string | null;
  targetText: string;
  evidenceText: string;
  matchKey: string;
  actingEffectiveDate: Date | null;
}

export interface RelationEvaluation {
  relations: EvaluatedRelation[];
  plan: RelationEffectPlan;
  states: Map<string, LegalRelationEffectState>;
}

type Db = Prisma.TransactionClient | PrismaService;

/** Evaluates which legal effect the confirmed relations of a materialization have on its chunks. */
@Injectable()
export class LegalRelationEffectsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly graphs?: LegalDocumentGraphService,
  ) {}

  /**
   * Business purpose: Show, without changing anything, which relations of a version currently act on legal
   * effect and which are waiting, blocked or informational.
   *
   * Business rules:
   * - A relation's review state comes from the administrator's decision with the same match key; with no decision,
   *   REPEALS and REPLACES count as CONFIRMED (auto-confirmed, rejecting is the opt-out); AMENDS and informational
   *   kinds stay SUGGESTED until an administrator confirms an amendment.
   * - With no exact decision, a prior rejection at the same loose key is informational only.
   * - The acting document is the citing document; its effective date decides whether the relation already acts.
   * - Planning follows the pure effect planner; nothing is persisted here.
   *
   * Execution flow:
   * 1. Load the materialization's relations, the version's decisions and the citing documents' effective dates.
   * 2. Load nodes, chunk mappings and the current chunk effect state.
   * 3. Apply exact review decisions and flag relations with matching loose rejection history.
   * 4. Run the planner at the supplied moment and return the relations with their reference identities and effect states.
   *
   * Failure cases:
   * - Database errors propagate; an empty graph yields an empty evaluation.
   *
   * Side effects:
   * - None: read-only queries and in-memory planning.
   */
  async evaluate(
    db: Db,
    input: {
      legalSourceVersionId: string;
      materializationId: string;
      evaluatedAt: Date;
    },
  ): Promise<RelationEvaluation> {
    const { legalSourceVersionId, materializationId } = input;
    const [rows, decisions, documents, nodes, mappings] = await Promise.all([
      db.legalDocumentRelation.findMany({
        where: { materializationId },
        orderBy: { id: "asc" },
      }),
      db.legalDocumentRelationDecision.findMany({
        where: { legalSourceVersionId },
      }),
      db.legalSourceDocument.findMany({
        where: { legalSourceVersionId },
        select: { documentId: true, effectiveDate: true },
      }),
      db.legalDocumentNode.findMany({
        where: { materializationId },
        select: { nodeId: true, documentId: true, parentNodeId: true },
      }),
      db.legalDocumentChunkNode.findMany({
        where: { materializationId },
        select: { chunkId: true, legalDocumentNodeId: true },
      }),
    ]);
    const chunks = await db.legalDocumentChunk.findMany({
      where: { id: { in: mappings.map((m) => m.chunkId) } },
      select: {
        id: true,
        legalEffectStatus: true,
        recordedLegalEffectStatus: true,
        legalEffectRelationId: true,
        legalStatusSourceRef: true,
        recordedLegalStatusSourceRef: true,
      },
    });
    const decisionOf = new Map(decisions.map((d) => [d.matchKey, d.decision]));
    // Index rejections within the requested version. Legacy null keys cannot signal a match.
    const rejectedLooseKeys = new Set<string>();
    for (const decision of decisions) {
      if (
        decision.looseKey !== null &&
        fromPrismaLegalRelationReviewState(decision.decision) ===
          LEGAL_RELATION_REVIEW_STATES.REJECTED
      ) {
        rejectedLooseKeys.add(decision.looseKey);
      }
    }
    const effectiveDateOf = new Map(
      documents.map((d) => [d.documentId, d.effectiveDate]),
    );
    const chunkById = new Map(chunks.map((c) => [c.id, c]));
    const chunksOfNode = new Map<string, NodeEffectState["chunks"]>();
    for (const mapping of mappings) {
      const chunk = chunkById.get(mapping.chunkId);
      if (!chunk) continue;
      chunksOfNode.set(mapping.legalDocumentNodeId, [
        ...(chunksOfNode.get(mapping.legalDocumentNodeId) ?? []),
        {
          chunkId: chunk.id,
          status: chunk.legalEffectStatus,
          recordedStatus: chunk.recordedLegalEffectStatus,
          relationId: chunk.legalEffectRelationId,
          statusSourceRef: chunk.legalStatusSourceRef,
          recordedStatusSourceRef: chunk.recordedLegalStatusSourceRef,
        },
      ]);
    }
    const relations: EvaluatedRelation[] = rows.map((row) => {
      const decision = decisionOf.get(row.matchKey);
      const kind = fromPrismaLegalRelationKind(row.kind);
      return {
        id: row.id,
        // Reference identity identifies the cited span without changing the effect plan.
        referenceId: row.referenceId,
        kind,
        granularity: row.granularity
          ? fromPrismaLegalRelationGranularity(row.granularity)
          : null,
        // Without an administrator decision, repeals and replacements are auto-confirmed; an amendment waits.
        reviewState: resolveRelationReviewState(
          kind,
          decision ? fromPrismaLegalRelationReviewState(decision) : null,
        ),
        // An exact decision closes the warning for this evidence, whatever the verdict.
        changedSinceRejection:
          decision === undefined &&
          row.looseKey !== null &&
          rejectedLooseKeys.has(row.looseKey),
        fromDocumentId: row.fromDocumentId,
        fromNodeId: row.fromNodeId,
        toDocumentId: row.toDocumentId,
        toNodeId: row.toNodeId,
        targetText: row.targetText,
        evidenceText: row.evidenceText,
        matchKey: row.matchKey,
        actingEffectiveDate: effectiveDateOf.get(row.fromDocumentId) ?? null,
      };
    });
    const plan = planRelationEffects(
      relations.map((relation) => ({
        relationId: relation.id,
        kind: relation.kind,
        granularity: relation.granularity,
        reviewState: relation.reviewState,
        targetNodeId: relation.toNodeId,
        targetDocumentId: relation.toDocumentId,
        actingEffectiveDate: relation.actingEffectiveDate,
      })),
      nodes.map((node) => ({
        nodeId: node.nodeId,
        documentId: node.documentId,
        parentNodeId: node.parentNodeId,
        chunks: chunksOfNode.get(node.nodeId) ?? [],
      })),
      input.evaluatedAt,
    );
    return { relations, plan, states: plan.states };
  }

  /**
   * Business purpose: Make confirmed repeals and replacements take legal effect on the chunks of a draft library
   * version, so repealed provisions stop being eligible rule sources, and undo that when a decision is withdrawn.
   *
   * Business rules:
   * - Only a DRAFT version is ever written; a sealed version is evaluated but never changed.
   * - A chunk set by an administrator is never overridden; a relation that no longer acts restores the chunk's
   *   recorded status.
   * - Effect is evaluated at the supplied moment (the finalisation or review moment); a repeal dated later than
   *   that moment does not act yet and nothing re-runs on its own.
   * - A repealed chunk cites the acting relation as its status source reference (so rule-set integrity validation
   *   still finds provenance) and its original reference is kept in its own column for exact restoration.
   * - Writing statuses invalidates the derived graph, which is rebuilt from the new statuses on next use.
   *
   * Execution flow:
   * 1. Skip sealed versions and drafts with a single document and no relation-set chunk (no relation can exist).
   * 2. Rebuild the draft's graph from the transaction's rows, evaluate relations at the supplied moment and plan writes.
   * 3. Apply the writes grouped by their target state and discard the (now stale) derived graph.
   *
   * Failure cases:
   * - Database errors propagate and roll back the caller's transaction, leaving statuses unchanged.
   *
   * Side effects:
   * - Updates legalEffectStatus, recordedLegalEffectStatus and legalEffectRelationId on chunks of a DRAFT version
   *   and removes its derived document graph through the supplied transaction.
   */
  async apply(
    tx: Prisma.TransactionClient,
    input: { legalSourceVersionId: string; evaluatedAt: Date },
  ): Promise<{
    written: number;
    states: Map<string, LegalRelationEffectState>;
  }> {
    const { legalSourceVersionId } = input;
    const version = await tx.legalSourceVersion.findUnique({
      where: { id: legalSourceVersionId },
      select: { status: true },
    });
    if (version?.status !== LegalSourceLifecycleStatus.DRAFT)
      return { written: 0, states: new Map() };
    // Relations are auto-confirmed, so a missing decision no longer means "nothing to apply". Relations link two
    // documents, so a one-document version with no chunk a relation set earlier has nothing to apply or restore.
    const [documents, relationSet] = await Promise.all([
      tx.legalSourceDocument.count({ where: { legalSourceVersionId } }),
      tx.legalDocumentChunk.count({
        where: { legalSourceVersionId, legalEffectRelationId: { not: null } },
      }),
    ]);
    if (documents < 2 && relationSet === 0)
      return { written: 0, states: new Map() };
    // The graph is rebuilt from the transaction's own rows, so effects never depend on a stale or missing graph.
    let materializationId: string;
    if (this.graphs) {
      await discardDraftDocumentGraphs(tx, legalSourceVersionId);
      materializationId = (
        await this.graphs.materializeInTx(tx, legalSourceVersionId)
      ).materializationId;
    } else {
      const existing = await tx.legalDocumentMaterialization.findFirst({
        where: { legalSourceVersionId },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (!existing) return { written: 0, states: new Map() };
      materializationId = existing.id;
    }
    const evaluation = await this.evaluate(tx, {
      legalSourceVersionId,
      materializationId,
      evaluatedAt: input.evaluatedAt,
    });
    const writes = evaluation.plan.writes;
    if (writes.length === 0) return { written: 0, states: evaluation.states };
    const groups = new Map<
      string,
      { ids: string[]; data: (typeof writes)[number] }
    >();
    for (const write of writes) {
      const key = JSON.stringify([
        write.status,
        write.recordedStatus,
        write.relationId,
        write.statusSourceRef,
        write.recordedStatusSourceRef,
      ]);
      const group = groups.get(key) ?? { ids: [], data: write };
      group.ids.push(write.chunkId);
      groups.set(key, group);
    }
    for (const { ids, data } of groups.values())
      await tx.legalDocumentChunk.updateMany({
        where: { id: { in: ids } },
        data: {
          legalEffectStatus: data.status,
          recordedLegalEffectStatus: data.recordedStatus,
          legalEffectRelationId: data.relationId,
          legalStatusSourceRef: data.statusSourceRef,
          recordedLegalStatusSourceRef: data.recordedStatusSourceRef,
        },
      });
    await discardDraftDocumentGraphs(tx, input.legalSourceVersionId);
    return { written: writes.length, states: evaluation.states };
  }
}
