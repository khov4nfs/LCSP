import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import {
  MODEL_PRICING_REPOSITORY,
  type ModelPricingRepositoryPort,
} from "../../../domain/repositories/model-pricing.port.js";
import { validateModelTariffInput } from "../../mappers/validate-model-tariff-input.js";
import {
  toModelTariffSnapshotView,
  toModelTariffAssignmentView,
} from "../../mappers/model-pricing-view.mapper.js";
import { RuntimeModelAllowlistService } from "../../shared/runtime-model-allowlist.service.js";
import { ModelPricingCalculatorService } from "../../shared/model-pricing-calculator.service.js";
import { CreateModelTariffSnapshotCommand } from "./create-model-tariff-snapshot.command.js";
@CommandHandler(CreateModelTariffSnapshotCommand)
export class CreateModelTariffSnapshotHandler implements ICommandHandler<CreateModelTariffSnapshotCommand> {
  constructor(
    @Inject(MODEL_PRICING_REPOSITORY)
    private readonly repo: ModelPricingRepositoryPort,
    private readonly allowlist: RuntimeModelAllowlistService,
    private readonly calculator: ModelPricingCalculatorService,
  ) {}
  /**
   * Business purpose: Create an immutable model price and its effective assignment in a single Admin action.
   * Business rules:
   * - Reuse the model allowlist, exact integer rates and bucket completeness rules; no draft or client fingerprint is needed.
   * Execution flow: 1. Validate scope and rates. 2. Create snapshot/assignment atomically. 3. Project shared wire views.
   * Failure cases:
   * - Invalid prices, conflicting idempotency keys or overlapping intervals reject without changing active pricing.
   * Side effects:
   * - Persists snapshot, assignment and audit together; never changes a wallet or existing snapshot.
   */
  async execute({ input }: CreateModelTariffSnapshotCommand) {
    // The server owns normalized identity and publication fingerprint; no client-supplied actor is accepted.
    const result = await this.repo.createSnapshot({
      ...validateModelTariffInput(input, this.allowlist, this.calculator),
      // Immediate publication is resolved inside the locked persistence transaction.
      applyImmediately: input.applyImmediately,
      effectiveFrom: new Date(input.effectiveFrom),
      effectiveTo: input.effectiveTo ? new Date(input.effectiveTo) : null,
      replacesAssignmentId: input.replacesAssignmentId,
      idempotencyKey: input.idempotencyKey,
      auditReason: input.auditReason,
      actorId: input.actorId,
      correlationId: input.correlationId,
    });
    // Explicit projection keeps DB clock/internal persistence fields outside the strict API contract.
    return {
      snapshot: toModelTariffSnapshotView(result.snapshot),
      assignment: toModelTariffAssignmentView(
        result.assignment,
        result.dbUtcNow,
      ),
      auditEventId: result.auditEventId,
      idempotentReplay: result.idempotentReplay,
    };
  }
}
