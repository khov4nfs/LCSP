import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { ASSESSMENT_RUNTIME_CONTROL_ACTIONS } from "@lcsp/contracts/evidence";
import { Body, Controller, Param, Post, Req, UseGuards } from "@nestjs/common";
import { CommandBus } from "@nestjs/cqrs";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import {
  claimAssessmentRootRequestSchema,
  adminCheckpointRetryOverrideSchema,
  type AdminCheckpointRetryOverride,
  ASSESSMENT_DOMAIN_ERROR_CODES,
} from "@lcsp/contracts/assessment-domain";
import {
  adminBudgetExtensionRequestSchema,
  type AdminBudgetExtensionRequest,
} from "@lcsp/contracts/evidence";
import { ControlAssessmentRuntimeCommand } from "../../application/commands/control-assessment-runtime/control-assessment-runtime.command.js";

import { AssessmentRuntimeAuthority } from "../../application/services/assessment-runtime-authority.service.js";

function idPipe() {
  return new ZodValidationPipe(
    claimAssessmentRootRequestSchema.shape.assessmentId,
    ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    422,
  );
}

function adminExtensionPipe() {
  return new ZodValidationPipe(
    adminBudgetExtensionRequestSchema,
    ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    422,
  );
}

/**
 * Controller providing administrative budget governance workflows for assessment executions.
 */
@Controller("admin/assessments/:assessmentId")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.admin)
export class AdminAssessmentBudgetController {
  constructor(
    private readonly commands: CommandBus,
    private readonly authority: AssessmentRuntimeAuthority,
  ) {}

  /**
   * Business purpose: Allow an authenticated administrator to acknowledge duplicate-charge risk for a delayed checkpoint retry.
   * Business rules:
   * - The route requires the admin role and an explicit acknowledgement for the exact invocation IDs.
   * Execution flow: 1. Validate the scoped receipt. 2. Delegate atomic audit and scheduling to Root authority.
   * Failure cases:
   * - Unauthorized or stale requests issue no work.
   * Side effects:
   * - Schedules one Root command through the existing outbox and records the operator.
   */
  @Post("checkpoint-retry-override")
  async overrideCheckpointRetry(
    @Param("assessmentId", idPipe()) assessmentId: string,
    @Req() req: AuthenticatedRequest,
    @Body(
      new ZodValidationPipe(
        adminCheckpointRetryOverrideSchema,
        ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
        422,
      ),
    )
    body: AdminCheckpointRetryOverride,
  ) {
    // Derive the audit actor from the authenticated session, never the request body.
    return resultEnvelope(
      await this.authority.overrideCheckpointRetry({
        assessmentId,
        checkpointId: body.checkpointId,
        invocationIds: body.invocationIds,
        actorId: req.rbacContext.userId,
        correlationId: req.correlationId ?? assessmentId,
      }),
    );
  }

  @Post("budget-extension")
  async extendBudget(
    @Param("assessmentId", idPipe()) assessmentId: string,
    @Req() req: AuthenticatedRequest,
    @Body(adminExtensionPipe()) body: AdminBudgetExtensionRequest,
  ) {
    // Why: Forward idempotencyKey and expectedVersion validated by adminBudgetExtensionRequestSchema
    // so replay detection, conflict rejection, and deterministic AuditEvent IDs operate end-to-end.
    // How: Maps validated DTO fields 1:1 into ControlAssessmentRuntimeCommand without controller logic.
    // Invariants: Command shape matches deprecated `/assessments/:assessmentId/runtime/extend-budget`.
    return resultEnvelope(
      await this.commands.execute(
        new ControlAssessmentRuntimeCommand(
          assessmentId,
          req.rbacContext,
          ASSESSMENT_RUNTIME_CONTROL_ACTIONS.resume,
          body.targetRunId,
          req.correlationId ?? assessmentId,
          body.budgetExtension,
          body.idempotencyKey,
          body.expectedVersion,
        ),
      ),
    );
  }
}
