import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  assessmentPinnedLegalSourceChunksResponseSchema,
  type AssessmentPinnedLegalSourceChunksResponse,
} from "@lcsp/contracts/assessment-domain";
import { LEGAL_SOURCE_MANAGEMENT_ERROR_CODES } from "@lcsp/contracts/legal-source";
import { HttpStatus } from "@nestjs/common";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { LegalSourceDocumentService } from "../../../../legal-source/application/services/legal-source-document.service.js";
import { GetAssessmentPinnedLegalSourceChunksQuery } from "./get-assessment-pinned-legal-source-chunks.query.js";

@QueryHandler(GetAssessmentPinnedLegalSourceChunksQuery)
export class GetAssessmentPinnedLegalSourceChunksHandler implements IQueryHandler<GetAssessmentPinnedLegalSourceChunksQuery> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: LegalSourceDocumentService,
  ) {}

  /**
   * Business purpose:
   * Return paginated chunks for a legal document pinned to the caller's assessment, jumping to the page containing `locator` when requested.
   *
   * Business rules:
   * - Enforces owner-scoped BOLA check (`assessment.ownerId === actor.userId`).
   * - Scopes document lookup strictly to `AssessmentCase.ruleSetVersionId -> legalSourceVersionId`, allowing historical assessments to read their pinned version after v2 activation.
   * - Labels the source with the document title; there is no separate legal source parent name, so the pinned version label travels in `version`.
   *
   * Execution flow:
   * 1. Verify assessment ownership and resolve the pinned `legalSourceVersionId`.
   * 2. Verify the requested `documentRowId` belongs to that pinned `legalSourceVersionId`.
   * 3. If `locator` is provided (and `search` is absent), compute the 1-based page containing that exact locator.
   * 4. Load chunks with `activeOnly: false` (forwarding `search` when present) and validate the response contract.
   *
   * Failure cases:
   * - Non-owner or missing assessment/ruleSet/document returns HTTP 404.
   *
   * Side effects:
   * - Read-only database query.
   */
  async execute(
    input: GetAssessmentPinnedLegalSourceChunksQuery,
  ): Promise<AssessmentPinnedLegalSourceChunksResponse> {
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

      const [versionMeta, doc] = await Promise.all([
        tx.legalSourceVersion.findUnique({
          where: { id: ruleSet.legalSourceVersionId },
          select: { version: true },
        }),
        tx.legalSourceDocument.findFirst({
          where: {
            id: input.documentRowId,
            legalSourceVersionId: ruleSet.legalSourceVersionId,
          },
          select: {
            id: true,
            documentId: true,
            title: true,
            sourceUrl: true,
            sourceEffectStatus: true,
            effectiveDate: true,
            originalFileName: true,
            blobSha256: true,
            _count: { select: { chunks: true } },
          },
        }),
      ]);
      if (!versionMeta || !doc) {
        throw problemException(
          LEGAL_SOURCE_MANAGEMENT_ERROR_CODES.documentNotFound,
          input.correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      }

      let resolvedPage = input.page;
      let matchedLocator: string | null = null;
      // Why: Skip locator page-jumping while an explicit search filter is active so search results
      // paginate cleanly from page 1 instead of being overridden by the deep-linked locator.
      if (input.locator && !input.search) {
        const orderedLocators = await tx.legalDocumentChunk.findMany({
          where: { legalSourceDocumentId: doc.id },
          orderBy: [{ pageStart: "asc" }, { id: "asc" }],
          select: { locator: true },
        });
        const idx = orderedLocators.findIndex(
          (c) => c.locator === input.locator,
        );
        if (idx >= 0) {
          resolvedPage = Math.floor(idx / input.pageSize) + 1;
          matchedLocator = input.locator;
        }
      }

      return {
        legalSourceVersionId: ruleSet.legalSourceVersionId,
        versionMeta,
        doc,
        resolvedPage,
        matchedLocator,
      };
    });

    const chunks = await this.documents.listChunks({
      documentRowId: resolved.doc.id,
      versionId: resolved.legalSourceVersionId,
      activeOnly: false,
      query: {
        page: resolved.resolvedPage,
        pageSize: input.pageSize,
        ...(input.search ? { search: input.search } : {}),
      },
      correlationId: input.correlationId,
    });

    return assessmentPinnedLegalSourceChunksResponseSchema.parse({
      assessmentId: input.assessmentId,
      legalSourceVersionId: resolved.legalSourceVersionId,
      sourceName: resolved.doc.title,
      version: resolved.versionMeta.version,
      document: {
        id: resolved.doc.id,
        documentId: resolved.doc.documentId,
        title: resolved.doc.title,
        sourceUrl: resolved.doc.sourceUrl ?? null,
        sourceEffectStatus: resolved.doc.sourceEffectStatus ?? null,
        effectiveDate: resolved.doc.effectiveDate
          ? resolved.doc.effectiveDate.toISOString().slice(0, 10)
          : null,
        chunkCount: resolved.doc._count.chunks,
        hasOriginal: Boolean(
          resolved.doc.blobSha256 || resolved.doc.originalFileName,
        ),
      },
      chunks,
      matchedLocator: resolved.matchedLocator,
    });
  }
}
