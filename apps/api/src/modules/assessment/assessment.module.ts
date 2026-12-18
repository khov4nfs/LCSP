import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { CqrsModule } from "@nestjs/cqrs";
import { RuntimeWriteFenceInterceptor } from "../../platform/runtime-events/runtime-write-fence.interceptor.js";
import { StorageModule } from "../../platform/storage/storage.module.js";
import { AnswerHumanRequestHandler } from "./application/commands/answer-human-request/answer-human-request.handler.js";
import { ControlAssessmentRuntimeHandler } from "./application/commands/control-assessment-runtime/control-assessment-runtime.handler.js";
import { PublishAgentStreamEventHandler } from "./application/commands/publish-agent-stream-event/publish-agent-stream-event.handler.js";
import { ASSESSMENT_RUNTIME_ERASURE } from "./application/ports/assessment-runtime-erasure.port.js";
// Why: the runtime-control query reads ownership through a persistence port after the refactor.
// How: bind the port to its Prisma implementation in this module's provider list.
// Invariant: the domain handler does not depend on Prisma directly.
import { ASSESSMENT_RUNTIME_CONTROL_OWNER } from "./application/ports/persistence/assessment-runtime-control-owner.port.js";
import { GetAssessmentReportHandler } from "./application/queries/get-assessment-report/get-assessment-report.handler.js";
import { GetHumanRequestsHandler } from "./application/queries/get-human-requests/get-human-requests.handler.js";
import { GetRepositorySetupHandler } from "./application/queries/get-repository-setup/get-repository-setup.handler.js";
import { GetRootControlHandler } from "./application/queries/get-root-control/get-root-control.handler.js";
import { GetRuntimeControlHandler } from "./application/queries/get-runtime-control/get-runtime-control.handler.js";
import { GetWorkspaceRuntimeHandler } from "./application/queries/get-workspace-runtime/get-workspace-runtime.handler.js";
import { AssessmentRootCapacityService } from "./application/services/assessment-root-capacity.service.js";
import { AssessmentDetailLoader } from "./infrastructure/persistence/assessment-detail.loader.js";
import { AssessmentHumanRequestSupport } from "./infrastructure/persistence/assessment-human-request-support.service.js";
import { AssessmentProvenanceLoader } from "./infrastructure/persistence/assessment-provenance.loader.js";
import { PrismaAssessmentRuntimeControlOwner } from "./infrastructure/persistence/prisma-assessment-runtime-control-owner.service.js";
import { AssessmentReportLoader } from "./infrastructure/persistence/assessment-report.loader.js";
import { AssessmentRepositorySetupLoader } from "./infrastructure/persistence/assessment-repository-setup.loader.js";
import { AssessmentSessionExportLoader } from "./infrastructure/persistence/assessment-session-export.loader.js";
import { AssessmentAgentLogExportLoader } from "./infrastructure/persistence/assessment-agent-log-export.loader.js";
import { AssessmentTrackingLoader } from "./infrastructure/persistence/assessment-tracking.loader.js";
import { AssessmentPdfRenderer } from "./infrastructure/report/assessment-pdf-renderer.service.js";
import { AgentServerAssessmentErasure } from "./infrastructure/runtime/agent-server-assessment-erasure.js";
import { AdminTrackingController } from "./presentation/http/admin-tracking.controller.js";
import { AssessmentArtifactController } from "./presentation/http/assessment-artifact.controller.js";
import { AssessmentHumanResolutionController } from "./presentation/http/assessment-human-resolution.controller.js";
import { AssessmentLegalSourceController } from "./presentation/http/assessment-legal-source.controller.js";
import { AssessmentProvenanceController } from "./presentation/http/assessment-provenance.controller.js";
import {
  AdminAssessmentRootCapacityController,
  AssessmentRootCapacityController,
} from "./presentation/http/assessment-root-capacity.controller.js";
import { AssessmentSessionExportController } from "./presentation/http/assessment-session-export.controller.js";
import { AssessmentAgentLogExportController } from "./presentation/http/assessment-agent-log-export.controller.js";
import { AssessmentTrackingController } from "./presentation/http/assessment-tracking.controller.js";
import { InternalAgentStreamController } from "./presentation/http/internal-agent-stream.controller.js";
import { InternalCodeImpactController } from "./presentation/http/internal-code-impact.controller.js";
import { PreparationActivityController } from "./presentation/http/preparation-activity.controller.js";
import { WorkspaceRuntimeEventsController } from "./presentation/http/workspace-runtime-events.controller.js";

