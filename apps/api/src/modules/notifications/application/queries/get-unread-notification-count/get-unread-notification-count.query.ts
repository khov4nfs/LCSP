import type { NotificationUnreadCount } from "@lcsp/contracts/notifications";
import { Query } from "@nestjs/cqrs";

export class GetUnreadNotificationCountQuery extends Query<NotificationUnreadCount> {
  constructor(
    public readonly ownerId: string,
    public readonly correlationId: string,
  ) {
    super();
  }
}
