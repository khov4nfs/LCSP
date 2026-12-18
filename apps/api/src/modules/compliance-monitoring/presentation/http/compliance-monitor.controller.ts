import { randomUUID } from "node:crypto";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  COMPLIANCE_MONITORING_ACTIONS,
  COMPLIANCE_MONITORING_ERROR_CODES,
  approveChangeEventRequestSchema,
  complianceChangeEventListQuerySchema,
  complianceMonitorListQuerySchema,
  createComplianceMonitorRequestSchema,
  updateComplianceMonitorRequestSchema,
  type ApproveChangeEventInput,
  type ComplianceChangeEventListQuery,
  type ComplianceMonitorListQuery,
  type CreateComplianceMonitorInput,
  type UpdateComplianceMonitorRequest,
} from "@lcsp/contracts/compliance-monitoring";
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import { z } from "zod";

import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { RequireActions } from "../../../../platform/rbac/decorators/require-actions.decorator.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { ApproveChangeEventCommand } from "../../application/commands/approve-change-event/approve-change-event.command.js";
import { DismissChangeEventCommand } from "../../application/commands/dismiss-change-event/dismiss-change-event.command.js";
import { CreateComplianceMonitorCommand } from "../../application/commands/create-compliance-monitor/create-compliance-monitor.command.js";
import { PauseComplianceMonitorCommand } from "../../application/commands/pause-compliance-monitor/pause-compliance-monitor.command.js";
import { ResumeComplianceMonitorCommand } from "../../application/commands/resume-compliance-monitor/resume-compliance-monitor.command.js";
import { UpdateComplianceMonitorCommand } from "../../application/commands/update-compliance-monitor/update-compliance-monitor.command.js";
import { GetComplianceMonitorQuery } from "../../application/queries/get-compliance-monitor/get-compliance-monitor.query.js";
import { ListChangeEventsQuery } from "../../application/queries/list-change-events/list-change-events.query.js";
import { ListComplianceMonitorsQuery } from "../../application/queries/list-compliance-monitors/list-compliance-monitors.query.js";

