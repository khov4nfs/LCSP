import {
  Controller,
  Header,
  Sse,
  UseGuards,
  type MessageEvent,
} from "@nestjs/common";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { map, takeUntil, timer, type Observable } from "rxjs";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import { WorkflowMonitoringService } from "../../application/services/workflow-monitoring.service.js";

@Controller("admin/workflow-monitoring")
@UseGuards(RbacGuard)
export class AdminWorkflowMonitoringController {
  constructor(private readonly monitoring: WorkflowMonitoringService) {}

  // Bound each SSE session so reconnects re-check session and Admin authority.
  @Sse("stream")
  @Header("Cache-Control", "no-store")
  @RequireRoles(AUTH_USER_ROLES.admin)
  getStream(): Observable<MessageEvent> {
    return this.monitoring.stream.pipe(
      takeUntil(timer(60_000)),
      map((data) => ({ data })),
    );
  }
}
