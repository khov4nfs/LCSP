import type {
  NotificationPreferences,
  UpdateNotificationPreferencesInput,
} from "@lcsp/contracts/notifications";
import { Command } from "@nestjs/cqrs";

export class UpdateNotificationPreferencesCommand extends Command<NotificationPreferences> {
  constructor(
    public readonly ownerId: string,
    public readonly updates: UpdateNotificationPreferencesInput,
    public readonly correlationId: string,
  ) {
    super();
  }
}
