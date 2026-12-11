import {
  complianceRuleSetReadModelSchema,
  type ComplianceRuleSetReadModel,
} from "@lcsp/contracts/compliance-rule-set";
import { verifyClaimSources } from "../../../../compliance-rule-set/domain/claim-source-verification.js";
import { type IQueryHandler, QueryBus, QueryHandler } from "@nestjs/cqrs";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { GetComplianceRuleSetVersionQuery } from "../../../../compliance-rule-set/application/queries/get-compliance-rule-set-version/get-compliance-rule-set-version.query.js";
import { AssessmentCaseSupport } from "../../../infrastructure/persistence/assessment-case-support.service.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import { GetPinnedRuleSetQuery } from "./get-pinned-rule-set.query.js";

/** The immutable rule set version this assessment is pinned to (never "whatever is ACTIVE"). */
@QueryHandler(GetPinnedRuleSetQuery)
export class GetPinnedRuleSetHandler implements IQueryHandler<GetPinnedRuleSetQuery> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authority: AssessmentRuntimeAuthority,
    private readonly support: AssessmentCaseSupport,
    private readonly queryBus: QueryBus,
  ) {}

  /**
   * Business purpose: Read the leased Assessment's immutable Rule Set with independently verified claim sources.
   *
   * Business rules:
   * - The authorized case pins select the exact Rule Set, never the active version.
   * - Claim node reads are limited to its pinned materialization and Legal Source Version.
   * - Recompute hashes and effect status from stored source text, not model or claim assertions.
   * Execution flow:
   * 1. Authorize the lease and obtain the Rule Set pin.
   * 2. Read the pinned Rule Set and its bound source nodes and effect targets.
   * 3. Attach the compact verification receipt and validate the response contract.
   * Failure cases:
   * - Invalid lease, malformed read model or missing source nodes cannot establish verified claim authority.
   * Side effects:
   * - Read-only database queries; no new authority or persisted lifecycle change.
   */
  async execute(
    input: GetPinnedRuleSetQuery,
  ): Promise<ComplianceRuleSetReadModel> {
    const pins = await this.prisma.$transaction(async (tx) => {
      await this.authority.authorizeInTx(tx, {
        ...input,
        requireActive: false,
      });
      return this.support.loadPins(tx, input.assessmentId, input.correlationId);
    });
    const ruleSet = await this.queryBus.execute(
      new GetComplianceRuleSetVersionQuery(
        pins.ruleSetVersionId,
        input.correlationId,
      ),
    );
    const graph = ruleSet.semanticGraph;
    if (!graph) return ruleSet;
    // Read the exact committed graph, including effect targets, independently
    // of the semantic claim read model. Never read the current active source.
    const nodeIds = [
      ...new Set(
        graph.claims.flatMap((claim) => [
          ...claim.sourceNodeIds,
          ...(claim.semanticFrame?.legalEffect?.targets ?? []).map(
            (target) => target.nodeId,
          ),
        ]),
      ),
    ];
    const nodes = await this.prisma.legalDocumentNode.findMany({
      where: {
        materializationId: graph.materializationId,
        legalSourceVersionId: ruleSet.legalSourceVersionId,
        nodeId: { in: nodeIds },
      },
      select: {
        nodeId: true,
        materializationId: true,
        legalSourceVersionId: true,
        documentId: true,
        structuralPath: true,
        content: true,
        contentFingerprint: true,
        legalEffectStatus: true,
        legalStatusSourceRefs: true,
        nodeType: true,
        label: true,
        title: true,
        _count: { select: { children: true } },
        retrievalUnits: {
          select: {
            unitId: true,
            materializationId: true,
            legalSourceVersionId: true,
            legalDocumentNodeId: true,
            ordinal: true,
            contentStart: true,
            contentEnd: true,
            content: true,
            contentSha256: true,
          },
        },
      },
    });
    return complianceRuleSetReadModelSchema.parse({
      ...ruleSet,
      claimSourceVerification: verifyClaimSources(
        ruleSet.ruleSetVersionId,
        graph,
        nodes,
      ),
    });
  }
}
