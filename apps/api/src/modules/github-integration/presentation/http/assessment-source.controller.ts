import { randomUUID } from "node:crypto";
import {
  Controller,
  Get,
  Header,
  HttpStatus,
  Param,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { QueryBus } from "@nestjs/cqrs";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  assessmentSourceExcerptQuerySchema,
  claimAssessmentRootRequestSchema,
  type AssessmentSourceExcerpt,
  type AssessmentSourceExcerptQuery,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_DECISIONS,
  AUDIT_EVENT_RESULTS,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { z } from "zod";

import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { ReadEvidenceSourceQuery } from "../../application/queries/read-evidence-source/read-evidence-source.query.js";

function invalidRequest<T extends z.ZodType>(schema: T) {
  return new ZodValidationPipe(
    schema,
    ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

@Controller("assessments/:assessmentId/evidence/:evidenceId/source")
@UseGuards(RbacGuard)
// Customer source code: ADMIN metadata access must not cross this boundary.
@RequireRoles(AUTH_USER_ROLES.customer)
export class AssessmentSourceController {
  constructor(
    private readonly queries: QueryBus,
    private readonly auditWriter: AuditWriterService,
  ) {}

  /**
   * Business purpose: Show the assessment owner the code behind one evidence location and record that it was read.
   * Business rules: Every read, allowed or refused, is audited with the evidence ID and never with source text; the answer is not cacheable.
   * Execution flow: 1. Validate the identifiers. 2. Read the excerpt. 3. Audit the outcome. 4. Return the envelope.
   * Failure cases: Refusals are audited as denied and rethrown unchanged.
   * Side effects: One audit event per request.
   */
  @Get()
  @Header("Cache-Control", "private, no-store")
  async getSource(
    @Param(
      "assessmentId",
      invalidRequest(claimAssessmentRootRequestSchema.shape.assessmentId),
    )
    assessmentId: string,
    @Param("evidenceId", invalidRequest(z.uuid())) evidenceId: string,
    @Query(invalidRequest(assessmentSourceExcerptQuerySchema))
    selection: AssessmentSourceExcerptQuery,
    @Req() req: AuthenticatedRequest,
  ) {
    const correlationId = req.correlationId || randomUUID();
    const audit = (allowed: boolean) =>
      this.auditWriter.write({
        eventType: "assessment.source.viewed",
        actorId: req.rbacContext.userId,
        assessmentId,
        resourceType: AUDIT_RESOURCE_TYPES.assessment,
        resourceId: assessmentId,
        decision: allowed ? AUDIT_DECISIONS.allow : AUDIT_DECISIONS.deny,
        correlationId,
        result: allowed
          ? AUDIT_EVENT_RESULTS.success
          : AUDIT_EVENT_RESULTS.denied,
        payload: { evidenceId },
      });
    let excerpt: AssessmentSourceExcerpt;
    try {
      excerpt = await this.queries.execute<
        ReadEvidenceSourceQuery,
        AssessmentSourceExcerpt
      >(
        new ReadEvidenceSourceQuery(
          assessmentId,
          evidenceId,
          selection,
          req.rbacContext.userId,
          correlationId,
        ),
      );
    } catch (error) {
      await audit(false);
      throw error;
    }
    await audit(true);
    return resultEnvelope(excerpt);
  }
}
