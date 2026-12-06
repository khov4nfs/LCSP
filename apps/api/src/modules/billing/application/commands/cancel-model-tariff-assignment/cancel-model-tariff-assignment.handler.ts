import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import {
  MODEL_PRICING_REPOSITORY,
  type ModelPricingRepositoryPort,
} from "../../../domain/repositories/model-pricing.port.js";
import { toModelTariffAssignmentView } from "../../mappers/model-pricing-view.mapper.js";
import { CancelModelTariffAssignmentCommand } from "./cancel-model-tariff-assignment.command.js";
@CommandHandler(CancelModelTariffAssignmentCommand)
export class CancelModelTariffAssignmentHandler implements ICommandHandler<CancelModelTariffAssignmentCommand> {
  constructor(
    @Inject(MODEL_PRICING_REPOSITORY)
    private readonly repo: ModelPricingRepositoryPort,
  ) {}
  /**
   * Business purpose: Withdraw an upcoming price period without deleting immutable price history.
   * Business rules:
   * - The transactional repository rechecks the version and database clock; already-cancelled requests are harmless replays.
   * Execution flow: 1. Delegate atomic cancellation and predecessor restoration. 2. Return the canonical assignment view.
   * Failure cases:
   * - Missing, stale or started periods fail through existing pricing errors.
   * Side effects:
   * - Delegates interval and audit writes; never changes rates or wallets.
   */
  async execute({ input }: CancelModelTariffAssignmentCommand) {
    // Use the transaction's time for the returned status so client clocks cannot decide cancellation eligibility.
    const result = await this.repo.cancelScheduledAssignment(input);
    return {
      assignment: toModelTariffAssignmentView(
        result.assignment,
        result.dbUtcNow,
      ),
      alreadyCancelled: result.alreadyCancelled,
    };
  }
}
