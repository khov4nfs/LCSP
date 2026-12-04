import type { NotificationPreferences } from "@lcsp/contracts/notifications";
import { Inject } from "@nestjs/common";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";

import {
  NOTIFICATIONS_REPOSITORY,
  type NotificationsRepository,
} from "../../ports/persistence/notifications.repository.port.js";
import { GetNotificationPreferencesQuery } from "./get-notification-preferences.query.js";

@QueryHandler(GetNotificationPreferencesQuery)
export class GetNotificationPreferencesHandler implements IQueryHandler<GetNotificationPreferencesQuery> {
  constructor(
    @Inject(NOTIFICATIONS_REPOSITORY)
    private readonly repository: NotificationsRepository,
  ) {}

  /**
   * Business purpose: Read the authenticated user's persisted notification preferences across in-app, email, and desktop channels.
   *
   * Business rules:
   * - Strictly scoped to `input.ownerId`; returns canonical defaults when no row exists yet.
   *
   * Execution flow:
   * 1. Delegate preference lookup to `NotificationsRepository.getPreferencesForOwner`.
   *
   * Failure cases:
   * - Persistence errors propagate through the standard problem filter.
   *
   * Side effects:
   * - Read-only query.
   */
  async execute(
    input: GetNotificationPreferencesQuery,
  ): Promise<NotificationPreferences> {
    return this.repository.getPreferencesForOwner(input.ownerId);
  }
}
