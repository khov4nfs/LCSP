import { Module } from "@nestjs/common";
import { CqrsModule } from "@nestjs/cqrs";

import { RbacModule } from "../../platform/rbac/rbac.module.js";
import { CreateComplianceMonitorHandler } from "./application/commands/create-compliance-monitor/create-compliance-monitor.handler.js";
import { PauseComplianceMonitorHandler } from "./application/commands/pause-compliance-monitor/pause-compliance-monitor.handler.js";
import { ResumeComplianceMonitorHandler } from "./application/commands/resume-compliance-monitor/resume-compliance-monitor.handler.js";
import { UpdateComplianceMonitorHandler } from "./application/commands/update-compliance-monitor/update-compliance-monitor.handler.js";
import { FreshnessProjectorService } from "./application/services/freshness-projector.service.js";
import { GetComplianceMonitorHandler } from "./application/queries/get-compliance-monitor/get-compliance-monitor.handler.js";
import { ListChangeEventsHandler } from "./application/queries/list-change-events/list-change-events.handler.js";
import { ListComplianceMonitorsHandler } from "./application/queries/list-compliance-monitors/list-compliance-monitors.handler.js";
import { ComplianceMonitorController } from "./presentation/http/compliance-monitor.controller.js";

/**
 * Continuous compliance monitoring. The subscription API (this module's controller) is always available; the
 * background runners added later are gated by `complianceMonitoring.enabled`.
 */
@Module({
  imports: [CqrsModule, RbacModule],
  controllers: [ComplianceMonitorController],
  providers: [
    CreateComplianceMonitorHandler,
    UpdateComplianceMonitorHandler,
    PauseComplianceMonitorHandler,
    ResumeComplianceMonitorHandler,
    GetComplianceMonitorHandler,
    ListComplianceMonitorsHandler,
    ListChangeEventsHandler,
    FreshnessProjectorService,
  ],
})
export class ComplianceMonitoringModule {}
