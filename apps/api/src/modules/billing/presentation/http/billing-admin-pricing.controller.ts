import {
  cancelModelTariffAssignmentSchema,
  type CancelModelTariffAssignmentInput,
} from "@lcsp/contracts/billing";
import { CancelModelTariffAssignmentCommand } from "../../application/commands/cancel-model-tariff-assignment/cancel-model-tariff-assignment.command.js";
import {
  createModelTariffSnapshotSchema,
  type CreateModelTariffSnapshotInput,
} from "@lcsp/contracts/billing";
import { CreateModelTariffSnapshotCommand } from "../../application/commands/create-model-tariff-snapshot/create-model-tariff-snapshot.command.js";
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  BILLING_ERROR_CODES,
  adminModelPricingOverviewQuerySchema,
  billingResourceIdSchema,
  previewModelPricingSchema,
  supersedeModelTariffAssignmentSchema,
  type AdminModelPricingOverviewQuery,
  type PreviewModelPricingInput,
  type SupersedeModelTariffAssignmentInput,
} from "@lcsp/contracts/billing";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { SupersedeModelTariffAssignmentCommand } from "../../application/commands/supersede-model-tariff-assignment/supersede-model-tariff-assignment.command.js";
import { GetModelPricingOverviewQuery } from "../../application/queries/get-model-pricing-overview/get-model-pricing-overview.query.js";
import { GetModelTariffSnapshotQuery } from "../../application/queries/get-model-tariff-snapshot/get-model-tariff-snapshot.query.js";
import { PreviewModelPricingQuery } from "../../application/queries/preview-model-pricing/preview-model-pricing.query.js";
import { mapModelPricingError } from "./errors/billing-http.error-mapper.js";

/**
 * Controller exposing administrative endpoints for immutable model pricing snapshots,
 * interval assignments, and token calculation previews.
 */
