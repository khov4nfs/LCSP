import { Controller, Get, Header, UseGuards } from "@nestjs/common";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import { SystemMonitoringReader } from "../../infrastructure/persistence/system-monitoring.reader.js";

import { AgentRuntimeMonitoringReader } from "../../infrastructure/persistence/agent-runtime-monitoring.reader.js";

@Controller("admin/system-monitoring")
@UseGuards(RbacGuard)
export class AdminSystemMonitoringController {
  constructor(
    private readonly reader: SystemMonitoringReader,
    private readonly runtimeReader: AgentRuntimeMonitoringReader,
  ) {}

  // Keep host details Admin-only and prevent intermediary/browser caching.
  @Get()
  @Header("Cache-Control", "no-store")
  @RequireRoles(AUTH_USER_ROLES.admin)
  async getSnapshot() {
    // Independent sources fail independently: runtime data remains visible if host metrics fail.
    const [host, runtime] = await Promise.all([
      this.reader.read(),
      this.runtimeReader.read(),
    ]);
    return resultEnvelope({ ...host, runtime });
  }
}
