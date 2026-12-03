import { Command } from "@nestjs/cqrs";
import type {
  CreateModelTariffSnapshotInput,
  CreateModelTariffSnapshotResponse,
} from "@lcsp/contracts/billing";
export class CreateModelTariffSnapshotCommand extends Command<CreateModelTariffSnapshotResponse> {
  constructor(
    public readonly input: CreateModelTariffSnapshotInput & {
      actorId: string;
      correlationId: string;
    },
  ) {
    super();
  }
}
