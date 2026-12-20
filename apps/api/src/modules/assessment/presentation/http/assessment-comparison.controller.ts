import { randomUUID } from "node:crypto";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { AssessmentComparisonService } from "../../application/services/assessment-comparison.service.js";
import { AssessmentReassessmentHistoryService } from "../../application/services/assessment-reassessment-history.service.js";

@Controller("assessments/:assessmentId")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.customer)
export class AssessmentComparisonController {
  constructor(
    private readonly comparisons: AssessmentComparisonService,
    private readonly history: AssessmentReassessmentHistoryService,
  ) {}

  /**
   * Business purpose: Give a customer the connected reassessment history for their assessment.
   * Business rules:
   * - Customer-only with ownership enforced by the service.
   * Execution flow:
   * 1. Read the authenticated owner.
   * 2. Return the history in the standard envelope.
   * Failure cases:
   * - Validation and owner-scoped errors propagate as HTTP problems.
   * Side effects:
   * - Read-only.
   */
  @Get("reassessment-history")
  async getHistory(
    @Param("assessmentId", new ParseUUIDPipe()) assessmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.history.getHistory({
        assessmentId,
        ownerId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
      }),
    );
  }

  /**
   * Business purpose: Deliver a digest-pinned comparison to the owning customer.
   * Business rules:
   * - Both reports must pass the same owner and integrity gates as the download.
   * Execution flow:
   * 1. Validate the pair IDs.
   * 2. Pass the authenticated owner to the service.
   * 3. Wrap the result.
   * Failure cases:
   * - Validation, ownership and report availability problems propagate.
   * Side effects:
   * - May initialize the published rule-set lineage for this pair.
   */
  @Get("comparison/:targetId")
  async compare(
    @Param("assessmentId", new ParseUUIDPipe()) baseAssessmentId: string,
    @Param("targetId", new ParseUUIDPipe()) targetAssessmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.comparisons.compare({
        baseAssessmentId,
        targetAssessmentId,
        ownerId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
      }),
    );
  }

  /**
   * Business purpose: Provide the accepted decision detail for a provisional comparison column.
   * Business rules:
   * - Customer-only. The decision and assessment must belong to the authenticated owner.
   * Execution flow:
   * 1. Validate both IDs and authorize the selected decision through the service.
   * 2. Return the display projection in the standard envelope.
   * Failure cases:
   * - Invalid IDs, stale decisions, and ownership failures use the standard problem response.
   * Side effects:
   * - Read-only.
   */
  @Get("comparison-decisions/:decisionId")
  async getDecisionDetail(
    @Param("assessmentId", new ParseUUIDPipe()) assessmentId: string,
    @Param("decisionId", new ParseUUIDPipe()) decisionId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.comparisons.getDecisionDetail({
        assessmentId,
        decisionId,
        ownerId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
      }),
    );
  }

  /**
   * Business purpose: Download the authorized comparison as verifiable canonical JSON.
   * Business rules:
   * - Customer-only with the same checks as the ordinary comparison. Download is owner-private.
   * Execution flow:
   * 1. Ask the service for verified bytes.
   * 2. Attach the byte digest and download headers.
   * 3. Stream the bytes.
   * Failure cases:
   * - Comparison failures produce the normal JSON problem before download headers are set.
   * Side effects:
   * - Returns an attachment and may initialize lineage. Reports remain read-only.
   */
  @Get("comparison/:targetId/export")
  async exportComparison(
    @Param("assessmentId", new ParseUUIDPipe()) baseAssessmentId: string,
    @Param("targetId", new ParseUUIDPipe()) targetAssessmentId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const exported = await this.comparisons.exportComparison({
      baseAssessmentId,
      targetAssessmentId,
      ownerId: req.rbacContext.userId,
      correlationId: req.correlationId || randomUUID(),
    });
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-SHA256", exported.contentSha256);
    return new StreamableFile(exported.content, {
      type: "application/json",
      disposition: 'attachment; filename="' + exported.filename + '"',
      length: exported.content.length,
    });
  }
}