import { WorkerApiKeyGuard } from "../../platform/rbac/guards/worker-api-key.guard.js";
import { RbacModule } from "../../platform/rbac/rbac.module.js";
import { AssessmentRuntimeControlService } from "../../platform/runtime-events/assessment-runtime-control.service.js";
import { AssessmentRuntimeEventService } from "../../platform/runtime-events/assessment-runtime-event.service.js";
import { AuditModule } from "../audit/audit.module.js";
import { BillingModule } from "../billing/billing.module.js";
import { ComplianceRuleSetModule } from "../compliance-rule-set/compliance-rule-set.module.js";
import { GitHubIntegrationModule } from "../github-integration/github-integration.module.js";
import { LegalSourceModule } from "../legal-source/legal-source.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { AcceptAssessmentEvidenceHandler } from "./application/commands/accept-assessment-evidence/accept-assessment-evidence.handler.js";
import { AcceptAssessmentFactHandler } from "./application/commands/accept-assessment-fact/accept-assessment-fact.handler.js";
import { ClaimAssessmentRootHandler } from "./application/commands/claim-assessment-root/claim-assessment-root.handler.js";
import { CompleteRepositorySetupHandler } from "./application/commands/complete-repository-setup/complete-repository-setup.handler.js";
import { CreateAssessmentHandler } from "./application/commands/create-assessment/create-assessment.handler.js";
import { DeleteAssessmentHandler } from "./application/commands/delete-assessment/delete-assessment.handler.js";
import { FinishAssessmentRootHandler } from "./application/commands/finish-assessment-root/finish-assessment-root.handler.js";
import { GenerateAssessmentFinalReportHandler } from "./application/commands/generate-assessment-final-report/generate-assessment-final-report.handler.js";
import { HeartbeatAssessmentRootHandler } from "./application/commands/heartbeat-assessment-root/heartbeat-assessment-root.handler.js";
import { OpenHumanRequestHandler } from "./application/commands/open-human-request/open-human-request.handler.js";
import { OpenHumanRequestsBatchHandler } from "./application/commands/open-human-request/open-human-requests-batch.handler.js";
import { ReconcileOrphanedAssessmentHandler } from "./application/commands/reconcile-orphaned-assessment/reconcile-orphaned-assessment.handler.js";
import { RecordRootActivityHandler } from "./application/commands/record-root-activity/record-root-activity.handler.js";
import { RemoveAssessmentRepositoryHandler } from "./application/commands/remove-assessment-repository/remove-assessment-repository.handler.js";
import { RenameAssessmentHandler } from "./application/commands/rename-assessment/rename-assessment.handler.js";
import { ReportUnresolvableHumanFactHandler } from "./application/commands/report-unresolvable-human-fact/report-unresolvable-human-fact.handler.js";
import { RequestAssessmentFinalizationHandler } from "./application/commands/request-assessment-finalization/request-assessment-finalization.handler.js";
import { StartRuleInvestigationHandler } from "./application/commands/start-rule-investigation/start-rule-investigation.handler.js";
import { SubmitAssessmentFinalReportHandler } from "./application/commands/submit-assessment-final-report/submit-assessment-final-report.handler.js";
import { SubmitRuleDecisionHandler } from "./application/commands/submit-rule-decision/submit-rule-decision.handler.js";
import { TransitionAssessmentLifecycleHandler } from "./application/commands/transition-lifecycle/transition-lifecycle.handler.js";
import { ASSESSMENT_BILLING_RETENTION } from "./application/ports/billing/assessment-billing-retention.port.js";
import { ASSESSMENT_REPOSITORY } from "./application/ports/persistence/assessment.repository.js";
import { GetAssessmentPinnedLegalSourceChunksHandler } from "./application/queries/get-assessment-pinned-legal-source-chunks/get-assessment-pinned-legal-source-chunks.handler.js";
import { GetAssessmentPinnedLegalSourceOriginalHandler } from "./application/queries/get-assessment-pinned-legal-source-original/get-assessment-pinned-legal-source-original.handler.js";
import { GetAssessmentHandler } from "./application/queries/get-assessment/get-assessment.handler.js";
import { GetPinnedLegalSourceTextHandler } from "./application/queries/get-pinned-legal-source-text/get-pinned-legal-source-text.handler.js";
import { GetPinnedRuleSetHandler } from "./application/queries/get-pinned-rule-set/get-pinned-rule-set.handler.js";
import { GetRootContextHandler } from "./application/queries/get-root-context/get-root-context.handler.js";
import { GetRuleDecisionHandler } from "./application/queries/get-rule-decision/get-rule-decision.handler.js";
import { ListAssessmentEventsHandler } from "./application/queries/list-assessment-events/list-assessment-events.handler.js";
import { ListAssessmentsHandler } from "./application/queries/list-assessments/list-assessments.handler.js";
import { SearchPinnedLegalSourceHandler } from "./application/queries/search-pinned-legal-source/search-pinned-legal-source.handler.js";
import { AssessmentCompletionGate } from "./application/services/assessment-completion-gate.service.js";
import { AssessmentEventAppender } from "./application/services/assessment-event-appender.service.js";
import { AssessmentEvidenceInvalidation } from "./application/services/assessment-evidence-invalidation.service.js";
import { AssessmentLifecycleCoordinator } from "./application/services/assessment-lifecycle-coordinator.service.js";
import { AssessmentRepositoryProfileService } from "./application/services/assessment-repository-profile.service.js";
import { AssessmentRuleAuditService } from "./application/services/assessment-rule-audit.service.js";
import { AssessmentRuntimeAuthority } from "./application/services/assessment-runtime-authority.service.js";
import { AssessmentRuntimePreparation } from "./application/services/assessment-runtime-preparation.service.js";
import { RuleSetAdmissionService } from "./application/services/rule-set-admission.service.js";
import { EvidenceRevalidationService } from "./application/services/evidence-revalidation.service.js";
import { DecisionTechnicalManifestLoader } from "./application/services/decision-technical-manifest.loader.js";
import { GraphCodeImpactExpander } from "./application/services/graph-code-impact-expander.service.js";
import { ReassessmentCodeImpactService } from "./application/services/reassessment-code-impact.service.js";
import { CodeImpactGraphService } from "./application/services/code-impact-graph.service.js";
import { CodeImpactArchiveService } from "./application/services/code-impact-archive.service.js";
import { CODE_IMPACT_EXPANDER } from "./domain/code-impact.js";
import { ReassessmentConfirmService } from "./application/services/reassessment-confirm.service.js";
import { ReassessmentDecisionReuseService } from "./application/services/reassessment-decision-reuse.service.js";
import { ReassessmentLegalImpactService } from "./application/services/reassessment-legal-impact.service.js";
import { ReassessmentLineageService } from "./application/services/reassessment-lineage.service.js";
import { ReassessmentOptionsService } from "./application/services/reassessment-options.service.js";
import { ReassessmentPlanService } from "./application/services/reassessment-plan.service.js";
import { ReassessmentShadowService } from "./application/services/reassessment-shadow.service.js";
import { AdminReassessmentShadowController } from "./presentation/http/admin-reassessment-shadow.controller.js";
import { AssessmentReassessmentController } from "./presentation/http/assessment-reassessment.controller.js";
import { AssessmentComparisonController } from "./presentation/http/assessment-comparison.controller.js";
import { AssessmentComparisonService } from "./application/services/assessment-comparison.service.js";
import { AssessmentReassessmentHistoryService } from "./application/services/assessment-reassessment-history.service.js";
import { AssessmentComparisonSnapshotLoader } from "./infrastructure/persistence/assessment-comparison-snapshot.loader.js";
import { PrismaAssessmentBillingRetention } from "./infrastructure/billing/prisma-assessment-billing-retention.js";
import { AssessmentCaseSupport } from "./infrastructure/persistence/assessment-case-support.service.js";
import { PrismaAssessmentRepository } from "./infrastructure/persistence/prisma-assessment.repository.js";
import { AdminAssessmentBudgetController } from "./presentation/http/admin-assessment-budget.controller.js";
import { AssessmentDomainController } from "./presentation/http/assessment-domain.controller.js";
import { AssessmentRuleAuditController } from "./presentation/http/assessment-rule-audit.controller.js";
import { AssessmentRuntimeControlController } from "./presentation/http/assessment-runtime-control.controller.js";
import { AssessmentController } from "./presentation/http/assessment.controller.js";

