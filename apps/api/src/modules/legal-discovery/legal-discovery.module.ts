import { Module } from "@nestjs/common";

import { LegalSourceModule } from "../legal-source/legal-source.module.js";
import { LegalDiscoveryIngestionService } from "./application/services/legal-discovery-ingestion.service.js";
import { LegalDiscoveryReviewService } from "./application/services/legal-discovery-review.service.js";
import { LegalDocumentObservationService } from "./application/services/legal-document-observation.service.js";
import { LegalDiscoveryAdminController } from "./presentation/http/legal-discovery-admin.controller.js";
import { LegalDiscoveryWorkerController } from "./presentation/http/legal-discovery-worker.controller.js";

/** Automated legal discovery: watches official sources and surfaces candidates and alerts; never edits the library. */
@Module({
  imports: [LegalSourceModule],
  controllers: [LegalDiscoveryWorkerController, LegalDiscoveryAdminController],
  providers: [
    LegalDiscoveryIngestionService,
    LegalDiscoveryReviewService,
    LegalDocumentObservationService,
  ],
  exports: [LegalDiscoveryIngestionService, LegalDocumentObservationService],
})
export class LegalDiscoveryModule {}
