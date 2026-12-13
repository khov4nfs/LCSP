import { HttpStatus, Injectable } from "@nestjs/common";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  assessmentHistorySchema,
  type AssessmentHistory,
} from "@lcsp/contracts/assessment-domain";
import {
  ArtifactLifecycleState,
  AssessmentArtifactKind,
  type Prisma,
} from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { redactAssessmentPublicValue } from "../../../../platform/text/assessment-public-redaction.js";

const MAX_HISTORY_NODES = 200;
const edgeFields = {
  id: true,
  baseAssessmentId: true,
  targetAssessmentId: true,
  triggerType: true,
  createdAt: true,
} satisfies Prisma.AssessmentReassessmentSelect;

@Injectable()
export class AssessmentReassessmentHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Read an owner's entire connected reassessment history from any assessment in the chain.
   * Business rules:
   * - Every traversed edge connects two owned assessments. Only active final reports supply history digests.
   * Execution flow:
   * 1. Verify the entry assessment.
   * 2. Walk up to its root.
   * 3. Collect all descendants breadth-first.
   * 4. Read owner-scoped nodes and pins.
   * Failure cases:
   * - A foreign or missing entry returns 404. Cycles and oversized histories abort before returning incomplete history.
   * Side effects:
   * - Read-only database access.
   */
  async getHistory(input: {
    assessmentId: string;
    ownerId: string;
    correlationId: string;
  }): Promise<AssessmentHistory> {
    const { assessmentId, ownerId, correlationId } = input;
    const owned = await this.prisma.assessment.findFirst({
      where: { id: assessmentId, ownerId },
      select: { id: true },
    });
    if (!owned) {
      throw problemException(ASSESSMENT_ERROR_CODES.notFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }

    const ownership = {
      baseAssessment: { ownerId },
      targetAssessment: { ownerId },
    };
    const ancestors = new Set([assessmentId]);
    let root = assessmentId;
    while (true) {
      const parent = await this.prisma.assessmentReassessment.findFirst({
        where: { targetAssessmentId: root, ...ownership },
        select: { baseAssessmentId: true },
      });
      if (!parent) break;
      root = parent.baseAssessmentId;
      if (ancestors.has(root) || ancestors.size >= MAX_HISTORY_NODES)
        throw new Error("Invalid reassessment ancestry");
      ancestors.add(root);
    }

    const visited = new Set([root]);
    const edges: AssessmentHistory["edges"] = [];
    let frontier = [root];
    while (frontier.length) {
      const children = await this.prisma.assessmentReassessment.findMany({
        where: {
          baseAssessmentId: { in: frontier },
          targetAssessmentId: { not: null },
          ...ownership,
        },
        select: edgeFields,
        take: MAX_HISTORY_NODES,
      });
      frontier = [];
      for (const edge of children) {
        const target = edge.targetAssessmentId;
        if (!target) continue;
        if (visited.has(target) || visited.size >= MAX_HISTORY_NODES)
          throw new Error("Invalid reassessment descendants");
        visited.add(target);
        frontier.push(target);
        edges.push({
          reassessmentId: edge.id,
          baseAssessmentId: edge.baseAssessmentId,
          targetAssessmentId: target,
          triggerType: edge.triggerType,
          createdAt: edge.createdAt.toISOString(),
        });
      }
    }
    const ids = [...visited];
    const [assessments, reports] = await Promise.all([
      this.prisma.assessment.findMany({
        where: { id: { in: ids }, ownerId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, name: true, createdAt: true, lifecycleState: true },
      }),
      this.prisma.assessmentArtifact.findMany({
        where: {
          assessmentId: { in: ids },
          kind: AssessmentArtifactKind.FINAL_REPORT,
          lifecycleState: ArtifactLifecycleState.ACTIVE,
          assessmentCase: { assessment: { ownerId } },
        },
        select: {
          assessmentId: true,
          contentSha256: true,
          assessmentCase: {
            select: { ruleSet: { select: { version: true } } },
          },
        },
      }),
    ]);
    const available = new Set(assessments.map(({ id }) => id));
    if (!available.has(root) || !available.has(assessmentId)) {
      throw problemException(ASSESSMENT_ERROR_CODES.notFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    const byAssessment = new Map(
      reports.map((report) => [report.assessmentId, report]),
    );
    return assessmentHistorySchema.parse({
      rootAssessmentId: root,
      nodes: assessments.map(({ id, name, createdAt, lifecycleState }) => {
        const report = byAssessment.get(id);
        return {
          assessmentId: id,
          name: redactAssessmentPublicValue(name),
          createdAt: createdAt.toISOString(),
          lifecycleState,
          ruleSetVersion: report?.assessmentCase.ruleSet?.version ?? null,
          reportDigest: report?.contentSha256?.replace(/^sha256:/u, "") ?? null,
        };
      }),
      edges: edges
        .filter(
          (edge) =>
            available.has(edge.baseAssessmentId) &&
            available.has(edge.targetAssessmentId),
        )
        .sort(
          (left, right) =>
            left.createdAt.localeCompare(right.createdAt) ||
            left.reassessmentId.localeCompare(right.reassessmentId),
        ),
    });
  }
}