/**
 * Wires RBAC-protected assessment commands and queries to Prisma-backed persistence and HTTP endpoints.
 */
@Module({
  imports: [
    CqrsModule,
    RbacModule,
    AuditModule,
    BillingModule,
    ComplianceRuleSetModule,
    GitHubIntegrationModule,
    LegalSourceModule,
    NotificationsModule,
    StorageModule,
  ],
  controllers: [
    PreparationActivityController,
    AssessmentRootCapacityController,
    AdminAssessmentRootCapacityController,
    InternalAgentStreamController,
    // Worker archive read and result hand-off for the Graphify code impact job (Stage B).
    InternalCodeImpactController,
    AssessmentRuntimeControlController,
    AdminAssessmentBudgetController,
    AssessmentController,
    AssessmentRuleAuditController,
    AssessmentReassessmentController,
    // Phase 2 uses the same customer guard and report authority as the existing assessment routes.
    AssessmentComparisonController,
    WorkspaceRuntimeEventsController,
    AssessmentDomainController,
    AssessmentHumanResolutionController,
    AssessmentArtifactController,
    AssessmentProvenanceController,
    AssessmentLegalSourceController,
    AssessmentSessionExportController,
    AssessmentAgentLogExportController,
    AssessmentTrackingController,
    AdminTrackingController,
    // Admin read of the shadow gate that decides whether code reuse may leave SHADOW mode.
    AdminReassessmentShadowController,
  ],
  providers: [
    AssessmentRootCapacityService,
    { provide: APP_INTERCEPTOR, useClass: RuntimeWriteFenceInterceptor },
    PublishAgentStreamEventHandler,
    AssessmentRuntimeControlService,
    AssessmentTrackingLoader,
    GetRuntimeControlHandler,
    GetRootControlHandler,
    ControlAssessmentRuntimeHandler,
    AssessmentLifecycleCoordinator,
    AssessmentEventAppender,
    AssessmentRuntimeAuthority,
    RuleSetAdmissionService,
    ReassessmentPlanService,
    ReassessmentConfirmService,
    // Preview and confirmation share the same legal projection and reuse eligibility.
    ReassessmentLegalImpactService,
    ReassessmentDecisionReuseService,
    // SHADOW evaluation of code reuse: records would-reuse rules at confirm, compares them after the real audit.
    ReassessmentShadowService,
    EvidenceRevalidationService,
    // Code impact: behavioural changes are narrowed by a cached Graphify analysis once it is RESOLVED (Stage B).
    ReassessmentCodeImpactService,
    DecisionTechnicalManifestLoader,
    { provide: CODE_IMPACT_EXPANDER, useClass: GraphCodeImpactExpander },
    // Graph impact cache + worker command, and the worker's analysis-scoped commit archive read.
    CodeImpactGraphService,
    CodeImpactArchiveService,
    ReassessmentLineageService,
    ReassessmentOptionsService,
    AssessmentRuntimePreparation,
    AssessmentRuleAuditService,
    AssessmentCaseSupport,
    AssessmentEvidenceInvalidation,
    AssessmentRepositoryProfileService,
    AssessmentCompletionGate,
    AssessmentHumanRequestSupport,
    PrismaAssessmentRuntimeControlOwner,
    {
      provide: ASSESSMENT_RUNTIME_CONTROL_OWNER,
      useExisting: PrismaAssessmentRuntimeControlOwner,
    },
    AnswerHumanRequestHandler,
    GetHumanRequestsHandler,
    AcceptAssessmentEvidenceHandler,
    AcceptAssessmentFactHandler,
    ClaimAssessmentRootHandler,
    FinishAssessmentRootHandler,
    GenerateAssessmentFinalReportHandler,
    RequestAssessmentFinalizationHandler,
    SubmitAssessmentFinalReportHandler,
    HeartbeatAssessmentRootHandler,
    OpenHumanRequestHandler,
    OpenHumanRequestsBatchHandler,
    ReportUnresolvableHumanFactHandler,
    RecordRootActivityHandler,
    StartRuleInvestigationHandler,
    SubmitRuleDecisionHandler,
    GetPinnedRuleSetHandler,
    GetPinnedLegalSourceTextHandler,
    SearchPinnedLegalSourceHandler,
    GetAssessmentPinnedLegalSourceChunksHandler,
    GetAssessmentPinnedLegalSourceOriginalHandler,
    GetRootContextHandler,
    GetRuleDecisionHandler,
    AssessmentRuntimeEventService,
    WorkerApiKeyGuard,
    CreateAssessmentHandler,
    TransitionAssessmentLifecycleHandler,
    CompleteRepositorySetupHandler,
    RemoveAssessmentRepositoryHandler,
    DeleteAssessmentHandler,
    ReconcileOrphanedAssessmentHandler,
    AgentServerAssessmentErasure,
    {
      provide: ASSESSMENT_RUNTIME_ERASURE,
      useExisting: AgentServerAssessmentErasure,
    },
    RenameAssessmentHandler,
    GetAssessmentHandler,
    ListAssessmentEventsHandler,
    GetWorkspaceRuntimeHandler,
    AssessmentDetailLoader,
    AssessmentReportLoader,
    AssessmentComparisonSnapshotLoader,
    AssessmentComparisonService,
    AssessmentReassessmentHistoryService,
    AssessmentProvenanceLoader,
    AssessmentPdfRenderer,
    AssessmentSessionExportLoader,
    AssessmentAgentLogExportLoader,
    AssessmentRepositorySetupLoader,
    GetRepositorySetupHandler,
    GetAssessmentReportHandler,
    ListAssessmentsHandler,
    PrismaAssessmentRepository,
    {
      provide: ASSESSMENT_REPOSITORY,
      useExisting: PrismaAssessmentRepository,
    },
    PrismaAssessmentBillingRetention,
    {
      provide: ASSESSMENT_BILLING_RETENTION,
      useExisting: PrismaAssessmentBillingRetention,
    },
  ],
  // Continuous monitoring proposes and starts reassessments through the same preview and confirm services.
  // Monitoring requests an existing shadow comparison once its run reaches a terminal state.
  exports: [
    ReassessmentPlanService,
    ReassessmentConfirmService,
    ReassessmentShadowService,
  ],
})
export class AssessmentModule {}