// Rationale ("Why"): Provides Admin-only HTTP interface to manage immutable snapshots, assignments and token previews.
// Mechanism ("How"): Guarded by RbacGuard with AUTH_USER_ROLES.admin. Validates all inputs via Zod pipes and dispatches CQRS commands/queries.
// Invariants & Constraints: Wrapped in Result Envelope { ok: true, data }, actorId derived from rbacContext, errors mapped via mapModelPricingError.
@Controller("admin/billing/model-pricing")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.admin)
export class BillingAdminPricingController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  /**
   * Business purpose: Let Admin create a price and effective interval in one request.
   * Business rules:
   * - Class-level Admin RBAC applies; strict schema rejects unknown fields and identity comes from the session.
   * Execution flow: 1. Validate request. 2. Dispatch creation command. 3. Return the standard result envelope.
   * Failure cases:
   * - Validation and domain failures use the existing RFC 7807 mapping.
   * Side effects:
   * - Delegates transactional pricing persistence; does not touch wallets.
   */
  @Post("snapshots")
  @HttpCode(HttpStatus.CREATED)
  async createSnapshot(
    @Body(
      new ZodValidationPipe(
        createModelTariffSnapshotSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    body: CreateModelTariffSnapshotInput,
    @Req() req: AuthenticatedRequest,
  ) {
    // Reuse Admin guards and envelope mapping; the actor cannot be overridden in the payload.
    try {
      return resultEnvelope(
        await this.commandBus.execute(
          new CreateModelTariffSnapshotCommand({
            ...body,
            actorId: req.rbacContext.userId,
            correlationId: req.correlationId ?? "billing-pricing-request",
          }),
        ),
      );
    } catch (error) {
      mapModelPricingError(error, req);
    }
  }

  /**
   * Business purpose: Retrieve complete administrative model pricing overview including active coverage, allowlist, snapshots and assignments; the legacy drafts array stays empty.
   *
   * Business rules:
   * - Only authenticated ADMIN users may access pricing overview.
   * - Respects optional filter parameters for provider, resolvedModel, scope, and status.
   *
   * Execution flow:
   * 1. Validate query parameters using Zod pipe.
   * 2. Dispatch GetModelPricingOverviewQuery to QueryBus.
   * 3. Wrap response in Result Envelope { ok: true, data }.
   *
   * Failure cases:
   * - 401 Unauthorized if unauthenticated.
   * - 403 Forbidden if non-admin user.
   * - 400 Bad Request if query params fail validation.
   *
   * Side effects:
   * - Read-only query; no database mutations.
   */
  // Rationale ("Why"): Allows administrators to monitor active coverage, allowlist models, and tariff version histories.
  // Mechanism ("How"): Queries read models via GetModelPricingOverviewQuery.
  // Invariants & Constraints: Read-only; preserves fail-closed posture.
  @Get()
  async getOverview(
    @Query(
      new ZodValidationPipe(
        adminModelPricingOverviewQuerySchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    query: AdminModelPricingOverviewQuery,
    @Req() req: AuthenticatedRequest,
  ) {
    try {
      const data = await this.queryBus.execute(
        new GetModelPricingOverviewQuery(query),
      );
      return resultEnvelope(data);
    } catch (error) {
      mapModelPricingError(error, req);
    }
  }

  /**
   * Business purpose: Retrieve an immutable historical customer model tariff snapshot by identifier.
   *
   * Business rules:
   * - Only authenticated ADMIN users may view snapshots.
   * - Returns 404 if snapshot does not exist.
   *
   * Execution flow:
   * 1. Extract snapshot ID from route parameter.
   * 2. Dispatch GetModelTariffSnapshotQuery.
   * 3. Wrap response in Result Envelope { ok: true, data }.
   *
   * Failure cases:
   * - 401 Unauthorized if unauthenticated.
   * - 403 Forbidden if non-admin.
   * - 404 Not Found if snapshot does not exist.
   *
   * Side effects:
   * - Pure read-only query.
   */
  // Rationale ("Why"): Enables audit trail inspection of historical published snapshots.
  // Mechanism ("How"): Dispatches GetModelTariffSnapshotQuery with snapshot ID.
  // Invariants & Constraints: Read-only; snapshot records are immutable.
  @Get("snapshots/:id")
  async getSnapshot(
    @Param(
      "id",
      new ZodValidationPipe(
        billingResourceIdSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    try {
      const data = await this.queryBus.execute(
        new GetModelTariffSnapshotQuery(id),
      );
      return resultEnvelope(data);
    } catch (error) {
      mapModelPricingError(error, req);
    }
  }

  /**
   * Business purpose: Preview token microcredit charges using exact integer calculation without mutating state.
   *
   * Business rules:
   * - Only authenticated ADMIN users may run pricing previews.
   * - Uses identical ModelPricingCalculatorService as runtime settlement.
   * - Model must be in runtime allowlist; fails closed if unlisted or no coverage.
   *
   * Execution flow:
   * 1. Validate preview input with Zod pipe.
   * 2. Dispatch PreviewModelPricingQuery.
   * 3. Wrap calculation result in Result Envelope with HTTP 200.
   *
   * Failure cases:
   * - 401 / 403 for auth failures.
   * - 422 Unprocessable Entity if model is unlisted or coverage missing.
   *
   * Side effects:
   * - Pure calculation query; no side effects.
   */
  // Rationale ("Why"): Gives admins immediate, authoritative preview of charges using identical integer math as billing settlement.
  // Mechanism ("How"): Dispatches PreviewModelPricingQuery.
  // Invariants & Constraints: Zero floating-point math; fails closed on unlisted models.
  @Post("preview")
  @HttpCode(HttpStatus.OK)
  async preview(
    @Body(
      new ZodValidationPipe(
        previewModelPricingSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    body: PreviewModelPricingInput,
    @Req() req: AuthenticatedRequest,
  ) {
    try {
      const data = await this.queryBus.execute(
        new PreviewModelPricingQuery(body),
      );
      return resultEnvelope(data);
    } catch (error) {
      mapModelPricingError(error, req);
    }
  }

  /**
   * Business purpose: Let an Admin cancel a price that has not started, preserving its historical record.
   * Business rules:
   * - Admin RBAC applies to this global pricing resource; strict input accepts only the expected version and session identity owns the action.
   * Execution flow: 1. Validate ID and body. 2. Dispatch cancellation with authenticated identity. 3. Return the standard envelope.
   * Failure cases:
   * - Missing, stale or started assignments use canonical pricing problem mappings.
   * Side effects:
   * - Delegates atomic period cancellation, predecessor restoration and audit; no wallet mutation.
   */
  @Post("assignments/:id/cancel")
  @HttpCode(HttpStatus.OK)
  async cancelAssignment(
    @Param(
      "id",
      new ZodValidationPipe(
        billingResourceIdSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    id: string,
    @Body(
      new ZodValidationPipe(
        cancelModelTariffAssignmentSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    body: CancelModelTariffAssignmentInput,
    @Req() req: AuthenticatedRequest,
  ) {
    // Cancellation authority remains on the server even when the browser has an outdated history row.
    try {
      return resultEnvelope(
        await this.commandBus.execute(
          new CancelModelTariffAssignmentCommand({
            ...body,
            assignmentId: id,
            actorId: req.rbacContext.userId,
            correlationId: req.correlationId ?? "billing-pricing-request",
          }),
        ),
      );
    } catch (error) {
      mapModelPricingError(error, req);
    }
  }

  /**
   * Business purpose: Supersede an active or scheduled assignment with a new replacement assignment without mutating historical snapshots.
   *
   * Business rules:
   * - Only authenticated ADMIN users may supersede assignments.
   * - Requires idempotencyKey, requestFingerprint, and auditReason.
   * - Closes superseded assignment interval at replacement effectiveFrom.
   * - Never mutates or overwrites historical CustomerModelTariffSnapshot rows.
   *
   * Execution flow:
   * 1. Validate payload with Zod pipe.
   * 2. Extract actorId and correlationId.
   * 3. Dispatch SupersedeModelTariffAssignmentCommand.
   * 4. Wrap supersede response in Result Envelope with HTTP 201.
   *
   * Failure cases:
   * - 401 / 403 for auth failures.
   * - 409 Conflict for idempotency collision or interval overlap.
   *
   * Side effects:
   * - Updates superseded assignment effectiveTo and supersededByAssignmentId, creates replacement assignment, logs AuditEvent.
   */
  // Rationale ("Why"): Transitions active pricing to new rates without corrupting historical billing auditability.
  // Mechanism ("How"): Dispatches SupersedeModelTariffAssignmentCommand to adjust intervals atomically.
  // Invariants & Constraints: Historical snapshots remain untouched; audit reason recorded.
  @Post("assignments/:id/supersede")
  @HttpCode(HttpStatus.CREATED)
  async supersedeAssignment(
    @Param(
      "id",
      new ZodValidationPipe(
        billingResourceIdSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    id: string,
    @Body(
      new ZodValidationPipe(
        supersedeModelTariffAssignmentSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    body: SupersedeModelTariffAssignmentInput,
    @Req() req: AuthenticatedRequest,
  ) {
    try {
      const actorId = req.rbacContext.userId;
      const correlationId = req.correlationId ?? "billing-pricing-request";
      const data = await this.commandBus.execute(
        new SupersedeModelTariffAssignmentCommand({
          ...body,
          assignmentId: id,
          actorId,
          correlationId,
        }),
      );
      return resultEnvelope(data);
    } catch (error) {
      mapModelPricingError(error, req);
    }
  }
}
