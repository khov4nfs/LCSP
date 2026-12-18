import { Controller, Get, UseGuards } from "@nestjs/common";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { ReassessmentShadowService } from "../../application/services/reassessment-shadow.service.js";

/** Admin-only transport for the shadow gate of incremental code reuse; all business logic lives in the service. */
@Controller("admin/reassessments")
@UseGuards(RbacGuard)
export class AdminReassessmentShadowController {
  constructor(private readonly shadow: ReassessmentShadowService) {}

  /**
   * Business purpose: Let an administrator see whether incremental code reuse is safe enough to enforce.
   * Business rules: Admin-only; the figures cover every customer's shadow-mode reassessments and carry no customer data.
   * Execution flow: 1. Delegate to the shadow service, which compares finished real audits first.
   * Failure cases: Customers receive 403 from the RBAC guard; there is no domain failure (no data gives zeros and nulls).
   * Side effects: May finalize unresolved shadow comparisons; otherwise read-only.
   */
  @Get("shadow-metrics")
  @RequireRoles(AUTH_USER_ROLES.admin)
  async shadowMetrics() {
    return resultEnvelope(await this.shadow.getMetrics());
  }
}
