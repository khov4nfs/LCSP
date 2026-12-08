import { Command } from "@nestjs/cqrs";
import type { CancelModelTariffAssignmentResponse } from "@lcsp/contracts/billing";
import type { CancelModelTariffAssignmentRepoInput } from "../../../domain/repositories/model-pricing.port.js";
// The controller supplies identity from Admin RBAC, never from the request body.
export class CancelModelTariffAssignmentCommand extends Command<CancelModelTariffAssignmentResponse> {
  constructor(public readonly input: CancelModelTariffAssignmentRepoInput) {
    super();
  }
}
