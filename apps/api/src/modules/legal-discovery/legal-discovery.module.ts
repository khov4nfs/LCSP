import { Module } from "@nestjs/common";

import { OutboxModule } from "../../platform/outbox/outbox.module.js";
import { LegalSourceModule } from "../legal-source/legal-source.module.js";
import { LegalDiscoveryBackfillService } from "./application/services/legal-discovery-backfill.service.js";
import { LegalDiscoveryIngestionService } from "./application/services/legal-discovery-ingestion.service.js";
import { LegalDiscoveryReferenceService } from "./application/services/legal-discovery-reference.service.js";
import { LegalDiscoveryReviewService } from "./application/services/legal-discovery-review.service.js";
import { LegalDocumentObservationService } from "./application/services/legal-document-observation.service.js";
import { LegalDiscoveryReferenceRunner } from "./infrastructure/scheduling/legal-discovery-reference-runner.service.js";
import { LegalDiscoveryScheduler } from "./infrastructure/scheduling/legal-discovery-scheduler.service.js";
import { LegalDiscoveryAdminController } from "./presentation/http/legal-discovery-admin.controller.js";
import { LegalDiscoveryWorkerController } from "./presentation/http/legal-discovery-worker.controller.js";

/** Automated legal discovery: watches official sources and surfaces candidates and alerts; never edits the library. */
@Module({
  imports: [LegalSourceModule, OutboxModule],
  controllers: [LegalDiscoveryWorkerController, LegalDiscoveryAdminController],
  providers: [
    LegalDiscoveryBackfillService,
    LegalDiscoveryIngestionService,
    LegalDiscoveryReferenceService,
    LegalDiscoveryReviewService,
    LegalDocumentObservationService,
    LegalDiscoveryScheduler,
    LegalDiscoveryReferenceRunner,
  ],
  exports: [LegalDiscoveryIngestionService, LegalDocumentObservationService],
})
export class LegalDiscoveryModule {}
