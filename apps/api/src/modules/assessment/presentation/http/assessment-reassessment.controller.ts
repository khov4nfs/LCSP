import { randomUUID } from "node:crypto";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  reassessmentConfirmRequestSchema,
  reassessmentPreviewRequestSchema,
} from "@lcsp/contracts/assessment-domain";
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { ReassessmentConfirmService } from "../../application/services/reassessment-confirm.service.js";
import { ReassessmentLineageService } from "../../application/services/reassessment-lineage.service.js";
import { ReassessmentOptionsService } from "../../application/services/reassessment-options.service.js";
import { ReassessmentPlanService } from "../../application/services/reassessment-plan.service.js";

const pipe = (schema: z.ZodType) =>
  new ZodValidationPipe(
    schema,
    ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    422,
  );

/** Owner-scoped transport for version-aware reassessment; all business authority stays in the services. */
@Controller("assessments/:assessmentId")
@UseGuards(RbacGuard)
export class AssessmentReassessmentController {
  constructor(
    private readonly plans: ReassessmentPlanService,
    private readonly confirmation: ReassessmentConfirmService,
    private readonly lineage: ReassessmentLineageService,
    private readonly options: ReassessmentOptionsService,
  ) {}

  /**
   * Business purpose: Give the create-reassessment screen everything it may offer in one read.
   * Business rules: Owner-only; only admitted legal bases and the base's own repositories and rules are listed.
   * Execution flow: 1. Delegate to the options service.
   * Failure cases: ASSESSMENT_NOT_FOUND for a foreign assessment; BASE_NOT_ELIGIBLE while the base is unfinished.
   * Side effects: Reads only; nothing is written.
   */
  @Get("reassessment-options")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async reassessmentOptions(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.options.getOptions(
        assessmentId,
        req.rbacContext.userId,
        req.correlationId || randomUUID(),
      ),
    );
  }

  /**
   * Business purpose: Show a customer the exact commits, Rule Set and rules a reassessment would use.
   * Business rules: Only the owner of the finished base assessment may preview.
   * Execution flow: 1. Validate the selection. 2. Delegate to the plan service.
   * Failure cases: Validation, ownership, revision and admission problems propagate as problem envelopes.
   * Side effects: Stores one resolved plan; nothing is created or billed.
   */
  @Post("reassessments/preview")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async preview(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Body(pipe(reassessmentPreviewRequestSchema))
    body: z.infer<typeof reassessmentPreviewRequestSchema>,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.plans.preview({
        baseAssessmentId: assessmentId,
        ownerId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
        request: body,
      }),
    );
  }

  /**
   * Business purpose: Create the new assessment from a confirmed plan and start its audit.
   * Business rules: Idempotent per key; the plan's commits are used exactly as previewed.
   * Execution flow: 1. Validate the confirmation. 2. Delegate to the confirm service.
   * Failure cases: Plan, access, admission, billing and conflict problems propagate as problem envelopes.
   * Side effects: Creates the assessment and lineage and queues its audit.
   */
  @Post("reassessments")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async confirm(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Body(pipe(reassessmentConfirmRequestSchema))
    body: z.infer<typeof reassessmentConfirmRequestSchema>,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.confirmation.confirm({
        baseAssessmentId: assessmentId,
        ownerId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
        request: body,
      }),
    );
  }

  /**
   * Business purpose: Start the audit for the pending/affected rules of a deferred reassessment.
   * Business rules: Owner-only; excludes rules already resolved by decision reuse.
   * Execution flow: 1. Delegate to the confirm service's runDeferredAudit.
   * Failure cases: ASSESSMENT_NOT_FOUND (404), PAYMENT_REQUIRED (402), or audit admission problems.
   * Side effects: Queues Root for pending rules and transitions the lineage to AUDIT_SUBMITTED.
   */
  @Post("reassessment-run-affected")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async runAffected(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.confirmation.runDeferredAudit({
        targetAssessmentId: assessmentId,
        ownerId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
      }),
    );
  }

  /**
   * Business purpose: List the reassessments started from one assessment.
   * Business rules: Owner-only; a foreign assessment looks like a missing one.
   * Execution flow: 1. Delegate to the lineage service.
   * Failure cases: ASSESSMENT_NOT_FOUND for a foreign or missing assessment.
   * Side effects: Read-only.
   */
  @Get("reassessments")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async children(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.lineage.listChildren(
        assessmentId,
        req.rbacContext.userId,
        req.correlationId || randomUUID(),
      ),
    );
  }

  /**
   * Business purpose: Tell a reader which assessment a reassessment was derived from and on what legal basis.
   * Business rules: Owner-only; `null` data means the assessment is not a reassessment.
   * Execution flow: 1. Delegate to the lineage service.
   * Failure cases: ASSESSMENT_NOT_FOUND for a foreign or missing assessment.
   * Side effects: Read-only.
   */
  @Get("reassessment-origin")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async origin(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.lineage.getOrigin(
        assessmentId,
        req.rbacContext.userId,
        req.correlationId || randomUUID(),
      ),
    );
  }

  /**
   * Business purpose: Show the earlier business answers offered for re-confirmation in a reassessment.
   * Business rules: Owner-only; the answers are hints and never accepted facts.
   * Execution flow: 1. Delegate to the lineage service.
   * Failure cases: ASSESSMENT_NOT_FOUND for a foreign or missing assessment.
   * Side effects: Reads hint rows only; nothing is written.
   */
  @Get("reassessment-context-candidates")
  @RequireRoles(AUTH_USER_ROLES.customer)
  async contextCandidates(
    @Param("assessmentId", pipe(z.uuid())) assessmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.lineage.listContextCandidates(
        assessmentId,
        req.rbacContext.userId,
        req.correlationId || randomUUID(),
      ),
    );
  }
}
