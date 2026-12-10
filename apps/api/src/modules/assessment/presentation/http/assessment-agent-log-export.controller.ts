import { createHash, randomUUID } from "node:crypto";
import {
  Controller,
  Get,
  HttpStatus,
  Param,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  AUDIT_DECISIONS,
  AUDIT_EVENT_RESULTS,
  AUDIT_EVENT_TYPES,
  AUDIT_EXPORT_KINDS,
  AUDIT_RESOURCE_TYPES,
  type AuditEventResult,
} from "@lcsp/contracts/audit";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  ASSESSMENT_PROVENANCE_AUDIT_REASONS,
  claimAssessmentRootRequestSchema,
} from "@lcsp/contracts/assessment-domain";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { AssessmentAgentLogExportLoader } from "../../infrastructure/persistence/assessment-agent-log-export.loader.js";

function idPipe() {
  return new ZodValidationPipe(
    claimAssessmentRootRequestSchema.shape.assessmentId,
    ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/**
 * Business purpose: Classify agent log export loader failures for immutable audit logging.
 * Business rules: Integrity conflicts map to FAILED; authorization or not-found errors remain masked as DENIED.
 * Execution flow: Read HTTP status from thrown exception and return audit result plus canonical reason string.
 * Failure cases: Unknown errors default to masked DENIED audit status and are rethrown to the global exception filter.
 * Side effects: None; pure audit failure classification.
 */
function resolveExportFailureReason(error: unknown): {
  result: AuditEventResult;
  reason: string;
} {
  const status =
    (error as { getStatus?: () => number })?.getStatus?.() ??
    (error as { status?: number })?.status;
  if (status === HttpStatus.CONFLICT) {
    return {
      result: AUDIT_EVENT_RESULTS.failed,
      reason: ASSESSMENT_PROVENANCE_AUDIT_REASONS.INTEGRITY_MISMATCH,
    };
  }
  return {
    result: AUDIT_EVENT_RESULTS.denied,
    reason: ASSESSMENT_PROVENANCE_AUDIT_REASONS.ACCESS_DENIED_OR_NOT_FOUND,
  };
}

/**
 * Customer-only download endpoint for structured agent activity logs (inputs, outputs,
 * timing, model token usage, and human Q&A) linked to an assessment.
 */
@Controller("assessments/:assessmentId/agent-logs")
@UseGuards(RbacGuard)
// Agent activity logs contain customer inputs, code findings, and answers; ADMIN metadata access cannot cross this boundary.
@RequireRoles(AUTH_USER_ROLES.customer)
export class AssessmentAgentLogExportController {
  constructor(
    private readonly agentLogExportLoader: AssessmentAgentLogExportLoader,
    private readonly auditWriter: AuditWriterService,
  ) {}

  /**
   * Business purpose: Stream the structured, sanitized agent activity log JSON file to the assessment owner.
   * Business rules:
   * - Restricted to authenticated CUSTOMER owners enforced inside AssessmentAgentLogExportLoader/AssessmentProvenanceLoader.
   * - Emits cache-bypass headers, SHA-256 checksums, and an audit ledger record with exportKind AGENT_LOG_JSON.
   * Execution flow:
   * 1. Resolve correlation ID and invoke AssessmentAgentLogExportLoader with caller RBAC context.
   * 2. On loader failure, write a DENIED/FAILED audit event and rethrow the Nest exception.
   * 3. Serialize JSON export with checksum/ETag/no-store headers, record ALLOW/SUCCESS audit event, and stream file attachment.
   * Failure cases: Invalid assessmentId returns 422; cross-owner or non-customer requests return masked denial; integrity conflicts return 409.
   * Side effects: Writes an audit event to the immutable audit ledger; streams file response.
   */
  @Get("download")
  async download(
    @Param("assessmentId", idPipe()) assessmentId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const correlationId = req.correlationId || randomUUID();
    let exported: Awaited<ReturnType<AssessmentAgentLogExportLoader["load"]>>;
    try {
      exported = await this.agentLogExportLoader.load({
        assessmentId,
        sessionUserId: req.rbacContext.userId,
        subjectRole: req.rbacContext.role,
        correlationId,
      });
    } catch (error) {
      const failure = resolveExportFailureReason(error);
      await this.auditWriter.write({
        eventType: AUDIT_EVENT_TYPES.sessionExported,
        actorId: req.rbacContext.userId,
        assessmentId,
        resourceType: AUDIT_RESOURCE_TYPES.assessment,
        resourceId: assessmentId,
        decision: AUDIT_DECISIONS.deny,
        correlationId,
        result: failure.result,
        payload: {
          exportKind: AUDIT_EXPORT_KINDS.agentLogJson,
          reason: failure.reason,
        },
      });
      throw error;
    }

    const fileBuffer = Buffer.from(JSON.stringify(exported, null, 2), "utf8");
    const exportChecksumSha256 = createHash("sha256")
      .update(fileBuffer)
      .digest("hex");

    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("ETag", `"${exportChecksumSha256}"`);
    response.setHeader("X-Checksum-Sha256", exportChecksumSha256);
    response.setHeader(
      "X-Content-Fingerprint-Sha256",
      exported.integrity.provenanceSha256,
    );

    await this.auditWriter.write({
      eventType: AUDIT_EVENT_TYPES.sessionExported,
      actorId: req.rbacContext.userId,
      assessmentId,
      resourceType: AUDIT_RESOURCE_TYPES.assessment,
      resourceId: assessmentId,
      decision: AUDIT_DECISIONS.allow,
      correlationId,
      result: AUDIT_EVENT_RESULTS.success,
      payload: {
        exportKind: AUDIT_EXPORT_KINDS.agentLogJson,
        schemaVersion: exported.schemaVersion,
        contentSha256: exported.integrity.contentSha256,
        exportChecksumSha256,
      },
    });

    return new StreamableFile(fileBuffer, {
      type: "application/json",
      disposition: `attachment; filename="assessment-${assessmentId}-agent-log.json"`,
      length: fileBuffer.length,
    });
  }
}
