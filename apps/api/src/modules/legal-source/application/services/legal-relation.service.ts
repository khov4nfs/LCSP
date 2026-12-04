import { HttpStatus, Injectable } from "@nestjs/common";
import { LegalSourceLifecycleStatus, Prisma } from "@prisma/client";
import {
  AUDIT_DECISIONS,
  AUDIT_EVENT_TYPES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import {
  LEGAL_RELATION_DIRECTIONS as Directions,
  LEGAL_RELATION_EFFECT_STATES as Effects,
  LEGAL_RELATION_REVIEWABLE_KINDS,
  LEGAL_SOURCE_ERROR_CODES,
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES as Errors,
  type LegalDocumentRelationView,
  type LegalRelationListQuery,
  type LegalRelationReviewDecision,
} from "@lcsp/contracts/legal-source";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { toPrismaLegalRelationReviewState } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { relationLocator } from "../../domain/legal-relation-match-key.js";
import { LegalDocumentGraphService } from "./legal-document-graph.service.js";
import { LegalRelationEffectsService } from "./legal-relation-effects.service.js";

/** A decision re-applies legal effects, which rebuilds the draft graph and outlasts Prisma's 5 s default. */
const REVIEW_TRANSACTION = { maxWait: 10000, timeout: 120000 } as const;

@Injectable()
export class LegalRelationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    private readonly graphs: LegalDocumentGraphService,
    private readonly effects: LegalRelationEffectsService,
  ) {}

  /**
   * Business purpose: Show an administrator how the documents of one library version relate to each other,
   * including which relations already change legal effect.
   *
   * Business rules:
   * - Relations belong to the version's current document graph; a missing graph is materialized first.
   * - Review state comes from stored administrator decisions matched by the relation's match key.
   * - The changed-since-rejection flag exposes prior rejection history independently of review state.
   * - A document or node filter keeps relations that start or end there, restricted by the requested direction.
   *
   * Execution flow:
   * 1. Confirm the version exists and obtain its current materialization.
   * 2. Evaluate relations and their effect states: now for a DRAFT, the activation moment for a sealed version.
   * 3. Project the relations with locators and rejection warnings, filtered by document, node and direction.
   *
   * Failure cases:
   * - A missing version raises `sourceNotFound` (HTTP 404); database errors propagate.
   *
   * Side effects:
   * - May persist a derived graph when none exists; otherwise read-only.
   */
  async list(
    versionId: string,
    query: LegalRelationListQuery,
    correlationId: string,
  ): Promise<LegalDocumentRelationView[]> {
    const version = await this.prisma.legalSourceVersion.findUnique({
      where: { id: versionId },
      select: { id: true, status: true, activatedAt: true, createdAt: true },
    });
    if (!version)
      throw problemException(
        LEGAL_SOURCE_ERROR_CODES.sourceNotFound,
        correlationId,
        {
          status: HttpStatus.NOT_FOUND,
        },
      );
    const materializationId =
      (await this.graphs.current(versionId))?.id ??
      (await this.graphs.materialize(versionId)).materializationId;
    const evaluation = await this.effects.evaluate(this.prisma, {
      legalSourceVersionId: versionId,
      materializationId,
      // A sealed version is judged at its own activation moment: later dates never changed its chunks.
      evaluatedAt:
        version.status === LegalSourceLifecycleStatus.DRAFT
          ? new Date()
          : (version.activatedAt ?? version.createdAt),
    });
    const nodeIds = [
      ...new Set(
        evaluation.relations.flatMap((r) => [
          r.fromNodeId,
          ...(r.toNodeId ? [r.toNodeId] : []),
        ]),
      ),
    ];
    const paths = new Map(
      (
        await this.prisma.legalDocumentNode.findMany({
          where: { materializationId, nodeId: { in: nodeIds } },
          select: { nodeId: true, structuralPath: true },
        })
      ).map((node) => [node.nodeId, relationLocator(node.structuralPath)]),
    );
    const direction = query.direction ?? Directions.BOTH;
    /**
     * Business purpose: Decide whether a relation starts or ends at the document or provision an administrator asked about.
     *
     * Business rules:
     * - A document filter and a node filter must both hold on the same side; an absent filter matches everything.
     *
     * Execution flow:
     * 1. Compare the requested document with the relation's document on the chosen side.
     * 2. Compare the requested node with the relation's node on that side.
     *
     * Failure cases:
     * - A relation with no target never matches a filter on the target side.
     *
     * Side effects:
     * - None: pure predicate.
     */
    const matches = (
      side: "from" | "to",
      relation: (typeof evaluation.relations)[number],
    ) =>
      (query.documentId === undefined ||
        (side === "from" ? relation.fromDocumentId : relation.toDocumentId) ===
          query.documentId) &&
      (query.nodeId === undefined ||
        (side === "from" ? relation.fromNodeId : relation.toNodeId) ===
          query.nodeId);
    return evaluation.relations
      .filter((relation) =>
        query.documentId === undefined && query.nodeId === undefined
          ? true
          : (direction !== Directions.INCOMING && matches("from", relation)) ||
            (direction !== Directions.OUTGOING && matches("to", relation)),
      )
      .map((relation) => {
        const state =
          evaluation.states.get(relation.id) ?? Effects.NOT_APPLICABLE;
        return {
          id: relation.id,
          kind: relation.kind,
          granularity: relation.granularity,
          reviewState: relation.reviewState,
          // Preserve the advisory flag from evaluation alongside the effective review state.
          changedSinceRejection: relation.changedSinceRejection,
          fromDocumentId: relation.fromDocumentId,
          fromNodeId: relation.fromNodeId,
          fromLocator: paths.get(relation.fromNodeId) ?? null,
          toDocumentId: relation.toDocumentId,
          toNodeId: relation.toNodeId,
          toLocator: relation.toNodeId
            ? (paths.get(relation.toNodeId) ?? null)
            : null,
          targetText: relation.targetText,
          evidenceText: relation.evidenceText,
          effectiveDate: relation.actingEffectiveDate
            ? relation.actingEffectiveDate.toISOString().slice(0, 10)
            : null,
          effectEligibility: state,
          conflict: state === Effects.BLOCKED_BY_MANUAL_STATUS,
        };
      });
  }

  /**
   * Business purpose: Record an administrator's decision that a derived relation is (or is not) a real legal
   * repeal, replacement or amendment, so it can later change legal effect.
   *
   * Business rules:
   * - Only a DRAFT version can be reviewed; a live or historical version never changes under active rule sets.
   * - Only AMENDS, REPEALS and REPLACES relations are reviewable; informational kinds are not.
   * - The decision is stored by the relation's match key so it survives graph rebuilds and carries to the next draft.
   * - The loose key records the relation's position so later evidence changes can surface a prior rejection.
   * - Every decision is audited in the same transaction as the decision.
   *
   * Execution flow:
   * 1. Lock the version and require DRAFT status.
   * 2. Find the relation in the version and require a reviewable kind.
   * 3. Upsert the decision with its loose key, audit it and apply the resulting effect to the draft's chunks.
   * 4. Return the refreshed relation view.
   *
   * Failure cases:
   * - Missing version or relation raise HTTP 404 (`sourceNotFound`, `relationNotFound`); a non-DRAFT version raises
   *   `versionImmutable` (409); an informational kind raises `relationNotReviewable` (422). Nothing is written.
   *
   * Side effects:
   * - Upserts one LegalDocumentRelationDecision, writes one audit event and may update chunk effect statuses and
   *   discard the derived graph, all in a single transaction.
   */
  async review(input: {
    versionId: string;
    relationId: string;
    decision: LegalRelationReviewDecision;
    actorId: string;
    correlationId: string;
  }): Promise<LegalDocumentRelationView> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>(
        Prisma.sql`SELECT id, status::text AS status FROM "LegalSourceVersion" WHERE id = ${input.versionId} FOR UPDATE`,
      );
      const version = rows[0];
      if (!version)
        throw problemException(
          LEGAL_SOURCE_ERROR_CODES.sourceNotFound,
          input.correlationId,
          {
            status: HttpStatus.NOT_FOUND,
          },
        );
      if (version.status !== LegalSourceLifecycleStatus.DRAFT)
        throw problemException(Errors.versionImmutable, input.correlationId, {
          status: HttpStatus.CONFLICT,
        });
      const relation = await tx.legalDocumentRelation.findFirst({
        where: { id: input.relationId, legalSourceVersionId: input.versionId },
        orderBy: { createdAt: "desc" },
      });
      if (!relation)
        throw problemException(Errors.relationNotFound, input.correlationId, {
          status: HttpStatus.NOT_FOUND,
        });
      if (!LEGAL_RELATION_REVIEWABLE_KINDS.has(relation.kind))
        throw problemException(
          Errors.relationNotReviewable,
          input.correlationId,
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
          },
        );
      const decision = toPrismaLegalRelationReviewState(input.decision);
      await tx.legalDocumentRelationDecision.upsert({
        where: {
          legalSourceVersionId_matchKey: {
            legalSourceVersionId: input.versionId,
            matchKey: relation.matchKey,
          },
        },
        create: {
          legalSourceVersionId: input.versionId,
          matchKey: relation.matchKey,
          // Snapshot the position for future rejection warnings while the exact key owns the decision.
          looseKey: relation.looseKey,
          decision,
          decidedBy: input.actorId,
        },
        update: {
          // Refresh the position if an exact decision was created before loose keys existed.
          looseKey: relation.looseKey,
          decision,
          decidedBy: input.actorId,
          decidedAt: new Date(),
        },
      });
      await this.audit.writeInTx(
        {
          eventType: AUDIT_EVENT_TYPES.legalSourceRelationReviewed,
          actorId: input.actorId,
          resourceType: AUDIT_RESOURCE_TYPES.legalSourceVersion,
          resourceId: input.versionId,
          decision: AUDIT_DECISIONS.allow,
          correlationId: input.correlationId,
          payload: {
            relationId: input.relationId,
            kind: relation.kind,
            decision: input.decision,
            targetText: relation.targetText,
          },
        },
        tx,
      );
      await this.effects.apply(tx, {
        legalSourceVersionId: input.versionId,
        evaluatedAt: new Date(),
      });
    }, REVIEW_TRANSACTION);
    const views = await this.list(
      input.versionId,
      { direction: Directions.BOTH },
      input.correlationId,
    );
    return views.find((view) => view.id === input.relationId)!;
  }
}
