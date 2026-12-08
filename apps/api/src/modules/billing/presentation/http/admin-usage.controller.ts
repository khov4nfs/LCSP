import {
  Controller,
  Get,
  Query,
  UseGuards,
  Put,
  Body,
  Req,
} from "@nestjs/common";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { QueryBus } from "@nestjs/cqrs";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  BILLING_ERROR_CODES,
  adminUsageQuerySchema,
  usageAlertSettingsSchema,
  type UsageAlertSettings,
  type AdminUsageQuery,
} from "@lcsp/contracts/billing";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.ts";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { GetAdminUsageQuery } from "../../application/queries/get-admin-usage/get-admin-usage.query.js";

import { UsageAlertSettingsService } from "../../application/shared/usage-alert-settings.service.js";

@Controller("admin/usage")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.admin)
export class AdminUsageController {
  constructor(
    private readonly queries: QueryBus,
    private readonly alerts: UsageAlertSettingsService,
  ) {}
  /**
   * Business purpose: Return filtered Admin usage analytics in the canonical envelope.
   * Business rules:
   * - Class-level Admin RBAC and strict query validation apply.
   * Execution flow: 1. Validate filters. 2. Dispatch query. 3. Wrap response.
   * Failure cases:
   * - Validation, authorization and query failures retain shared problem responses.
   * Side effects:
   * - Read-only analytics queries.
   */
  @Get()
  async get(
    @Query(
      new ZodValidationPipe(
        adminUsageQuerySchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    filters: AdminUsageQuery,
  ) {
    return resultEnvelope(
      await this.queries.execute(new GetAdminUsageQuery(filters)),
    );
  }
  /**
   * Business purpose: Expose shared warning settings and current UTC-day usage to Admins.
   * Business rules:
   * - Class-level Admin RBAC protects this system-wide read.
   * Execution flow: 1. Delegate daily overview read. 2. Wrap canonical response.
   * Failure cases:
   * - Database or policy validation failures propagate through the global filter.
   * Side effects:
   * - Read-only service call.
   */
  @Get("alert-settings")
  async alertSettings() {
    return resultEnvelope(await this.alerts.overview());
  }
  /**
   * Business purpose: Accept an explicit versioned Admin warning-settings update.
   * Business rules:
   * - Class-level Admin RBAC and strict shared schema forbid unauthorized or extra input.
   * Execution flow: 1. Validate policy. 2. Delegate versioned save. 3. Wrap response.
   * Failure cases:
   * - Stale versions and validation failures return standard problem responses.
   * Side effects:
   * - Delegates a settings write only; no blocking or provider dispatch.
   */
  @Put("alert-settings")
  async saveAlertSettings(
    @Body(
      new ZodValidationPipe(
        usageAlertSettingsSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    input: UsageAlertSettings,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.alerts.save(
        input,
        req.correlationId ?? "usage-alert-settings",
      ),
    );
  }
}
