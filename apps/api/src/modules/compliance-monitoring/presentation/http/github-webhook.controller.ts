import { randomUUID } from "node:crypto";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  COMPLIANCE_MONITORING_ACTIONS,
  COMPLIANCE_MONITORING_ERROR_CODES,
  GITHUB_WEBHOOK_DELIVERY_OUTCOMES,
} from "@lcsp/contracts/compliance-monitoring";
import {
  Controller,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";

import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { RequireActions } from "../../../../platform/rbac/decorators/require-actions.decorator.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { GithubWebhookIngress } from "../../infrastructure/security/github-webhook-ingress.js";

const monitorIdPipe = new ZodValidationPipe(
  z.uuid(),
  COMPLIANCE_MONITORING_ERROR_CODES.REQUEST_INVALID,
  HttpStatus.UNPROCESSABLE_ENTITY,
);

@Controller("compliance-monitors")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.customer)
@RequireActions(COMPLIANCE_MONITORING_ACTIONS.manage)
export class ComplianceMonitorWebhookSecretController {
  constructor(private readonly ingress: GithubWebhookIngress) {}

  /**
   * Business purpose: Give the monitor owner a one-time signing secret to register with GitHub.
   * Business rules:
   * - The owner comes from RBAC. The response must never be cached.
   * Execution flow:
   * 1. Validate the monitor identifier and rotate its secret for the authenticated owner.
   * 2. Return the one-time secret.
   * Failure cases:
   * - Foreign or missing monitors return 404.
   * Side effects:
   * - Replaces the encrypted secret.
   */
  @Post(":monitorId/webhook-secret")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  async rotate(
    @Param("monitorId", monitorIdPipe) monitorId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.ingress.rotateSecret({
        monitorId,
        ownerId: req.rbacContext.userId,
        correlationId: req.correlationId || randomUUID(),
      }),
    );
  }
}

@Controller("integrations/github/webhooks")
export class GithubWebhookController {
  constructor(private readonly ingress: GithubWebhookIngress) {}

  /**
   * Business purpose: Acknowledge GitHub hint deliveries while keeping all verification inside the ingress service.
   * Business rules:
   * - Signed payloads use the original bytes and ignored deliveries return HTTP 204.
   * Execution flow:
   * 1. Pass the raw JSON body and GitHub headers to the ingress service.
   * 2. Return the outcome envelope, or 204 when there was nothing to acknowledge.
   * Failure cases:
   * - The ingress service returns a shared problem on failure.
   * Side effects:
   * - May wake polling through the ingress service.
   */
  @Post(":monitorId")
  @HttpCode(HttpStatus.OK)
  async receive(
    @Param("monitorId", monitorIdPipe) monitorId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) response: Response,
    @Headers("x-hub-signature-256") signature?: string,
    @Headers("x-github-event") event = "",
    @Headers("x-github-delivery") deliveryId = "",
  ) {
    const outcome = await this.ingress.receive({
      monitorId,
      signature,
      event,
      deliveryId,
      sourceIp: req.ip ?? req.socket.remoteAddress ?? "",
      correlationId:
        response.getHeader("x-correlation-id")?.toString() || randomUUID(),
      rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      now: new Date(),
    });
    if (outcome === GITHUB_WEBHOOK_DELIVERY_OUTCOMES.IGNORED) {
      response.status(HttpStatus.NO_CONTENT);
      return;
    }
    return resultEnvelope({ outcome });
  }
}
