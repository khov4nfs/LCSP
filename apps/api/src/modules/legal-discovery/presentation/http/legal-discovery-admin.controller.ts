import { randomUUID } from "node:crypto";

import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  LEGAL_DISCOVERY_ERROR_CODES as Errors,
  alertListQuerySchema,
  candidateListQuerySchema,
  type AlertListQuery,
  type CandidateListQuery,
} from "@lcsp/contracts/legal-discovery";
import type { z } from "zod";

import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { LegalDiscoveryBackfillService } from "../../application/services/legal-discovery-backfill.service.js";
import { LegalDiscoveryIngestionService } from "../../application/services/legal-discovery-ingestion.service.js";
import { LegalDiscoveryReviewService } from "../../application/services/legal-discovery-review.service.js";

const validated = (schema: z.ZodTypeAny) =>
  new ZodValidationPipe(
    schema,
    Errors.REQUEST_INVALID,
    HttpStatus.UNPROCESSABLE_ENTITY,
  );

const decision = (id: string, req: AuthenticatedRequest) => ({
  actorId: req.rbacContext.userId,
  correlationId: req.correlationId || randomUUID(),
  id,
});

/** Administrator review of discovered candidates and library update alerts. */
@Controller("admin/legal-discovery")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.admin)
export class LegalDiscoveryAdminController {
  constructor(
    private readonly review: LegalDiscoveryReviewService,
    private readonly ingestion: LegalDiscoveryIngestionService,
    private readonly backfill: LegalDiscoveryBackfillService,
  ) {}

  /** Candidates found by discovery, newest first, optionally by status. */
  @Get("candidates")
  async candidates(
    @Query(validated(candidateListQuerySchema)) query: CandidateListQuery,
  ) {
    return resultEnvelope(await this.review.listCandidates(query));
  }

  /** Accept a candidate into the open library draft (never activates a version). */
  @Post("candidates/:id/approve")
  @HttpCode(HttpStatus.OK)
  async approve(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const { actorId, correlationId } = decision(id, req);
    return resultEnvelope(
      await this.review.approve({ candidateId: id, actorId, correlationId }),
    );
  }

  /** Drop a candidate. */
  @Post("candidates/:id/dismiss")
  @HttpCode(HttpStatus.OK)
  async dismiss(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const { actorId, correlationId } = decision(id, req);
    return resultEnvelope(
      await this.review.dismiss({ candidateId: id, actorId, correlationId }),
    );
  }

  /** Move a filtered-out candidate into the review queue. */
  @Post("candidates/:id/promote")
  @HttpCode(HttpStatus.OK)
  async promote(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const { actorId, correlationId } = decision(id, req);
    return resultEnvelope(
      await this.review.promote({ candidateId: id, actorId, correlationId }),
    );
  }

  /** Library documents whose legal effect or text changed at the official source. */
  @Get("alerts")
  async alerts(@Query(validated(alertListQuerySchema)) query: AlertListQuery) {
    return resultEnvelope(await this.review.listAlerts(query));
  }

  /** Mark an alert as seen. */
  @Post("alerts/:id/acknowledge")
  @HttpCode(HttpStatus.OK)
  async acknowledge(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const { actorId, correlationId } = decision(id, req);
    return resultEnvelope(
      await this.review.acknowledgeAlert({
        alertId: id,
        actorId,
        correlationId,
      }),
    );
  }

  /** Cursor and health of each discovery job per source. */
  @Get("sources/status")
  async sourceStatus() {
    const backfillEnabled = this.backfill.isEnabled();
    return resultEnvelope({
      ...(await this.ingestion.listJobStates({
        includeBackfill: backfillEnabled,
      })),
      backfillEnabled,
    });
  }

  /** Start, resume or restart the one-time VBPL backfill scan (only when the deployment enables it). */
  @Post("backfill/start")
  @HttpCode(HttpStatus.OK)
  async startBackfill(@Req() req: AuthenticatedRequest) {
    return resultEnvelope(
      await this.backfill.start({
        actorId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
      }),
    );
  }

  /** Stop the VBPL backfill scan; its place is kept. */
  @Post("backfill/stop")
  @HttpCode(HttpStatus.OK)
  async stopBackfill(@Req() req: AuthenticatedRequest) {
    return resultEnvelope(
      await this.backfill.stop({
        actorId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
      }),
    );
  }
}
