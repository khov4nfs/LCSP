import { HttpStatus, Injectable } from "@nestjs/common";
import {
  ASSESSMENT_COMPARISON_ERROR_CODES,
  REVIEW_DECISIONS,
  ruleLineageEntrySchema,
  type RuleLineageEntry,
  type RuleLineageReviewRequest,
} from "@lcsp/contracts/assessment-domain";
import {
  ArtifactLifecycleState,
  AssessmentRuleLineageVerificationState as State,
  Prisma,
} from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { buildRuleLineage } from "../../domain/assessment-rule-lineage.js";
import { RuleSetRuleInputsLoader } from "../../infrastructure/persistence/rule-set-rule-inputs.loader.js";

const entryFields = {
  sourceRuleId: true,
  targetRuleId: true,
  edgeKey: true,
  groupId: true,
  relationship: true,
  verificationState: true,
  evidence: true,
} satisfies Prisma.AssessmentRuleLineageSelect;

@Injectable()
export class AssessmentRuleLineageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inputs: RuleSetRuleInputsLoader,
  ) {}

  /**
   * Business purpose: Resolve the rule lineage of an ordered pair of published rule sets.
   * Business rules:
   * - Same-version comparisons have no lineage. Concurrent derivations preserve previously reviewed edges.
   * Execution flow:
   * 1. Read existing edges.
   * 2. Derive missing edges from both sets.
   * 3. Insert once and reread.
   * Failure cases:
   * - Callers supply pinned rule sets. Invalid rule data or persistence errors abort derivation.
   * Side effects:
   * - Inserts inferred lineage only on first use of a distinct pair.
   */
  async ensure(
    sourceId: string,
    targetId: string,
  ): Promise<RuleLineageEntry[]> {
    if (sourceId === targetId) return [];
    const pair = {
      sourceRuleSetVersionId: sourceId,
      targetRuleSetVersionId: targetId,
    };
    const query = {
      where: pair,
      select: entryFields,
      orderBy: { edgeKey: "asc" },
    } as const;
    let rows = await this.prisma.assessmentRuleLineage.findMany(query);
    if (rows.length === 0) {
      const [source, target] = await Promise.all([
        this.inputs.load(sourceId),
        this.inputs.load(targetId),
      ]);
      const drafts = buildRuleLineage(source, target);
      if (drafts.length > 0) {
        await this.prisma.assessmentRuleLineage.createMany({
          skipDuplicates: true,
          data: drafts.map(({ evidence, ...edge }) => ({
            ...pair,
            ...edge,
            evidence,
          })),
        });
        rows = await this.prisma.assessmentRuleLineage.findMany(query);
      }
    }
    return rows.map((row) => ruleLineageEntrySchema.parse(row));
  }

  /**
   * Business purpose: Let administrators inspect lineage for published rule-set versions.
   * Business rules:
   * - Admin transport authorizes the caller. Building or invalid rule sets cannot seed lineage.
   * Execution flow:
   * 1. Verify both versions are published.
   * 2. Resolve their ordered lineage.
   * Failure cases:
   * - Missing or unpublished versions return a 404 comparison problem.
   * Side effects:
   * - May materialize the first lineage for a pair.
   */
  async listForPair(
    sourceId: string,
    targetId: string,
    correlationId: string,
  ): Promise<RuleLineageEntry[]> {
    const ids = [...new Set([sourceId, targetId])];
    const count = await this.prisma.complianceRuleSetVersion.count({
      where: {
        id: { in: ids },
        lifecycleState: {
          in: [
            ArtifactLifecycleState.ACTIVE,
            ArtifactLifecycleState.SUPERSEDED,
          ],
        },
      },
    });
    if (count !== ids.length) {
      throw problemException(
        ASSESSMENT_COMPARISON_ERROR_CODES.LINEAGE_REVIEW_NOT_FOUND,
        correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }
    return this.ensure(sourceId, targetId);
  }

  /**
   * Business purpose: Record an administrator's decision on one candidate edge or an entire connected group.
   * Business rules:
   * - Update only pending candidates. Grouped candidates can only be reviewed as a group.
   * Execution flow:
   * 1. Scope the write to the ordered pair and selector.
   * 2. Conditionally record the decision.
   * 3. Return reviewed edges.
   * Failure cases:
   * - Missing or already reviewed candidates return 404. Any failed write rolls back the decision.
   * Side effects:
   * - Atomically records verification state, administrator ID and review time.
   */
  async review(input: {
    targetRuleSetVersionId: string;
    request: RuleLineageReviewRequest;
    adminId: string;
    correlationId: string;
  }): Promise<RuleLineageEntry[]> {
    const { request, adminId, targetRuleSetVersionId, correlationId } = input;
    const selector = {
      sourceRuleSetVersionId: request.baseRuleSetVersionId,
      targetRuleSetVersionId,
      ...(request.groupId
        ? { groupId: request.groupId }
        : { groupId: null, edgeKey: request.edgeKey ?? "" }),
    };
    const verificationState =
      request.decision === REVIEW_DECISIONS.VERIFY
        ? State.ADMIN_VERIFIED
        : State.ADMIN_REJECTED;
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.assessmentRuleLineage.updateMany({
        where: { ...selector, verificationState: State.PENDING_ADMIN_REVIEW },
        data: {
          verificationState,
          reviewedBy: adminId,
          reviewedAt: new Date(),
        },
      });
      if (updated.count === 0) {
        throw problemException(
          ASSESSMENT_COMPARISON_ERROR_CODES.LINEAGE_REVIEW_NOT_FOUND,
          correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      }
      const rows = await tx.assessmentRuleLineage.findMany({
        where: selector,
        select: entryFields,
        orderBy: { edgeKey: "asc" },
      });
      return rows.map((row) => ruleLineageEntrySchema.parse(row));
    });
  }
}
