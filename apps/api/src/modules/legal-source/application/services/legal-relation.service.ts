import { HttpStatus, Injectable } from "@nestjs/common";
import { LegalSourceLifecycleStatus, Prisma } from "@prisma/client";
import {
  AUDIT_DECISIONS,
  AUDIT_EVENT_TYPES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import {
  LEGAL_DOCUMENT_NODE_TYPES as Nodes,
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
import { resolveRequiredInstrumentLabel } from "../../domain/document-graph.js";
import { relationLocator } from "../../domain/legal-relation-match-key.js";
import { composeProvisionText } from "../../domain/relation-provision-text.js";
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
   * - An unresolved provision can display its named external instrument from the graph's source context.
   * - A relation targeting an Article shows the entire article in ordinal order. Citing articles retain their existing context.
   *
   * Execution flow:
   * 1. Confirm the version exists and obtain its current materialization.
   * 2. Evaluate relations and their effect states: now for a DRAFT, the activation moment for a sealed version.
   * 3. Project matching relations with full destination articles, locators and review warnings. Resolve missing target labels from their exact source references.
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
    const destinationIds = new Set(
      evaluation.relations.map((relation) => relation.toNodeId),
    );
    const allNodeRows = new Map<
      string,
      {
        nodeId: string;
        documentId: string;
        parentNodeId: string | null;
        nodeType: string;
        structuralPath: string;
        label: string;
        title: string;
        content: string;
      }
    >();
    let pendingNodeIds = nodeIds;
    // Walk through the document root as well as the provision ancestors so named
    // targets can use instrument declarations from the source document's preamble.
    for (let depth = 0; depth < 6 && pendingNodeIds.length > 0; depth += 1) {
      const batch = await this.prisma.legalDocumentNode.findMany({
        where: { materializationId, nodeId: { in: pendingNodeIds } },
        select: {
          nodeId: true,
          documentId: true,
          parentNodeId: true,
          nodeType: true,
          structuralPath: true,
          label: true,
          title: true,
          content: true,
        },
      });
      const nextIds: string[] = [];
      for (const row of batch) {
        allNodeRows.set(row.nodeId, row);
        if (row.parentNodeId && !allNodeRows.has(row.parentNodeId)) {
          nextIds.push(row.parentNodeId);
        }
      }
      pendingNodeIds = [...new Set(nextIds)];
    }
    // Article and clause nodes store their heading or lead-in separately from
    // their children. Expand destination articles and existing clause previews.
    const provisionIds = nodeIds.filter((id) => {
      const type = allNodeRows.get(id)?.nodeType.toUpperCase();
      return (
        type === Nodes.CLAUSE ||
        (type === Nodes.ARTICLE && destinationIds.has(id))
      );
    });
    const provisionTree = new Map<
      string,
      {
        nodeId: string;
        parentNodeId: string | null;
        ordinal: number;
        content: string;
      }
    >(
      provisionIds.flatMap((id) => {
        const row = allNodeRows.get(id);
        return row
          ? [
              [
                id,
                {
                  nodeId: id,
                  parentNodeId: null,
                  ordinal: 0,
                  content: row.content,
                },
              ],
            ]
          : [];
      }),
    );
    let pendingParents = provisionIds;
    const visitedParents = new Set(provisionIds);
    for (let depth = 0; depth < 6 && pendingParents.length > 0; depth += 1) {
      const children = await this.prisma.legalDocumentNode.findMany({
        where: {
          materializationId,
          legalSourceVersionId: versionId,
          parentNodeId: { in: pendingParents },
        },
        select: {
          nodeId: true,
          parentNodeId: true,
          ordinal: true,
          content: true,
        },
      });
      pendingParents = [];
      for (const child of children) {
        // A clause can be a relation target and an article's child. Keep its
        // real parent and ordinal, and fetch its own children only once.
        provisionTree.set(child.nodeId, child);
        if (visitedParents.has(child.nodeId)) continue;
        visitedParents.add(child.nodeId);
        pendingParents.push(child.nodeId);
      }
    }
    const provisionRows = [...provisionTree.values()];
    const wholeTexts = new Map(
      provisionIds.map((id) => [id, composeProvisionText(id, provisionRows)]),
    );
    const nodes = new Map(
      nodeIds
        .map((id) => allNodeRows.get(id))
        .filter((node): node is NonNullable<typeof node> => Boolean(node))
        .map((node) => [
          node.nodeId,
          {
            locator: relationLocator(node.structuralPath),
            title: [node.label, node.title]
              .map((part) => part.trim())
              .filter((part, index, all) => part && all.indexOf(part) === index)
              .join(" — "),
            content:
              ((node.nodeType.toUpperCase() === Nodes.CLAUSE
                ? wholeTexts.get(node.nodeId)
                : undefined) ??
                node.content.trim()) ||
              null,
            hierarchy: buildRelationNodeHierarchy(
              node.nodeId,
              allNodeRows,
              wholeTexts.get(node.nodeId),
            ),
          },
        ]),
    );
    const documentIds = [
      ...new Set(
        evaluation.relations.flatMap((r) => [
          r.fromDocumentId,
          ...(r.toDocumentId ? [r.toDocumentId] : []),
        ]),
      ),
    ];
    const documents = new Map(
      (
        await this.prisma.legalSourceDocument.findMany({
          where: {
            legalSourceVersionId: versionId,
            documentId: { in: documentIds },
          },
          select: { documentId: true, title: true },
        })
      ).map((doc) => [doc.documentId, doc.title]),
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
    const matchingRelations = evaluation.relations.filter((relation) =>
      query.documentId === undefined && query.nodeId === undefined
        ? true
        : (direction !== Directions.INCOMING && matches("from", relation)) ||
          (direction !== Directions.OUTGOING && matches("to", relation)),
    );
    // Batch the exact source spans of unresolved rows in the requested version's graph.
    // The normalized card text lacks the original offsets needed by the graph resolver.
    const unresolvedReferenceIds = [
      ...new Set(
        matchingRelations.flatMap((relation) =>
          !relation.toDocumentId && relation.referenceId
            ? [relation.referenceId]
            : [],
        ),
      ),
    ];
    const unresolvedReferences = unresolvedReferenceIds.length
      ? await this.prisma.legalDocumentReference.findMany({
          where: {
            legalSourceVersionId: versionId,
            materializationId,
            referenceId: { in: unresolvedReferenceIds },
          },
          select: {
            referenceId: true,
            fromNodeId: true,
            charStart: true,
            text: true,
          },
        })
      : [];
    const referenceById = new Map(
      unresolvedReferences.map((reference) => [
        reference.referenceId,
        reference,
      ]),
    );

    return matchingRelations.map((relation) => {
      const state =
        evaluation.states.get(relation.id) ?? Effects.NOT_APPLICABLE;
      const fromNode = nodes.get(relation.fromNodeId);
      const toNode = relation.toNodeId
        ? nodes.get(relation.toNodeId)
        : undefined;
      const reference = relation.referenceId
        ? referenceById.get(relation.referenceId)
        : undefined;
      // Reuse the graph's external-instrument decision, including ancestor lead-ins.
      // A label alone leaves the destination and its effect eligibility unresolved.
      const namedTarget =
        reference?.fromNodeId === relation.fromNodeId
          ? resolveRequiredInstrumentLabel({ ...reference, nodes: allNodeRows })
          : undefined;
      const resolvedToDocumentTitle = relation.toDocumentId
        ? (documents.get(relation.toDocumentId) ?? null)
        : (namedTarget ??
          extractReferencedDocumentTitle(
            fromNode?.content,
            fromNode?.title,
            relation.evidenceText,
          ));
      return {
        id: relation.id,
        kind: relation.kind,
        granularity: relation.granularity,
        reviewState: relation.reviewState,
        // Preserve the advisory flag from evaluation alongside the effective review state.
        changedSinceRejection: relation.changedSinceRejection,
        fromDocumentId: relation.fromDocumentId,
        fromDocumentTitle: documents.get(relation.fromDocumentId) ?? null,
        fromNodeId: relation.fromNodeId,
        fromLocator: fromNode?.locator ?? null,
        fromTitle: fromNode?.title ?? null,
        fromContent: fromNode?.content ?? null,
        fromHierarchy: fromNode?.hierarchy ?? null,
        toDocumentId: relation.toDocumentId,
        toDocumentTitle: resolvedToDocumentTitle,
        toNodeId: relation.toNodeId,
        toLocator: toNode?.locator ?? null,
        toTitle: toNode?.title ?? null,
        toContent: toNode?.content ?? null,
        // Only a destination at article level receives a full article excerpt.
        toHierarchy:
          toNode?.hierarchy &&
          relation.toNodeId &&
          allNodeRows.get(relation.toNodeId)?.nodeType.toUpperCase() ===
            Nodes.ARTICLE
            ? {
                ...toNode.hierarchy,
                articleText: wholeTexts.get(relation.toNodeId) || undefined,
              }
            : (toNode?.hierarchy ?? null),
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

/**
 * Business purpose: Extract the name/number of an external legal instrument referenced in a provision when no library document matched.
 *
 * Business rules:
 * - Matches standard Vietnamese legal instrument phrases introduced after "của" or "theo" without fabricating titles.
 *
 * Execution flow:
 * 1. Inspect source node content, source node title, and relation evidence text in order.
 * 2. Return the first matched instrument title or null.
 *
 * Failure cases:
 * - Returns null when no explicit instrument reference appears.
 *
 * Side effects:
 * - Pure regex extraction without I/O.
 */
function extractReferencedDocumentTitle(
  fromContent?: string | null,
  fromTitle?: string | null,
  evidenceText?: string | null,
): string | null {
  const candidates = [fromContent, fromTitle, evidenceText].filter(
    (value): value is string => Boolean(value && value.trim()),
  );
  const pattern =
    /(?:của|theo|với)\s+((?:Bộ luật|Luật|Nghị định|Thông tư|Quyết định|Nghị quyết|Pháp lệnh|Chỉ thị)\s+[^.\n,;]{3,140})/iu;
  for (const text of candidates) {
    const normalized = text.replace(/\s+/gu, " ").trim();
    const match = pattern.exec(normalized);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return null;
}

/**
 * Business purpose: Assemble Chương / Điều / Khoản / Điểm metadata along a node's ancestor chain.
 *
 * Business rules:
 * - Walks parentNodeId up to 5 hops to avoid cycles and collects non-empty node labels/text per level.
 *
 * Execution flow:
 * 1. Traverse from leaf nodeId to root via parentNodeId.
 * 2. Map CHAPTER, ARTICLE, CLAUSE, and POINT nodes into their formatted display strings.
 *
 * Failure cases:
 * - Missing ancestors leave those hierarchy levels undefined.
 *
 * Side effects:
 * - Pure in-memory lookup.
 */
function buildRelationNodeHierarchy(
  nodeId: string,
  nodes: Map<
    string,
    {
      nodeId: string;
      parentNodeId: string | null;
      nodeType: string;
      label: string;
      title: string;
      content: string;
    }
  >,
  targetText?: string,
): {
  chapter?: string;
  article?: string;
  clause?: string;
  point?: string;
} | null {
  const result: {
    chapter?: string;
    article?: string;
    clause?: string;
    point?: string;
  } = {};
  let current = nodes.get(nodeId);
  for (let hop = 0; hop < 6 && current; hop += 1) {
    const type = current.nodeType.toUpperCase();
    const normalizedContent = current.content.replace(/\s+/gu, " ").trim();
    const label = current.label.trim();
    const title = current.title.trim();
    if (type === "CHAPTER" && !result.chapter) {
      result.chapter =
        normalizedContent || (label ? `Chương ${label}` : undefined);
    } else if (type === "ARTICLE" && !result.article) {
      result.article =
        title && label
          ? `Điều ${label}. ${title}`
          : normalizedContent || (label ? `Điều ${label}` : undefined);
    } else if (type === "CLAUSE" && !result.clause) {
      // The targeted clause itself carries its nested points; an ancestor clause shows its lead-in only.
      result.clause =
        (current.nodeId === nodeId ? targetText : undefined) ||
        current.content.trim() ||
        (label ? `Khoản ${label}` : undefined);
    } else if (type === "POINT" && !result.point) {
      result.point =
        current.content.trim() || (label ? `Điểm ${label}` : undefined);
    }
    current = current.parentNodeId
      ? nodes.get(current.parentNodeId)
      : undefined;
  }
  return Object.keys(result).length > 0 ? result : null;
}
