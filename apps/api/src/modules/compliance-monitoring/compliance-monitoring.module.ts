import { Module } from "@nestjs/common";
import { CqrsModule } from "@nestjs/cqrs";

import { ConfigService } from "@nestjs/config";

import { RbacModule } from "../../platform/rbac/rbac.module.js";
import { AssessmentModule } from "../assessment/assessment.module.js";
import { GitHubIntegrationModule } from "../github-integration/github-integration.module.js";
import { ApproveChangeEventHandler } from "./application/commands/approve-change-event/approve-change-event.handler.js";
import { DismissChangeEventHandler } from "./application/commands/dismiss-change-event/dismiss-change-event.handler.js";
import { ChangeEventExecutorService } from "./application/services/change-event-executor.service.js";
import { ChangeEventPlannerService } from "./application/services/change-event-planner.service.js";
import { MonitorBudgetGuardService } from "./application/services/monitor-budget-guard.service.js";
import { ReassessmentCostEstimatorService } from "./application/services/reassessment-cost-estimator.service.js";
import { CreateComplianceMonitorHandler } from "./application/commands/create-compliance-monitor/create-compliance-monitor.handler.js";
import { PauseComplianceMonitorHandler } from "./application/commands/pause-compliance-monitor/pause-compliance-monitor.handler.js";
import { ResumeComplianceMonitorHandler } from "./application/commands/resume-compliance-monitor/resume-compliance-monitor.handler.js";
import { UpdateComplianceMonitorHandler } from "./application/commands/update-compliance-monitor/update-compliance-monitor.handler.js";
import { FreshnessProjectorService } from "./application/services/freshness-projector.service.js";
import { GetComplianceMonitorHandler } from "./application/queries/get-compliance-monitor/get-compliance-monitor.handler.js";
import { ListChangeEventsHandler } from "./application/queries/list-change-events/list-change-events.handler.js";
import { ListComplianceMonitorsHandler } from "./application/queries/list-compliance-monitors/list-compliance-monitors.handler.js";
import { RepositoryHeadObserverService } from "./application/services/repository-head-observer.service.js";
import {
  COMPLIANCE_MONITORING_CONFIG_KEY,
  COMPLIANCE_MONITORING_OPTIONS,
  type ComplianceMonitoringOptions,
} from "./config/compliance-monitoring.config.js";
import { MonitorPollRunner } from "./infrastructure/scheduling/monitor-poll.runner.js";
import { ComplianceMonitorController } from "./presentation/http/compliance-monitor.controller.js";

/**
 * Continuous compliance monitoring. The subscription API (this module's controller) is always available; the
 * background branch-head poll (`MonitorPollRunner`) only starts when `complianceMonitoring.enabled` is true.
 */
@Module({
  imports: [CqrsModule, RbacModule, GitHubIntegrationModule, AssessmentModule],
  controllers: [ComplianceMonitorController],
  providers: [
    CreateComplianceMonitorHandler,
    UpdateComplianceMonitorHandler,
    PauseComplianceMonitorHandler,
    ResumeComplianceMonitorHandler,
    GetComplianceMonitorHandler,
    ListComplianceMonitorsHandler,
    ListChangeEventsHandler,
    ApproveChangeEventHandler,
    DismissChangeEventHandler,
    FreshnessProjectorService,
    RepositoryHeadObserverService,
    ReassessmentCostEstimatorService,
    MonitorBudgetGuardService,
    ChangeEventExecutorService,
    ChangeEventPlannerService,
    MonitorPollRunner,
    {
      provide: COMPLIANCE_MONITORING_OPTIONS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): ComplianceMonitoringOptions =>
        config.getOrThrow<ComplianceMonitoringOptions>(
          COMPLIANCE_MONITORING_CONFIG_KEY,
        ),
    },
  ],
})
export class ComplianceMonitoringModule {}
