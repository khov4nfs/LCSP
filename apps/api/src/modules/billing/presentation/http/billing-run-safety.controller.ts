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
  runSafetyOperationSchema,
  type RunSafetyOperation,
} from "@lcsp/contracts/billing";
import { WorkerApiKeyGuard } from "../../../../platform/rbac/guards/worker-api-key.guard.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { RunSafetyBudgetService } from "../../application/shared/run-safety-budget.service.js";

@Controller("internal/billing/run-safety")
@UseGuards(WorkerApiKeyGuard)
export class BillingRunSafetyController {
  constructor(private readonly runSafety: RunSafetyBudgetService) {}

  /**
   * Business purpose: Persist run call and token ceilings independently of billable wallet admission.
   * Business rules: Only the worker key may use a strictly validated operation; the service binds it to a real run.
   * Execution flow: 1. Validate the operation. 2. Apply it under a PostgreSQL run lock. 3. Return a result envelope.
   * Failure cases: Invalid identity, changed budget, exhausted limits and unavailable DB return a problem response.
   * Side effects: May reserve or reconcile a run safety attempt; never debits a wallet.
   */
  // Why: A worker-local SQLite run journal is lost when its container is replaced.
  // How: Route each bounded attempt through the server's serialized run budget service.
  // Invariant: This endpoint alone never grants a financial provider capability.
  @Post("operate")
  @HttpCode(HttpStatus.OK)
  async operate(
    @Body(
      new ZodValidationPipe(
        runSafetyOperationSchema,
        BILLING_ERROR_CODES.validationFailed,
      ),
    )
    body: RunSafetyOperation,
    @Headers("x-correlation-id") correlationId?: string,
  ) {
    return resultEnvelope(
      await this.runSafety.operate(body, correlationId ?? randomUUID()),
    );
  }
}
