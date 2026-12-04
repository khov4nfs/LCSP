import { randomUUID } from "node:crypto";

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { z } from "zod";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES as Errors,
  legalRelationListQuerySchema,
  reviewLegalRelationRequestSchema,
  type LegalRelationListQuery,
  type ReviewLegalRelationRequest,
} from "@lcsp/contracts/legal-source";

import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { LegalRelationService } from "../../application/services/legal-relation.service.js";

const validated = (schema: z.ZodTypeAny) =>
  new ZodValidationPipe(
    schema,
    Errors.requestInvalid,
    HttpStatus.UNPROCESSABLE_ENTITY,
  );

/**
 * Administration of the legal relations (repeals, amendments, implementation, legal basis) of a library
 * version. The controller only transports; every rule lives in `LegalRelationService`.
 */
@Controller("admin")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.admin)
export class LegalRelationController {
  constructor(private readonly relations: LegalRelationService) {}

  @Get("legal-source-versions/:versionId/relations")
  list(
    @Param("versionId", new ParseUUIDPipe()) versionId: string,
    @Query(validated(legalRelationListQuerySchema))
    query: LegalRelationListQuery,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.relations
      .list(versionId, query, req.correlationId || randomUUID())
      .then(resultEnvelope);
  }

  @Post("legal-source-versions/:versionId/relations/:relationId/review")
  @HttpCode(HttpStatus.OK)
  review(
    @Param("versionId", new ParseUUIDPipe()) versionId: string,
    @Param("relationId") relationId: string,
    @Body(validated(reviewLegalRelationRequestSchema))
    body: ReviewLegalRelationRequest,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.relations
      .review({
        versionId,
        relationId,
        decision: body.decision,
        actorId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
      })
      .then(resultEnvelope);
  }
}
