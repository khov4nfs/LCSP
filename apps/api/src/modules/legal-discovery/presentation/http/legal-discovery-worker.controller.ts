import { randomUUID } from "node:crypto";

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  LEGAL_DISCOVERY_ERROR_CODES as Errors,
  discoveryPageRequestSchema,
  jobFailureRequestSchema,
  jobStateQuerySchema,
  jobSuccessRequestSchema,
  libraryDocumentsQuerySchema,
  observationRequestSchema,
  type DiscoveryPageRequest,
  type JobFailureRequest,
  type JobStateQuery,
  type JobSuccessRequest,
  type LibraryDocumentsQuery,
  type ObservationRequest,
} from "@lcsp/contracts/legal-discovery";
import type { z } from "zod";

import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { WorkerApiKeyGuard } from "../../../../platform/rbac/guards/worker-api-key.guard.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { LegalDiscoveryIngestionService } from "../../application/services/legal-discovery-ingestion.service.js";
import { LegalDocumentObservationService } from "../../application/services/legal-document-observation.service.js";

const validated = (schema: z.ZodTypeAny) =>
  new ZodValidationPipe(
    schema,
    Errors.REQUEST_INVALID,
    HttpStatus.UNPROCESSABLE_ENTITY,
  );

const correlationOf = (req: AuthenticatedRequest) =>
  req.correlationId || randomUUID();

/** Worker-authenticated hand-off between the discovery runtime and the API. Nothing here writes the library. */
@Controller("internal/legal-discovery")
@UseGuards(WorkerApiKeyGuard)
export class LegalDiscoveryWorkerController {
  constructor(
    private readonly ingestion: LegalDiscoveryIngestionService,
    private readonly observations: LegalDocumentObservationService,
  ) {}

  /** The worker reads where its job should resume. */
  @Get("job-state")
  async jobState(@Query(validated(jobStateQuerySchema)) query: JobStateQuery) {
    return resultEnvelope(
      await this.ingestion.getJobState(query.source, query.jobKind),
    );
  }

  /** The worker posts one page of scored candidates together with the job's next cursor. */
  @Post("pages")
  @HttpCode(HttpStatus.OK)
  async page(
    @Body(validated(discoveryPageRequestSchema)) body: DiscoveryPageRequest,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.ingestion.recordPage({
        ...body,
        correlationId: correlationOf(req),
      }),
    );
  }

  /** The worker reports that a job failed; its cursor does not move. */
  @Post("failures")
  @HttpCode(HttpStatus.OK)
  async failure(
    @Body(validated(jobFailureRequestSchema)) body: JobFailureRequest,
  ) {
    await this.ingestion.recordFailure(body);
    return resultEnvelope({});
  }

  /** The worker reports that a job finished without anything to record; the cursor does not move. */
  @Post("successes")
  @HttpCode(HttpStatus.OK)
  async success(
    @Body(validated(jobSuccessRequestSchema)) body: JobSuccessRequest,
  ) {
    await this.ingestion.recordSuccess(body);
    return resultEnvelope({});
  }

  /** The worker asks which library documents to re-check for a source. */
  @Get("library-documents")
  async libraryDocuments(
    @Query(validated(libraryDocumentsQuerySchema)) query: LibraryDocumentsQuery,
  ) {
    return resultEnvelope(
      await this.ingestion.listLibraryDocumentsForCheck(query.source),
    );
  }

  /** The worker reports the current official state of one library document. */
  @Post("observations")
  @HttpCode(HttpStatus.OK)
  async observation(
    @Body(validated(observationRequestSchema)) body: ObservationRequest,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.observations.record({
        ...body,
        correlationId: correlationOf(req),
      }),
    );
  }
}
