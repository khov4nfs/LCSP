import { Module } from "@nestjs/common";

import { LegalDiscoveryIngestionService } from "./application/services/legal-discovery-ingestion.service.js";
import { LegalDocumentObservationService } from "./application/services/legal-document-observation.service.js";
import { LegalDiscoveryWorkerController } from "./presentation/http/legal-discovery-worker.controller.js";

/** Automated legal discovery: watches official sources and surfaces candidates and alerts; never edits the library. */
@Module({
  controllers: [LegalDiscoveryWorkerController],
  providers: [LegalDiscoveryIngestionService, LegalDocumentObservationService],
  exports: [LegalDiscoveryIngestionService, LegalDocumentObservationService],
})
export class LegalDiscoveryModule {}
