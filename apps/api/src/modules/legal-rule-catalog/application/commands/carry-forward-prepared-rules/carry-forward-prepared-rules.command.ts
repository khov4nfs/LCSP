import { Command } from "@nestjs/cqrs";
import type {
  CarryForwardReport,
  CarryForwardRequest,
} from "@lcsp/contracts/legal-rule-catalog";

// Why: Carrying results onto a draft must keep the target catalog, the Admin and the correlation together.
// How: The typed command groups the validated request with the catalog named in the URL.
// Invariant: Dry-run and write paths share the same handler classification.
export class CarryForwardPreparedRulesCommand extends Command<CarryForwardReport> {
  constructor(
    public readonly targetCatalogId: string,
    public readonly request: CarryForwardRequest,
    public readonly actor: string,
    public readonly correlationId: string,
  ) {
    super();
  }
}
