import { randomUUID } from "node:crypto";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  ruleAuditExportRequestSchema,
  ruleAuditRetryRequestSchema,
  submitRuleAuditSchema,
} from "@lcsp/contracts/assessment-domain";
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { AssessmentRuleAuditService } from "../../application/services/assessment-rule-audit.service.js";

const pipe = (schema: z.ZodType) =>
  new ZodValidationPipe(
    schema,
    ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    422,
  );
const pageSchema = z.strictObject({
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  // The workspace can request canonical content while authored text is pending.
});

/** Owner-scoped transport for frozen customer rule audits; all business authority stays in the assessment service. */
@Controller("assessments/:assessmentId")
@UseGuards(RbacGuard)
export class AssessmentRuleAuditController {
  constructor(private readonly audits: AssessmentRuleAuditService) {}

  /**
   * Business purpose: Present the owner’s pinned catalog for review and selection.
   * Business rules: The customer reads the canonical pinned rule text.
   * Execution flow: 1. Validate pagination and read the requested page through the catalog service.
   * Failure cases: Ownership, validation and pin failures propagate.
   * Side effects: Reads the catalog without modifying rule versions or audit state.
   */
  @Get("rules")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async catalog(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Query(pipe(pageSchema)) page: z.infer<typeof pageSchema>,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.audits.catalog(
        assessmentId,
        req.rbacContext.userId,
        req.correlationId || randomUUID(),
        page.offset,
        page.limit,
      ),
    );
  }

  @Post("rule-audits")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async submit(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Body(pipe(submitRuleAuditSchema))
    body: z.infer<typeof submitRuleAuditSchema>,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.audits.submit(
        assessmentId,
        req.rbacContext.userId,
        req.correlationId || randomUUID(),
        body,
      ),
    );
  }

  @Get("rule-audits/:requestId")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async request(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Param("requestId", pipe(z.uuid())) requestId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.audits.request(
        assessmentId,
        req.rbacContext.userId,
        req.correlationId || randomUUID(),
        requestId,
      ),
    );
  }

  @Post("rule-audits/:requestId/retry")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async retry(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Param("requestId", pipe(z.uuid())) requestId: string,
    @Body(pipe(ruleAuditRetryRequestSchema))
    body: z.infer<typeof ruleAuditRetryRequestSchema>,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.audits.retry(
        assessmentId,
        req.rbacContext.userId,
        req.correlationId || randomUUID(),
        requestId,
        body.idempotencyKey,
      ),
    );
  }

  @Post("rule-audits/:requestId/exports")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async export(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Param("requestId", pipe(z.uuid())) requestId: string,
    @Body(pipe(ruleAuditExportRequestSchema))
    body: z.infer<typeof ruleAuditExportRequestSchema>,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.audits.createExport(
        assessmentId,
        req.rbacContext.userId,
        req.correlationId || randomUUID(),
        requestId,
        body.idempotencyKey,
      ),
    );
  }

  /**
   * Business purpose: Download the owner's privacy-safe selected audit export.
   * Business rules:
   * - The service verifies ownership, original integrity and durable audit before releasing bytes.
   * Execution flow:
   * 1. Load the redacted export. 2. Set export and original hash headers. 3. Stream JSON bytes.
   * Failure cases:
   * - Service access, integrity and audit failures propagate through the standard problem filter.
   * Side effects:
   * - Sends the authorized download with a receipt describing the original stored export.
   */
  @Get("rule-audits/:requestId/exports/:exportId/download")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async download(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Param("requestId", pipe(z.uuid())) requestId: string,
    @Param("exportId", pipe(z.uuid())) exportId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.audits.downloadExport(
      assessmentId,
      req.rbacContext.userId,
      req.correlationId || randomUUID(),
      requestId,
      exportId,
    );
    response.setHeader("ETag", `"${result.contentSha256}"`);
    // ETag covers exported bytes; this separate header retains original evidence authority.
    response.setHeader(
      "X-LCSP-Source-Artifact-SHA256",
      result.sourceArtifactSha256,
    );
    return new StreamableFile(result.content, {
      type: "application/json",
      disposition: `attachment; filename="selected-rule-audit-${exportId}.json"`,
      length: result.content.length,
    });
  }
}
