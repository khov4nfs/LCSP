import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import {
  BILLING_ERROR_CODES,
  workerRecoveryOperationSchema,
  type WorkerRecoveryOperation,
} from "@lcsp/contracts/billing";
import { WorkerApiKeyGuard } from "../../../../platform/rbac/guards/worker-api-key.guard.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { WorkerRecoveryArtifactService } from "../../application/shared/worker-recovery-artifact.service.js";

@Controller("internal/billing/recovery")
@UseGuards(WorkerApiKeyGuard)
export class BillingWorkerRecoveryController {
  constructor(private readonly recovery: WorkerRecoveryArtifactService) {}

  /**
   * Business purpose: Let a replacement worker recover encrypted billing material without a local database.
   * Business rules: Worker key and strict contract validation are required; server never decrypts worker content.
   * Execution flow: 1. Validate the request. 2. Check admission binding in the service. 3. Return standard result envelope.
   * Failure cases: Bad input, missing admission or mismatched identity returns a problem response.
   * Side effects: Reads or mutates server-owned PostgreSQL recovery artifacts.
   */
  // Why: The worker's local SQLite file cannot survive a container replacement without a volume.
  // How: Route bounded ciphertext operations through the authenticated NestJS persistence service.
  // Invariant: No public caller can access this route; settlement authority remains in billing handlers.
  @Post("operate")
  @HttpCode(HttpStatus.OK)
  async operate(
    @Body(
      new ZodValidationPipe(
        workerRecoveryOperationSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    body: WorkerRecoveryOperation,
    @Headers("x-correlation-id") correlationId?: string,
  ) {
    const result = await this.recovery.operate(
      body,
      correlationId ?? randomUUID(),
    );
    return resultEnvelope(result);
  }
}
