import { Prisma } from "@prisma/client";
import {
  LEGAL_DOCUMENT_NODE_TYPES as N,
  type LegalDocumentGraph,
} from "@lcsp/contracts/legal-source";

import {
  toPrismaLegalRelationGranularity,
  toPrismaLegalRelationKind,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { structuralHash } from "../../domain/document-graph.js";
import { classifyLegalRelations } from "../../domain/legal-relation-classifier.js";
import {
  documentNumberOf,
  relationLocator,
  relationMatchKey,
} from "../../domain/legal-relation-match-key.js";

const BATCH = 1000;

/**
 * Business purpose: Store the typed relations of one freshly materialized document graph so administrators can
 * review how the library's documents repeal, amend and implement each other.
 *
 * Business rules:
 * - Relations are derived data of exactly one materialization; they are written with it and removed with it.
 * - The relation id is stable for the same citing node, kind, cited text and evidence, so it survives rebuilds.
 * - The match key carries document numbers and structural positions, never version or materialization ids.
 * - No reviewer decision or effect status is written here; those are applied on read and by explicit review.
 *
 * Execution flow:
 * 1. Classify the graph's cross-document references and citations into typed relations.
 * 2. Compute each relation's stable id and match key from document numbers and node positions.
 * 3. Insert the rows in bounded batches inside the caller's transaction.
 *
 * Failure cases:
 * - Database errors propagate and roll back the whole materialization transaction.
 *
 * Side effects:
 * - Inserts LegalDocumentRelation rows through the supplied transaction.
 */
export async function synchronizeLegalRelations(
  tx: Prisma.TransactionClient,
  input: {
    legalSourceVersionId: string;
    materializationId: string;
    graph: LegalDocumentGraph;
  },
): Promise<void> {
  const nodes = new Map(input.graph.nodes.map((node) => [node.nodeId, node]));
  const numbers = new Map(
    input.graph.nodes
      .filter((node) => node.nodeType === N.DOCUMENT)
      .map((node) => [node.documentId, documentNumberOf(node)]),
  );
  const rows = new Map<string, Prisma.LegalDocumentRelationCreateManyInput>();
  for (const relation of classifyLegalRelations(input.graph)) {
    const id = structuralHash([
      relation.fromNodeId,
      relation.kind,
      relation.referenceId ?? relation.targetText,
      relation.evidenceSha256,
    ]);
    const from = nodes.get(relation.fromNodeId);
    const to = relation.toNodeId ? nodes.get(relation.toNodeId) : undefined;
    rows.set(id, {
      id,
      materializationId: input.materializationId,
      legalSourceVersionId: input.legalSourceVersionId,
      referenceId: relation.referenceId,
      kind: toPrismaLegalRelationKind(relation.kind),
      granularity: relation.granularity
        ? toPrismaLegalRelationGranularity(relation.granularity)
        : null,
      fromNodeId: relation.fromNodeId,
      toNodeId: relation.toNodeId,
      fromDocumentId: relation.fromDocumentId,
      toDocumentId: relation.toDocumentId,
      targetText: relation.targetText,
      evidenceText: relation.evidenceText,
      evidenceSha256: relation.evidenceSha256,
      matchKey: relationMatchKey({
        kind: relation.kind,
        granularity: relation.granularity,
        fromDocumentNumber:
          numbers.get(relation.fromDocumentId) ?? relation.fromDocumentId,
        fromLocator: from ? relationLocator(from.structuralPath) : null,
        evidenceSha256: relation.evidenceSha256,
        toDocumentNumber: relation.toDocumentId
          ? (numbers.get(relation.toDocumentId) ?? relation.toDocumentId)
          : null,
        toLocator: to ? relationLocator(to.structuralPath) : null,
      }),
    });
  }
  const all = [...rows.values()];
  for (let at = 0; at < all.length; at += BATCH)
    await tx.legalDocumentRelation.createMany({
      data: all.slice(at, at + BATCH),
    });
}
