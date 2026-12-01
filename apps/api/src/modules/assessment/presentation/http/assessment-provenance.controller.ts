import { createHash, randomUUID } from "node:crypto";
import {
  Controller,
  Get,
  Param,
  Req,
  Res,
  StreamableFile,
  UseGuards,
  HttpStatus,
} from "@nestjs/common";
import type { Response } from "express";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  AUDIT_DECISIONS,
  AUDIT_EVENT_RESULTS,
  AUDIT_RESOURCE_TYPES,
  type AuditEventResult,
} from "@lcsp/contracts/audit";
import {
  ASSESSMENT_PROVENANCE_AUDIT_REASONS,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  claimAssessmentRootRequestSchema,
  type AssessmentProvenanceArtifact,
  type AssessmentProvenanceExport,
} from "@lcsp/contracts/assessment-domain";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { AssessmentProvenanceLoader } from "../../infrastructure/persistence/assessment-provenance.loader.js";

function idPipe() {
  return new ZodValidationPipe(
    claimAssessmentRootRequestSchema.shape.assessmentId,
    ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/**
 * Business purpose: Classify a provenance read failure for the immutable audit record.
 * Business rules: Integrity conflicts are FAILED; inaccessible or missing resources remain DENIED without revealing which case applies.
 * Execution flow: 1. Read the loader's HTTP status. 2. Map conflict to integrity failure. 3. Map all other failures to masked access denial.
 * Failure cases: An unknown loader error is deliberately recorded as masked denial and is rethrown by the controller.
 * Side effects: Pure classification; the controller writes the audit event.
 */
function resolveLoaderFailureReason(error: unknown): {
  result: AuditEventResult;
  reason: string;
} {
  const status =
    (error as { getStatus?: () => number })?.getStatus?.() ??
    (error as { status?: number })?.status;
  if (status === HttpStatus.CONFLICT) {
    return {
      result: AUDIT_EVENT_RESULTS.failed,
      // Why: Keep the existing persisted audit reason stable while removing a scattered literal.
      // How: Resolve it from the shared assessment contract; the failure classification stays unchanged.
      // Invariant: Historical audit consumers continue to see the same reason value.
      reason: ASSESSMENT_PROVENANCE_AUDIT_REASONS.INTEGRITY_MISMATCH,
    };
  }
  return {
    result: AUDIT_EVENT_RESULTS.denied,
    reason: ASSESSMENT_PROVENANCE_AUDIT_REASONS.ACCESS_DENIED_OR_NOT_FOUND,
  };
}

@Controller("assessments/:assessmentId/provenance")
@UseGuards(RbacGuard)
// Provenance contains customer case evidence and decisions; ADMIN metadata access must not cross this boundary.
@RequireRoles(AUTH_USER_ROLES.customer)
export class AssessmentProvenanceController {
  constructor(
    private readonly provenanceLoader: AssessmentProvenanceLoader,
    private readonly auditWriter: AuditWriterService,
  ) {}

  @Get()
  async getProvenance(
    @Param("assessmentId", idPipe()) assessmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const correlationId = req.correlationId || randomUUID();
    let artifact: AssessmentProvenanceArtifact;
    try {
      artifact = await this.provenanceLoader.load({
        assessmentId,
        sessionUserId: req.rbacContext.userId,
        subjectRole: req.rbacContext.role,
        correlationId,
      });
    } catch (error) {
      const failure = resolveLoaderFailureReason(error);
      await this.auditWriter.write({
        eventType: "assessment.provenance.viewed",
        actorId: req.rbacContext.userId,
        assessmentId,
        resourceType: AUDIT_RESOURCE_TYPES.assessment,
        resourceId: assessmentId,
        decision: AUDIT_DECISIONS.deny,
        correlationId,
        result: failure.result,
        payload: {
          reason: failure.reason,
        },
      });
      throw error;
    }

    await this.auditWriter.write({
      eventType: "assessment.provenance.viewed",
      actorId: req.rbacContext.userId,
      assessmentId,
      resourceType: AUDIT_RESOURCE_TYPES.assessment,
      resourceId: assessmentId,
      decision: AUDIT_DECISIONS.allow,
      correlationId,
      result: AUDIT_EVENT_RESULTS.success,
      payload: {
        contentFingerprintSha256: artifact.contentFingerprintSha256,
        checksumSha256: artifact.checksumSha256,
      },
    });

    return resultEnvelope(artifact);
  }

  @Get("download")
  async downloadProvenance(
    @Param("assessmentId", idPipe()) assessmentId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const correlationId = req.correlationId || randomUUID();
    let artifact: AssessmentProvenanceArtifact;
    try {
      artifact = await this.provenanceLoader.load({
        assessmentId,
        sessionUserId: req.rbacContext.userId,
        subjectRole: req.rbacContext.role,
        correlationId,
      });
    } catch (error) {
      const failure = resolveLoaderFailureReason(error);
      await this.auditWriter.write({
        eventType: "assessment.provenance.exported",
        actorId: req.rbacContext.userId,
        assessmentId,
        resourceType: AUDIT_RESOURCE_TYPES.assessment,
        resourceId: assessmentId,
        decision: AUDIT_DECISIONS.deny,
        correlationId,
        result: failure.result,
        payload: {
          reason: failure.reason,
        },
      });
      throw error;
    }

    const deterministicExport: AssessmentProvenanceExport = {
      schemaVersion: artifact.schemaVersion,
      assessmentId: artifact.assessmentId,
      name: artifact.name,
      ownerId: artifact.ownerId,
      contentFingerprintSha256: artifact.contentFingerprintSha256,
      checksumSha256: artifact.checksumSha256,
      lifecycle: artifact.lifecycle,
      auditScope: artifact.auditScope,
      pins: artifact.pins,
      runtime: artifact.runtime,
      acceptedFacts: artifact.acceptedFacts,
      acceptedEvidence: artifact.acceptedEvidence,
      humanResolutions: artifact.humanResolutions,
      decisions: artifact.decisions,
      coverage: artifact.coverage,
      events: artifact.events,
      artifacts: artifact.artifacts,
    };
    const fileBuffer = Buffer.from(
      JSON.stringify(deterministicExport, null, 2),
      "utf8",
    );
    const exportChecksumSha256 = createHash("sha256")
      .update(fileBuffer)
      .digest("hex");

    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("ETag", `"${exportChecksumSha256}"`);
    response.setHeader("X-Checksum-Sha256", exportChecksumSha256);
    response.setHeader(
      "X-Content-Fingerprint-Sha256",
      artifact.contentFingerprintSha256,
    );

    await this.auditWriter.write({
      eventType: "assessment.provenance.exported",
      actorId: req.rbacContext.userId,
      assessmentId,
      resourceType: AUDIT_RESOURCE_TYPES.assessment,
      resourceId: assessmentId,
      decision: AUDIT_DECISIONS.allow,
      correlationId,
      result: AUDIT_EVENT_RESULTS.success,
      payload: {
        contentFingerprintSha256: artifact.contentFingerprintSha256,
        exportChecksumSha256,
        checksumSha256: exportChecksumSha256,
      },
    });

    return new StreamableFile(fileBuffer, {
      type: "application/json",
      disposition: `attachment; filename="assessment-${assessmentId}-provenance.json"`,
      length: fileBuffer.length,
    });
  }
}
