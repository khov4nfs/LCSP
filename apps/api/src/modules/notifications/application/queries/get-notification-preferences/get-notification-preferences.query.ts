import type { NotificationPreferences } from "@lcsp/contracts/notifications";
import { Query } from "@nestjs/cqrs";

export class GetNotificationPreferencesQuery extends Query<NotificationPreferences> {
  constructor(
    public readonly ownerId: string,
    public readonly correlationId: string,
  ) {
    super();
  }
}
