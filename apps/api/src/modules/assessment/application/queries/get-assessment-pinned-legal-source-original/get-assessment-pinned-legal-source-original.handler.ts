import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import { LEGAL_SOURCE_MANAGEMENT_ERROR_CODES } from "@lcsp/contracts/legal-source";
import { HttpStatus } from "@nestjs/common";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { LegalSourceDocumentService } from "../../../../legal-source/application/services/legal-source-document.service.js";
import { GetAssessmentPinnedLegalSourceOriginalQuery } from "./get-assessment-pinned-legal-source-original.query.js";

export interface PinnedLegalSourceOriginalResult {
  bytes: Buffer;
  mediaType: string;
  fileName: string;
  sha256: string;
}

@QueryHandler(GetAssessmentPinnedLegalSourceOriginalQuery)
export class GetAssessmentPinnedLegalSourceOriginalHandler implements IQueryHandler<GetAssessmentPinnedLegalSourceOriginalQuery> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: LegalSourceDocumentService,
  ) {}

  /**
   * Business purpose:
   * Retrieve the original pinned legal document file bytes for an authorized assessment, even after a newer legal source version becomes active.
   *
   * Business rules:
   * - Enforces owner-scoped BOLA check (`assessment.ownerId === actor.userId`).
   * - Scopes document access strictly to `AssessmentCase.ruleSetVersionId -> legalSourceVersionId`.
   *
   * Execution flow:
   * 1. Verify assessment ownership and resolve the pinned `legalSourceVersionId`.
   * 2. Verify `documentRowId` belongs to that pinned `legalSourceVersionId`.
   * 3. Read original file bytes via `LegalSourceDocumentService.readOriginal` with `activeOnly: false`.
   *
   * Failure cases:
   * - Non-owner or missing assessment/ruleSet/document/blob returns HTTP 404.
   *
   * Side effects:
   * - Read-only database query.
   */
  async execute(
    input: GetAssessmentPinnedLegalSourceOriginalQuery,
  ): Promise<PinnedLegalSourceOriginalResult> {
    const resolved = await this.prisma.$transaction(async (tx) => {
      const assessment = await tx.assessment.findUnique({
        where: { id: input.assessmentId },
        select: {
          ownerId: true,
          domainCase: { select: { ruleSetVersionId: true } },
        },
      });
      const ruleSetVersionId = assessment?.domainCase?.ruleSetVersionId;
      if (
        !assessment ||
        assessment.ownerId !== input.actor.userId ||
        !ruleSetVersionId
      ) {
        throw problemException(
          ASSESSMENT_ERROR_CODES.notFound,
          input.correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      }

      const ruleSet = await tx.complianceRuleSetVersion.findUnique({
        where: { id: ruleSetVersionId },
        select: { legalSourceVersionId: true },
      });
      if (!ruleSet) {
        throw problemException(
          ASSESSMENT_ERROR_CODES.notFound,
          input.correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      }

      const doc = await tx.legalSourceDocument.findFirst({
        where: {
          id: input.documentRowId,
          legalSourceVersionId: ruleSet.legalSourceVersionId,
        },
        select: { id: true },
      });
      if (!doc) {
        throw problemException(
          LEGAL_SOURCE_MANAGEMENT_ERROR_CODES.documentNotFound,
          input.correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      }

      return {
        documentRowId: doc.id,
        legalSourceVersionId: ruleSet.legalSourceVersionId,
      };
    });

    return this.documents.readOriginal(
      resolved.documentRowId,
      { versionId: resolved.legalSourceVersionId, activeOnly: false },
      input.correlationId,
    );
  }
}
