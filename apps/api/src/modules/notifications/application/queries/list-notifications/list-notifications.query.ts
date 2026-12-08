import type { NotificationListQuery } from "@lcsp/contracts/notifications";
import type { NotificationListResponse } from "@lcsp/contracts/notifications";
import { Query } from "@nestjs/cqrs";

export class ListNotificationsQuery extends Query<NotificationListResponse> {
  constructor(
    public readonly ownerId: string,
    public readonly query: NotificationListQuery,
    public readonly correlationId: string,
  ) {
    super();
  }
}
