import { ResumeRuleSetPreparationHandler } from "./application/commands/resume-rule-set-preparation/resume-rule-set-preparation.handler.js";
import { SourceReviewHandler } from "./application/commands/source-review/source-review.handler.js";
// Diagnostic startup is a separate command lifecycle from source review mutations.
import { StartClaimDiscoveryDiagnosticHandler } from "./application/commands/source-review/start-claim-discovery-diagnostic.handler.js";
import { Module } from "@nestjs/common";
import { ClaimInventoryHandler } from "./application/commands/claim-inventory/claim-inventory.handler.js";
import { LegalSourceModule } from "../legal-source/legal-source.module.js";
import { CqrsModule } from "@nestjs/cqrs";
import { RbacModule } from "../../platform/rbac/rbac.module.js";
import { ComplianceRuleSetAdminController } from "./presentation/http/compliance-rule-set-admin.controller.js";
import { PreparationSourceAnalysisReadService } from "./infrastructure/persistence/preparation-source-analysis-read.service.js";
import { PreparationGeneratedCatalogReadService } from "./infrastructure/persistence/preparation-generated-catalog-read.service.js";
import { RuleCatalogGroupsService } from "./infrastructure/persistence/rule-catalog-groups.service.js";
import { ListComplianceRuleSetHistoryHandler } from "./application/queries/list-compliance-rule-set-history/list-compliance-rule-set-history.handler.js";
import { ComplianceRuleSetHistoryLoader } from "./infrastructure/persistence/compliance-rule-set-history.loader.js";

import { OutboxModule } from "../../platform/outbox/outbox.module.js";
import { ClaimRuleSetPreparationHandler } from "./application/commands/claim-rule-set-preparation/claim-rule-set-preparation.handler.js";
import { FailRuleSetPreparationHandler } from "./application/commands/fail-rule-set-preparation/fail-rule-set-preparation.handler.js";
import { RetryRuleSetPreparationHandler } from "./application/commands/retry-rule-set-preparation/retry-rule-set-preparation.handler.js";
import { StartRuleSetPreparationHandler } from "./application/commands/start-rule-set-preparation/start-rule-set-preparation.handler.js";
import { PrepareCurrentRuleSetHandler } from "./application/commands/prepare-current-rule-set/prepare-current-rule-set.handler.js";
import { SubmitComplianceRuleSetHandler } from "./application/commands/submit-compliance-rule-set/submit-compliance-rule-set.handler.js";
import { CancelRuleSetPreparationHandler } from "./application/commands/cancel-rule-set-preparation/cancel-rule-set-preparation.handler.js";
import { GetActiveComplianceRuleSetHandler } from "./application/queries/get-active-compliance-rule-set/get-active-compliance-rule-set.handler.js";
import { GetComplianceRuleSetVersionHandler } from "./application/queries/get-compliance-rule-set-version/get-compliance-rule-set-version.handler.js";
import { GetComplianceRuleSetResultHandler } from "./application/queries/get-compliance-rule-set-result/get-compliance-rule-set-result.handler.js";
import { GetComplianceRuleSetDiffHandler } from "./application/queries/get-compliance-rule-set-diff/get-compliance-rule-set-diff.handler.js";
import { ComplianceRuleSetDiffLoader } from "./infrastructure/persistence/compliance-rule-set-diff.loader.js";
import { ValidateComplianceRuleSetHandler } from "./application/commands/validate-compliance-rule-set/validate-compliance-rule-set.handler.js";
import { LegalSourceSnapshotLoader } from "./infrastructure/persistence/legal-source-snapshot.service.js";
import { ComplianceRuleSetActivation } from "./infrastructure/persistence/compliance-rule-set-activation.service.js";
import { ComplianceRuleSetReadModelLoader } from "./infrastructure/persistence/compliance-rule-set-read-model.service.js";
import { LegalSourceActivatedConsumer } from "./infrastructure/messaging/legal-source-activated.consumer.js";
import { ComplianceRuleSetController } from "./presentation/http/compliance-rule-set.controller.js";
import { AgentServerPreparationControl } from "./infrastructure/runtime/agent-server-preparation-control.js";
import { PreparationCancellationService } from "./infrastructure/runtime/preparation-cancellation.service.js";
import { SelectedPreparationDeadlineService } from "./infrastructure/runtime/selected-preparation-deadline.service.js";
import { ReactivateComplianceRuleSetHandler } from "./application/commands/reactivate-compliance-rule-set/reactivate-compliance-rule-set.handler.js";
import { AssessmentRuleLineageService } from "./application/services/assessment-rule-lineage.service.js";
import { LegalDependencyManifestService } from "./application/services/legal-dependency-manifest.service.js";
import { LegalChangeAnalyzerService } from "./application/services/legal-change-analyzer.service.js";
import { RuleSetRuleInputsLoader } from "./infrastructure/persistence/rule-set-rule-inputs.loader.js";

/**
 * Source activation and an explicit Admin action start Rule Set Preparation; only a validated
 * result becomes the shared ACTIVE rule set. Other modules use its public queries.
 */
@Module({
  imports: [CqrsModule, OutboxModule, RbacModule, LegalSourceModule],
  controllers: [ComplianceRuleSetController, ComplianceRuleSetAdminController],
  providers: [
    // Both comparison and admin review use the same published rule-set inputs and lineage ledger.
    RuleSetRuleInputsLoader,
    AssessmentRuleLineageService,
    // Assessments freeze the same legal projection that reassessment later compares.
    LegalDependencyManifestService,
    LegalChangeAnalyzerService,
    ClaimInventoryHandler,
    SourceReviewHandler,
    StartClaimDiscoveryDiagnosticHandler,
    LegalSourceSnapshotLoader,
    ListComplianceRuleSetHistoryHandler,
    ComplianceRuleSetHistoryLoader,
    ComplianceRuleSetActivation,
    PreparationSourceAnalysisReadService,
    PreparationGeneratedCatalogReadService,
    RuleCatalogGroupsService,
    ReactivateComplianceRuleSetHandler,
    ComplianceRuleSetReadModelLoader,
    StartRuleSetPreparationHandler,
    PrepareCurrentRuleSetHandler,
    RetryRuleSetPreparationHandler,
    ResumeRuleSetPreparationHandler,
    LegalSourceActivatedConsumer,
    ClaimRuleSetPreparationHandler,
    FailRuleSetPreparationHandler,
    SubmitComplianceRuleSetHandler,
    CancelRuleSetPreparationHandler,
    AgentServerPreparationControl,
    // Why: Pending cancellation must survive API restarts and be retried outside DB transactions.
    // How: This provider polls committed CANCEL_REQUESTED runs and closes them after native acknowledgement.
    // Invariant: RUNNING work is never marked CANCELLED before the runtime stop is known.
    PreparationCancellationService,
    SelectedPreparationDeadlineService,
    ValidateComplianceRuleSetHandler,
    GetActiveComplianceRuleSetHandler,
    GetComplianceRuleSetVersionHandler,
    GetComplianceRuleSetResultHandler,
    GetComplianceRuleSetDiffHandler,
    ComplianceRuleSetDiffLoader,
  ],
  exports: [
    ComplianceRuleSetActivation,
    LegalSourceSnapshotLoader,
    AssessmentRuleLineageService,
    LegalDependencyManifestService,
    LegalChangeAnalyzerService,
    RuleSetRuleInputsLoader,
  ],
})
export class ComplianceRuleSetModule {}
