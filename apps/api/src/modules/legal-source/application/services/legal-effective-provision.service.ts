import { Injectable } from "@nestjs/common";
import { LegalDocumentNodeType, type Prisma } from "@prisma/client";

import { buildAmendmentOperations } from "../../domain/amendment-operation-extractor.js";
import {
  resolveEffectiveProvisions,
  type EffectiveProvisionResolution,
} from "../../domain/effective-provision-resolver.js";
import {
  LegalRelationEffectsService,
  type EvaluatedRelation,
} from "./legal-relation-effects.service.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";

type Db = Prisma.TransactionClient | PrismaService;

/** Derives the wording of provisions after confirmed amendments, without ever changing the stored legal text. */
@Injectable()
export class LegalEffectiveProvisionService {
  constructor(private readonly effects: LegalRelationEffectsService) {}

  /**
   * Business purpose: Give assessment the wording a provision has once confirmed amendments are applied, while the
   * pinned original text and its locator stay exactly as published.
   *
   * Business rules:
   * - Only amendments an administrator confirmed and whose amending document is in force at the evaluation moment
   *   change wording; auto-suggested amendments are listed as issues, never applied.
   * - The result is derived data for assessment, not an official consolidated text, and is never persisted.
   * - Every changed provision lists the amending relations it came from.
   *
   * Execution flow:
   * 1. Evaluate the version's relations (review decisions and acting effective dates).
   * 2. Load the provisions of the materialization and read each relation's wording change from its evidence.
   * 3. Run the pure resolver at the evaluation moment and return changed provisions and unapplied amendments.
   *
   * Failure cases:
   * - Database errors propagate; amendments that cannot be applied safely are reported as issues, not thrown.
   *
   * Side effects:
   * - None: read-only queries and in-memory resolution.
   */
  async resolve(
    db: Db,
    input: {
      legalSourceVersionId: string;
      materializationId: string;
      evaluatedAt: Date;
    },
  ): Promise<EffectiveProvisionResolution> {
    const evaluation = await this.effects.evaluate(db, input);
    const nodes = await db.legalDocumentNode.findMany({
      where: { materializationId: input.materializationId },
      select: {
        nodeId: true,
        documentId: true,
        parentNodeId: true,
        nodeType: true,
        content: true,
      },
    });
    const documentNodeIds = new Set(
      nodes
        .filter((node) => node.nodeType === LegalDocumentNodeType.DOCUMENT)
        .map((node) => node.nodeId),
    );
    const relations: EvaluatedRelation[] = evaluation.relations;
    return resolveEffectiveProvisions(
      nodes
        .filter((node) => !documentNodeIds.has(node.nodeId))
        .map((node) => ({
          nodeId: node.nodeId,
          documentId: node.documentId,
          parentNodeId: node.parentNodeId,
          content: node.content,
        })),
      buildAmendmentOperations(relations, documentNodeIds),
      input.evaluatedAt,
    );
  }
}
