import {
  Body,
  Controller,
  Get,
  Put,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  aiConfigurationWriteSchema,
  aiConnectionCheckRequestSchema,
  type AiConnectionCheckRequest,
  SHARED_ERROR_CODES,
  type AiConfigurationWrite,
} from "@lcsp/contracts/shared";
import { resultEnvelope } from "../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../platform/http/pipes/zod-validation.pipe.js";
import { RequireRoles } from "../../platform/rbac/decorators/require-roles.decorator.js";
import { WorkerApiKeyGuard } from "../../platform/rbac/guards/worker-api-key.guard.js";
import { RbacGuard } from "../../platform/rbac/rbac.guard.js";
import type { AuthenticatedRequest } from "../../platform/rbac/interfaces/authenticated-request.interface.js";
import { AiConfigurationService } from "./ai-configuration.service.js";

@Controller("admin/ai-configuration")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.admin)
export class AiConfigurationController {
  constructor(private readonly service: AiConfigurationService) {}
  /**
   * Business purpose: Let Admin confirm actual generation from a saved model.
   * Business rules: Class-level Admin RBAC applies; only the saved model id is accepted.
   * Execution flow: 1. Authorize. 2. Delegate bounded inference. 3. Return safe status and timing.
   * Failure cases: Unknown models and provider failures retain masked standard responses.
   * Side effects: One provider inference, potentially billed by the provider; no customer debit.
   */
  @Post("models/:id/check")
  async checkModel(@Param("id") id: string, @Req() req: AuthenticatedRequest) {
    return resultEnvelope(
      await this.service.checkModel(id, req.correlationId ?? "ai-model-check"),
    );
  }
  /**
   * Business purpose: Let Admin inspect system models and configured-key presence.
   * Business rules:
   * - Only Admin may read this secret-free view.
   * Execution flow: 1. Apply RBAC. 2. Return safe settings in the result envelope.
   * Failure cases:
   * - Authorization/storage failures use the global problem filter.
   * Side effects:
   * - Read-only; never decrypts API keys.
   */
  @Get()
  get() {
    return resultEnvelope(this.service.view());
  }
  /**
   * Business purpose: Let Admin test draft endpoint/key values without saving system configuration.
   * Business rules:
   * - Class-level Admin RBAC and strict connection-only validation apply; credentials never enter the response.
   * Execution flow: 1. Validate the draft. 2. Delegate the read-only check. 3. Return safe status.
   * Failure cases:
   * - Invalid input, unauthorized callers and invalid targets retain the standard problem envelope.
   * Side effects:
   * - One provider models-list request; no persistence or model generation.
   */
  @Post("connections/check")
  async checkDraft(
    @Body(
      new ZodValidationPipe(
        aiConnectionCheckRequestSchema,
        SHARED_ERROR_CODES.validationFailed,
      ),
    )
    body: AiConnectionCheckRequest,
    @Req() req: AuthenticatedRequest,
  ) {
    // A draft diagnostic is separate from PUT and cannot mutate the running configuration.
    return resultEnvelope(
      await this.service.checkConnectionDraft(
        body,
        req.correlationId ?? "ai-draft-check",
      ),
    );
  }

  /**
   * Business purpose: Let Admin verify a saved provider connection without spending model tokens.
   * Business rules:
   * - Admin RBAC and the application endpoint validator apply before any credential is sent.
   * Execution flow: 1. Read connection id. 2. Delegate read-only check. 3. Return safe status.
   * Failure cases:
   * - Missing connection yields 404; remote failures return connected false without provider bodies.
   * Side effects:
   * - One external models-list request; no inference or price change.
   */
  @Post("connections/:id/check")
  async check(@Param("id") id: string, @Req() req: AuthenticatedRequest) {
    return resultEnvelope(
      await this.service.checkConnection(
        id,
        req.correlationId ?? "ai-connection-check",
      ),
    );
  }
  /**
   * Business purpose: Save the Admin's system AI configuration.
   * Business rules:
   * - Strict shared validation and Admin RBAC apply before persistence.
   * Execution flow: 1. Validate input. 2. Delegate encrypted save. 3. Return safe metadata.
   * Failure cases:
   * - Stale version and invalid configuration use standard problem envelopes.
   * Side effects:
   * - Persists settings through the application service; never echoes the submitted key.
   */
  @Put()
  async save(
    @Body(
      new ZodValidationPipe(
        aiConfigurationWriteSchema,
        SHARED_ERROR_CODES.validationFailed,
      ),
    )
    body: AiConfigurationWrite,
    @Req() req: AuthenticatedRequest,
  ) {
    // Browser-supplied key material is handled exclusively by the encrypted application boundary.
    return resultEnvelope(
      await this.service.save(body, req.correlationId ?? "ai-configuration"),
    );
  }
}
@Controller("internal/ai-configuration")
@UseGuards(WorkerApiKeyGuard)
export class AiConfigurationWorkerController {
  constructor(private readonly service: AiConfigurationService) {}
  /**
   * Business purpose: Deliver active configuration to authenticated workers.
   * Business rules:
   * - This secret-bearing route is internal, never proxied to browsers and never cached.
   * Execution flow: 1. Authenticate worker. 2. Disable caching. 3. Return decrypted runtime bundle.
   * Failure cases:
   * - Unconfigured or undecryptable credentials yield a masked service-unavailable problem.
   * Side effects:
   * - Decrypts configured keys for worker memory only.
   */
  @Get()
  get(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    // Intermediaries must not cache the credential bundle across workers or configuration updates.
    res.setHeader("Cache-Control", "no-store");
    return resultEnvelope(
      this.service.runtime(req.correlationId ?? "ai-runtime"),
    );
  }
}
