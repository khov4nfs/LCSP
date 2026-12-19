import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  reassessmentContextCandidateViewSchema,
  reassessmentLineageEntrySchema,
  type ReassessmentContextCandidateView,
  type ReassessmentLineageEntry,
} from "@lcsp/contracts/assessment-domain";
import { HttpStatus, Injectable } from "@nestjs/common";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";

const LINEAGE_SELECT = {
  id: true,
  baseAssessmentId: true,
  targetAssessmentId: true,
  status: true,
  triggerType: true,
  baseRuleSetVersionId: true,
  targetRuleSetVersionId: true,
  historicalLegalBasis: true,
  deferAudit: true,
  legalEvaluationDate: true,
  createdAt: true,
  repositories: {
    orderBy: { ordinal: "asc" as const },
    select: {
      repositoryKey: true,
      selectorType: true,
      previousCommit: true,
      targetCommit: true,
      changed: true,
    },
  },
};

/** Owner-scoped, read-only view of how assessments were derived from one another. */
@Injectable()
export class ReassessmentLineageService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Let the owner see every reassessment started from one of their assessments, so a
   * history that branches is visible and each new report can be traced to its origin.
   * Business rules:
   * - Only the owner of the base assessment sees its children; anyone else gets "not found".
   * Execution flow:
   * 1. Verify ownership of the base. 2. List its lineage rows newest first with their repository pin maps.
   * Failure cases:
   * - ASSESSMENT_NOT_FOUND (404) for a missing or foreign assessment.
   * Side effects:
   * - Reads lineage rows only; nothing is written.
   */
  async listChildren(
    baseAssessmentId: string,
    ownerId: string,
    correlationId: string,
  ): Promise<ReassessmentLineageEntry[]> {
    await this.requireOwned(baseAssessmentId, ownerId, correlationId);
    const rows = await this.prisma.assessmentReassessment.findMany({
      where: { baseAssessmentId },
      orderBy: { createdAt: "desc" },
      select: LINEAGE_SELECT,
    });
    return rows.map(toEntry);
  }

  /**
   * Business purpose: Tell a report reader which assessment, Rule Set and commits a reassessment came from,
   * and whether it used a historical legal basis that does not describe today's compliance position.
   * Business rules:
   * - Only the owner of the target assessment can read its origin; an assessment that is not a reassessment has none.
   * Execution flow:
   * 1. Verify ownership of the target. 2. Read its single lineage row, if any.
   * Failure cases:
   * - ASSESSMENT_NOT_FOUND (404) for a missing or foreign assessment; null when there is no origin.
   * Side effects:
   * - Reads lineage rows only; nothing is written.
   */
  async getOrigin(
    targetAssessmentId: string,
    ownerId: string,
    correlationId: string,
  ): Promise<ReassessmentLineageEntry | null> {
    await this.requireOwned(targetAssessmentId, ownerId, correlationId);
    const row = await this.prisma.assessmentReassessment.findUnique({
      where: { targetAssessmentId },
      select: LINEAGE_SELECT,
    });
    return row ? toEntry(row) : null;
  }

  /**
   * Business purpose: Show the customer which earlier business answers they chose to re-confirm in this
   * reassessment, so the interview can pre-fill them for review instead of asking from scratch.
   * Business rules:
   * - Only the owner of the target assessment sees them; they are hints and never accepted facts.
   * - A reassessment that collected facts again has none.
   * Execution flow:
   * 1. Verify ownership of the target assessment.
   * 2. Read its re-confirmation hints in creation order and validate each against the shared schema.
   * Failure cases:
   * - ASSESSMENT_NOT_FOUND (404) for a missing or foreign assessment.
   * Side effects:
   * - Reads hint rows only; nothing is written.
   */
  async listContextCandidates(
    targetAssessmentId: string,
    ownerId: string,
    correlationId: string,
  ): Promise<ReassessmentContextCandidateView[]> {
    await this.requireOwned(targetAssessmentId, ownerId, correlationId);
    const rows =
      await this.prisma.assessmentReassessmentContextCandidate.findMany({
        where: { targetAssessmentId },
        orderBy: [{ createdAt: "asc" }, { candidateId: "asc" }],
        select: {
          candidateId: true,
          baseFactId: true,
          kind: true,
          statement: true,
          useCaseId: true,
          question: true,
        },
      });
    return rows.map((row) => reassessmentContextCandidateViewSchema.parse(row));
  }

  /**
   * Business purpose: Make every lineage read prove the caller owns the assessment, so lineage never leaks across tenants.
   * Business rules:
   * - A missing assessment and someone else's assessment are indistinguishable to the caller.
   * Execution flow:
   * 1. Look up the assessment by id and owner id.
   * Failure cases:
   * - ASSESSMENT_NOT_FOUND (404) when no owned assessment matches.
   * Side effects:
   * - Reads one assessment row; nothing is written.
   */
  private async requireOwned(
    assessmentId: string,
    ownerId: string,
    correlationId: string,
  ): Promise<void> {
    const found = await this.prisma.assessment.findFirst({
      where: { id: assessmentId, ownerId },
      select: { id: true },
    });
    if (!found) {
      throw problemException(ASSESSMENT_ERROR_CODES.notFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
  }
}

/**
 * Business purpose: Convert a stored lineage row into the validated customer-facing lineage entry.
 * Business rules:
 * - Dates are exposed as ISO values (the legal evaluation date as a plain day) and the schema rejects malformed rows.
 * Execution flow:
 * 1. Format the dates, copy the pin map and parse the result with the shared lineage schema.
 * Failure cases:
 * - A malformed persisted row fails schema validation and rejects the request.
 * Side effects:
 * - Pure mapping with no persistence.
 */
function toEntry(row: {
  id: string;
  baseAssessmentId: string;
  targetAssessmentId: string | null;
  status: string;
  triggerType: string;
  baseRuleSetVersionId: string;
  targetRuleSetVersionId: string;
  historicalLegalBasis: boolean;
  deferAudit?: boolean;
  legalEvaluationDate: Date;
  createdAt: Date;
  repositories: Array<{
    repositoryKey: string;
    selectorType: string;
    previousCommit: string;
    targetCommit: string;
    changed: boolean;
  }>;
}): ReassessmentLineageEntry {
  return reassessmentLineageEntrySchema.parse({
    reassessmentId: row.id,
    baseAssessmentId: row.baseAssessmentId,
    targetAssessmentId: row.targetAssessmentId,
    status: row.status,
    triggerType: row.triggerType,
    baseRuleSetVersionId: row.baseRuleSetVersionId,
    targetRuleSetVersionId: row.targetRuleSetVersionId,
    historicalLegalBasis: row.historicalLegalBasis,
    deferAudit: row.deferAudit ?? false,
    legalEvaluationDate: row.legalEvaluationDate.toISOString().slice(0, 10),
    createdAt: row.createdAt.toISOString(),
    repositories: row.repositories,
  });
}
