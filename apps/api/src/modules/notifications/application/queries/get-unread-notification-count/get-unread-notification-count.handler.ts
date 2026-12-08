import type { NotificationUnreadCount } from "@lcsp/contracts/notifications";
import { Inject } from "@nestjs/common";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";

import {
  NOTIFICATIONS_REPOSITORY,
  type NotificationsRepository,
} from "../../ports/persistence/notifications.repository.port.js";
import { GetUnreadNotificationCountQuery } from "./get-unread-notification-count.query.js";

@QueryHandler(GetUnreadNotificationCountQuery)
export class GetUnreadNotificationCountHandler implements IQueryHandler<GetUnreadNotificationCountQuery> {
  constructor(
    @Inject(NOTIFICATIONS_REPOSITORY)
    private readonly repository: NotificationsRepository,
  ) {}

  /**
   * Business purpose: Return the authenticated customer's unread and open notification counts for header badges and browser tab indicators.
   *
   * Business rules:
   * - Strictly scoped to `input.ownerId`.
   *
   * Execution flow:
   * 1. Delegate count lookup to `NotificationsRepository.getUnreadCountForOwner`.
   *
   * Failure cases:
   * - Persistence errors propagate through the global exception filter.
   *
   * Side effects:
   * - Read-only count query.
   */
  async execute(
    input: GetUnreadNotificationCountQuery,
  ): Promise<NotificationUnreadCount> {
    return this.repository.getUnreadCountForOwner(input.ownerId);
  }
}
