import { AiProviderAlertService } from "./application/services/ai-provider-alert.service.js";
import { AiProviderHistoryService } from "./application/services/ai-provider-history.service.js";
import {
  aiProviderHistoryRequestSchema,
  aiProviderEvidenceRequestSchema,
  type AiProviderHistoryRequest,
  type AiProviderEvidenceRequest,
} from "@lcsp/contracts/shared";
import { AiProviderMonitoringService } from "./application/services/ai-provider-monitoring.service.js";
import {
  aiProviderMonitoringWriteSchema,
  type AiProviderMonitoringWrite,
} from "@lcsp/contracts/shared";
import { AiProviderManagementService } from "./application/services/ai-provider-management.service.js";
import {
  aiProviderDiscoverySchema,
  type AiProviderDiscovery,
} from "@lcsp/contracts/shared";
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
  constructor(
    private readonly service: AiConfigurationService,
    private readonly providers: AiProviderManagementService,
    private readonly alerts: AiProviderAlertService,
    private readonly history: AiProviderHistoryService,
    private readonly monitoring: AiProviderMonitoringService,
  ) {}
  /**
   * Business purpose: Send an explicit Admin-requested current-quota warning email.
   * Business rules:
   * - Class-level Admin RBAC applies; the server owns recipient and current provider quota values.
   * Execution flow:
   * 1. Delegate the saved connection identity and return SMTP acknowledgement.
   * Failure cases:
   * - Ineligible connections and SMTP errors retain standard masked problems.
   * Side effects:
   * - One live provider quota read and one alert email; no model call or customer charge.
   */
  @Post("connections/:id/monitoring/test-email")
  async testMonitoringEmail(
    @Param("id") id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.alerts.testEmail(
        id,
        req.correlationId ?? "provider-test-email",
      ),
    );
  }
  /**
   * Business purpose: Let Admin inspect provider request evidence for the selected case.
   * Business rules:
   * - Admin RBAC and strict shared request validation apply; credentials never enter responses.
   * Execution flow:
   * 1. Validate the case/page selector and delegate bounded evidence inspection.
   * Failure cases:
   * - Unknown cases, unsupported providers and invalid evidence use standard problems.
   * Side effects:
   * - Provider metadata read and, for selection, a minimal audit artifact; no settlement or slot release.
   */
  @Post("connections/:id/evidence")
  async recordProviderEvidence(
    @Param("id") id: string,
    @Body(
      new ZodValidationPipe(
        aiProviderEvidenceRequestSchema,
        SHARED_ERROR_CODES.validationFailed,
      ),
    )
    body: AiProviderEvidenceRequest,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.history.evidence(
        id,
        body,
        req.user?.id ?? null,
        req.correlationId ?? "provider-evidence",
      ),
    );
  }
  /**
   * Business purpose: Let Admin inspect provider request evidence for the selected case.
   * Business rules:
   * - Admin RBAC and strict shared request validation apply; credentials never enter responses.
   * Execution flow:
   * 1. Validate the case/page selector and delegate bounded evidence inspection.
   * Failure cases:
   * - Unknown cases, unsupported providers and invalid evidence use standard problems.
   * Side effects:
   * - Provider metadata read and, for selection, a minimal audit artifact; no settlement or slot release.
   */
  @Post("connections/:id/requests")
  async providerRequests(
    @Param("id") id: string,
    @Body(
      new ZodValidationPipe(
        aiProviderHistoryRequestSchema,
        SHARED_ERROR_CODES.validationFailed,
      ),
    )
    body: AiProviderHistoryRequest,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.history.history(
        id,
        body,
        req.correlationId ?? "provider-history",
      ),
    );
  }
  /**
   * Business purpose: Manage the Admin's opt-in provider monitoring policy and safe status.
   * Business rules:
   * - Admin RBAC applies; shared strict validation prevents extra settings or secrets.
   * Execution flow:
   * 1. Delegate the saved connection's monitoring request and return its public view.
   * Failure cases:
   * - Missing connections, stale versions and invalid settings retain standard problem responses.
   * Side effects:
   * - Delegated monitoring metadata access only; no immediate email or model invocation.
   */
  @Put("connections/:id/monitoring")
  async saveProviderMonitoring(
    @Param("id") id: string,
    @Req() req: AuthenticatedRequest,
    @Body(
      new ZodValidationPipe(
        aiProviderMonitoringWriteSchema,
        SHARED_ERROR_CODES.validationFailed,
      ),
    )
    body: AiProviderMonitoringWrite,
  ) {
    return resultEnvelope(
      await this.monitoring.save(
        id,
        body,
        req.correlationId ?? "provider-monitoring",
      ),
    );
  }
  /**
   * Business purpose: Manage the Admin's opt-in provider monitoring policy and safe status.
   * Business rules:
   * - Admin RBAC applies; shared strict validation prevents extra settings or secrets.
   * Execution flow:
   * 1. Delegate the saved connection's monitoring request and return its public view.
   * Failure cases:
   * - Missing connections, stale versions and invalid settings retain standard problem responses.
   * Side effects:
   * - Delegated monitoring metadata access only; no immediate email or model invocation.
   */
  @Get("connections/:id/monitoring")
  async providerMonitoring(
    @Param("id") id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.monitoring.view(
        id,
        req.correlationId ?? "provider-monitoring",
      ),
    );
  }
  /**
   * Business purpose: Let Admin discover provider models before the initial configuration save.
   * Business rules:
   * - Admin RBAC and a strict credential-scoped draft schema apply.
   * Execution flow:
   * 1. Validate the draft and delegate metadata discovery.
   * Failure cases:
   * - Unsupported vendors and rejected credentials use masked standard problems.
   * Side effects:
   * - One provider metadata read; no persistence or inference.
   */
  @Post("providers/models")
  async providerModels(
    @Body(
      new ZodValidationPipe(
        aiProviderDiscoverySchema,
        SHARED_ERROR_CODES.validationFailed,
      ),
    )
    body: AiProviderDiscovery,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.providers.models(body, req.correlationId ?? "provider-models"),
    );
  }
  /**
   * Business purpose: Let Admin inspect actual saved provider quota.
   * Business rules:
   * - Admin RBAC applies and only a saved connection id is accepted.
   * Execution flow:
   * 1. Delegate account lookup and return normalized metadata.
   * Failure cases:
   * - Missing connections or upstream failures retain standard problems.
   * Side effects:
   * - One provider account read without inference or wallet changes.
   */
  @Post("connections/:id/account")
  async providerAccount(
    @Param("id") id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.providers.account(id, req.correlationId ?? "provider-account"),
    );
  }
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