const pipe = (schema: z.ZodType) =>
  new ZodValidationPipe(
    schema,
    COMPLIANCE_MONITORING_ERROR_CODES.REQUEST_INVALID,
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
const monitorIdPipe = pipe(z.uuid());

/**
 * Owner-scoped transport for continuous compliance monitors. Every route requires the customer role and the
 * `compliance-monitoring:manage` action; all business authority (tenant scoping, eligibility, consent) lives in the handlers.
 */
@Controller("compliance-monitors")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.customer)
@RequireActions(COMPLIANCE_MONITORING_ACTIONS.manage)
export class ComplianceMonitorController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  /**
   * Business purpose: Subscribe one of the caller's finished assessments to continuous compliance monitoring.
   * Business rules: Owner comes from the session, never the body; the policy defaults to notify-only and automatic
   * reassessment needs explicit consent and a budget.
   * Execution flow: 1. Validate the body. 2. Dispatch the create command. 3. Wrap the monitor in the envelope.
   * Failure cases: Not-found, eligibility, duplicate and policy problems propagate as problem envelopes whose status equals problem.status.
   * Side effects: Creates one monitor with its repository rows; nothing is billed and no provider is contacted.
   */
  @Post()
  async create(
    @Body(pipe(createComplianceMonitorRequestSchema))
    body: CreateComplianceMonitorInput,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.commandBus.execute(
        new CreateComplianceMonitorCommand(
          req.rbacContext.userId,
          body,
          req.correlationId || randomUUID(),
        ),
      ),
    );
  }

  /**
   * Business purpose: List the caller's monitors with their freshness, optionally for one baseline assessment.
   * Business rules: Owner-scoped; another owner's monitors are never returned.
   * Execution flow: 1. Validate the query. 2. Dispatch the list query. 3. Wrap in the envelope.
   * Failure cases: Invalid query parameters are rejected as a validation problem (422).
   * Side effects: Read-only.
   */
  @Get()
  async list(
    @Query(pipe(complianceMonitorListQuerySchema))
    query: ComplianceMonitorListQuery,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.queryBus.execute(
        new ListComplianceMonitorsQuery(req.rbacContext.userId, query),
      ),
    );
  }

  /**
   * Business purpose: Show one of the caller's monitors.
   * Business rules: Owner-scoped; a foreign monitor looks missing.
   * Execution flow: 1. Validate the id. 2. Dispatch the get query. 3. Wrap in the envelope.
   * Failure cases: MONITOR_NOT_FOUND (404).
   * Side effects: Read-only.
   */
  @Get(":monitorId")
  async get(
    @Param("monitorId", monitorIdPipe) monitorId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.queryBus.execute(
        new GetComplianceMonitorQuery(
          req.rbacContext.userId,
          monitorId,
          req.correlationId || randomUUID(),
        ),
      ),
    );
  }

  /**
   * Business purpose: Change the policy, budget or scope of a monitor without lost updates.
   * Business rules: The body must carry the `updatedAt` last read; a stale value is refused.
   * Execution flow: 1. Validate id and body. 2. Dispatch the update command. 3. Wrap in the envelope.
   * Failure cases: MONITOR_NOT_FOUND (404); MONITOR_STALE (409); consent and budget problems (422).
   * Side effects: Updates one monitor row.
   */
  @Patch(":monitorId")
  async update(
    @Param("monitorId", monitorIdPipe) monitorId: string,
    @Body(pipe(updateComplianceMonitorRequestSchema))
    body: UpdateComplianceMonitorRequest,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.commandBus.execute(
        new UpdateComplianceMonitorCommand(
          req.rbacContext.userId,
          monitorId,
          body,
          req.correlationId || randomUUID(),
        ),
      ),
    );
  }

  /**
   * Business purpose: Stop a monitor from observing changes until the customer resumes it.
   * Business rules: Idempotent; owner-scoped.
   * Execution flow: 1. Validate the id. 2. Dispatch the pause command. 3. Wrap in the envelope.
   * Failure cases: MONITOR_NOT_FOUND (404).
   * Side effects: Updates the monitor and its repository rows.
   */
  @Post(":monitorId/pause")
  @HttpCode(HttpStatus.OK)
  async pause(
    @Param("monitorId", monitorIdPipe) monitorId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.commandBus.execute(
        new PauseComplianceMonitorCommand(
          req.rbacContext.userId,
          monitorId,
          req.correlationId || randomUUID(),
        ),
      ),
    );
  }

  /**
   * Business purpose: Turn a paused monitor back on after the customer fixed the cause.
   * Business rules: Idempotent; owner-scoped; the baseline must still be an eligible reassessment base.
   * Execution flow: 1. Validate the id. 2. Dispatch the resume command. 3. Wrap in the envelope.
   * Failure cases: MONITOR_NOT_FOUND (404); BASELINE_NOT_ELIGIBLE (409).
   * Side effects: Updates the monitor and its repository rows.
   */
  @Post(":monitorId/resume")
  @HttpCode(HttpStatus.OK)
  async resume(
    @Param("monitorId", monitorIdPipe) monitorId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.commandBus.execute(
        new ResumeComplianceMonitorCommand(
          req.rbacContext.userId,
          monitorId,
          req.correlationId || randomUUID(),
        ),
      ),
    );
  }

  /**
   * Business purpose: Show what a monitor has observed and where each change stands.
   * Business rules: Owner-scoped; a foreign monitor looks missing.
   * Execution flow: 1. Validate id and query. 2. Dispatch the list query. 3. Wrap in the envelope.
   * Failure cases: MONITOR_NOT_FOUND (404).
   * Side effects: Read-only.
   */
  @Get(":monitorId/events")
  async events(
    @Param("monitorId", monitorIdPipe) monitorId: string,
    @Query(pipe(complianceChangeEventListQuerySchema))
    query: ComplianceChangeEventListQuery,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.queryBus.execute(
        new ListChangeEventsQuery(
          req.rbacContext.userId,
          monitorId,
          query,
          req.correlationId || randomUUID(),
        ),
      ),
    );
  }

  /**
   * Business purpose: Let the owner approve a change a monitor found, which starts the reassessment it proposes.
   * Business rules: Owner-scoped; only an event awaiting approval (or a notified one the owner chooses to run) can be
   * approved; approving twice returns the same reassessment; acknowledgements come from the body only.
   * Execution flow: 1. Validate ids and body. 2. Dispatch the approve command. 3. Wrap in the envelope.
   * Failure cases: EVENT_NOT_FOUND (404); EVENT_NOT_APPROVABLE (409); preview and confirm problems (access lost,
   * unacknowledged rules, payment required) keep their own status and code.
   * Side effects: Starts a reassessment and records it on the monitor; bills only through the normal reassessment run.
   */
  @Post(":monitorId/events/:eventId/approve")
  @HttpCode(HttpStatus.OK)
  async approveEvent(
    @Param("monitorId", monitorIdPipe) monitorId: string,
    @Param("eventId", monitorIdPipe) eventId: string,
    @Body(pipe(approveChangeEventRequestSchema))
    body: ApproveChangeEventInput,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.commandBus.execute(
        new ApproveChangeEventCommand(
          req.rbacContext.userId,
          monitorId,
          eventId,
          body,
          req.correlationId || randomUUID(),
        ),
      ),
    );
  }

  /**
   * Business purpose: Let the owner dismiss a change a monitor found so it stops asking for a decision.
   * Business rules: Owner-scoped; idempotent; an event already executing, completed, failed or superseded cannot be dismissed.
   * Execution flow: 1. Validate ids. 2. Dispatch the dismiss command. 3. Wrap in the envelope.
   * Failure cases: EVENT_NOT_FOUND (404); EVENT_NOT_APPROVABLE (409).
   * Side effects: Updates one event and the monitor's freshness; nothing is billed.
   */
  @Post(":monitorId/events/:eventId/dismiss")
  @HttpCode(HttpStatus.OK)
  async dismissEvent(
    @Param("monitorId", monitorIdPipe) monitorId: string,
    @Param("eventId", monitorIdPipe) eventId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.commandBus.execute(
        new DismissChangeEventCommand(
          req.rbacContext.userId,
          monitorId,
          eventId,
          req.correlationId || randomUUID(),
        ),
      ),
    );
  }
}
