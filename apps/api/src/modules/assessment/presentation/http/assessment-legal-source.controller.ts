import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  claimAssessmentRootRequestSchema,
} from "@lcsp/contracts/assessment-domain";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  Controller,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import type { Response } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { GetAssessmentPinnedLegalSourceChunksQuery } from "../../application/queries/get-assessment-pinned-legal-source-chunks/get-assessment-pinned-legal-source-chunks.query.js";
import type { PinnedLegalSourceOriginalResult } from "../../application/queries/get-assessment-pinned-legal-source-original/get-assessment-pinned-legal-source-original.handler.js";
import { GetAssessmentPinnedLegalSourceOriginalQuery } from "../../application/queries/get-assessment-pinned-legal-source-original/get-assessment-pinned-legal-source-original.query.js";

const idPipe = () =>
  new ZodValidationPipe(
    claimAssessmentRootRequestSchema.shape.assessmentId,
    ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    HttpStatus.UNPROCESSABLE_ENTITY,
  );

const chunksQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  locator: z.string().trim().min(1).optional(),
  // Optional full-document filter applied across provisions of the pinned document.
  search: z.string().trim().min(1).max(200).optional(),
});

/**
 * Thin CQRS transport for assessment-authorized pinned legal documents, locators, and original PDFs.
 * Delegates all ownership, version-pinning, and locator resolution to CQRS QueryHandlers via `QueryBus`.
 */
@Controller("assessments/:assessmentId/legal-sources")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.customer)
export class AssessmentLegalSourceController {
  constructor(private readonly queries: QueryBus) {}

  @Get(":documentRowId/chunks")
  async chunks(
    @Param("assessmentId", idPipe()) assessmentId: string,
    @Param("documentRowId", new ParseUUIDPipe()) documentRowId: string,
    @Query(
      new ZodValidationPipe(
        chunksQuerySchema,
        ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
        HttpStatus.UNPROCESSABLE_ENTITY,
      ),
    )
    query: z.infer<typeof chunksQuerySchema>,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.queries.execute(
        new GetAssessmentPinnedLegalSourceChunksQuery(
          assessmentId,
          documentRowId,
          req.rbacContext,
          query.page,
          query.pageSize,
          query.locator,
          req.correlationId || randomUUID(),
          query.search,
        ),
      ),
    );
  }

  @Get(":documentRowId/original")
  async original(
    @Param("assessmentId", idPipe()) assessmentId: string,
    @Param("documentRowId", new ParseUUIDPipe()) documentRowId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const original = await this.queries.execute<
      GetAssessmentPinnedLegalSourceOriginalQuery,
      PinnedLegalSourceOriginalResult
    >(
      new GetAssessmentPinnedLegalSourceOriginalQuery(
        assessmentId,
        documentRowId,
        req.rbacContext,
        req.correlationId || randomUUID(),
      ),
    );
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("ETag", `"${original.sha256}"`);
    response.setHeader("X-Content-Type-Options", "nosniff");
    return new StreamableFile(original.bytes, {
      type: original.mediaType,
      disposition: `inline; filename*=UTF-8''${encodeURIComponent(original.fileName)}`,
      length: original.bytes.length,
    });
  }
}
