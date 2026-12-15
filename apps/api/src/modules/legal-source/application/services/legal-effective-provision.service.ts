import {
  LEGAL_EFFECTIVE_PROVISION_ISSUES,
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
  type LegalEffectiveProvisionIssue,
} from "@lcsp/contracts/legal-source";
import { Injectable } from "@nestjs/common";
import { LegalDocumentNodeType, type Prisma } from "@prisma/client";

import { buildAmendmentOperations } from "../../domain/amendment-operation-extractor.js";
import {
  resolveEffectiveProvisions,
  type EffectiveProvisionResolution,
} from "../../domain/effective-provision-resolver.js";
import type { RelationEffectPlan } from "../../domain/legal-relation-effects.js";
import {
  LegalRelationEffectsService,
  type EvaluatedRelation,
} from "./legal-relation-effects.service.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";

type Db = Prisma.TransactionClient | PrismaService;
type EffectiveProvisionInput = {
  legalSourceVersionId: string;
  materializationId: string;
  evaluatedAt: Date;
};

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
    input: EffectiveProvisionInput,
  ): Promise<EffectiveProvisionResolution> {
    // Use the same projection for wording-only callers and callers that also compare legal dependencies.
    return (await this.resolveWithRelations(db, input)).resolution;
  }

  /**
   * Business purpose: Read effective wording and relation review states together for comparison of legal dependencies.
   * Business rules:
   * - Wording, relation review states and chunk effect planning use the same materialization and evaluation date.
   * - A proposed amendment with a resolved target requires review even when its operation cannot be extracted.
   * - An active confirmed amendment with an unresolved wording operation blocks reliance on the cited target.
   * Execution flow:
   * 1. Evaluate relations.
   * 2. Read source nodes.
   * 3. Apply supported wording effects and return the evaluated relations.
   * Failure cases:
   * - Database errors propagate. Unsafe amendments remain issues in the resolution for downstream review.
   * Side effects:
   * - Read-only database queries and derived wording in memory.
   */
  async resolveWithRelations(
    db: Db,
    input: EffectiveProvisionInput,
  ): Promise<{
    resolution: EffectiveProvisionResolution;
    relations: EvaluatedRelation[];
    effectPlan: RelationEffectPlan;
  }> {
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
    const operations = buildAmendmentOperations(relations, documentNodeIds);
    const resolution = resolveEffectiveProvisions(
      nodes
        .filter((node) => !documentNodeIds.has(node.nodeId))
        .map((node) => ({
          nodeId: node.nodeId,
          documentId: node.documentId,
          parentNodeId: node.parentNodeId,
          content: node.content,
        })),
      operations,
      input.evaluatedAt,
    );
    // Extraction limits what can rewrite wording. A pending or active unsupported AMENDS can still affect its target.
    // Whole-document repeal and replacement use the status projection instead of these wording issues.
    const extractedIds = new Set(
      operations.map(({ relationId }) => relationId),
    );
    for (const relation of relations) {
      if (
        relation.kind !== LEGAL_RELATION_KINDS.AMENDS ||
        relation.reviewState === LEGAL_RELATION_REVIEW_STATES.REJECTED ||
        !relation.toNodeId ||
        extractedIds.has(relation.id)
      ) {
        continue;
      }
      let issue: LegalEffectiveProvisionIssue =
        LEGAL_EFFECTIVE_PROVISION_ISSUES.NOT_CONFIRMED;
      if (relation.reviewState === LEGAL_RELATION_REVIEW_STATES.CONFIRMED) {
        // Only a known future commencement is harmless; an unknown one cannot be proven out of force.
        const proven =
          relation.actingEffectiveDate !== null &&
          relation.actingEffectiveDate > input.evaluatedAt;
        issue = proven
          ? LEGAL_EFFECTIVE_PROVISION_ISSUES.NOT_YET_EFFECTIVE
          : LEGAL_EFFECTIVE_PROVISION_ISSUES.INVALID_OPERATION;
      }
      resolution.issues.push({
        relationId: relation.id,
        targetNodeId: relation.toNodeId,
        issue,
      });
    }
    return { resolution, relations, effectPlan: evaluation.plan };
  }
}
