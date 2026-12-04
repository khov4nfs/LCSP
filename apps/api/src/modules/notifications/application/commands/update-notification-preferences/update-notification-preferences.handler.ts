import type { NotificationPreferences } from "@lcsp/contracts/notifications";
import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import {
  NOTIFICATIONS_REPOSITORY,
  type NotificationsRepository,
} from "../../ports/persistence/notifications.repository.port.js";
import { UpdateNotificationPreferencesCommand } from "./update-notification-preferences.command.js";

@CommandHandler(UpdateNotificationPreferencesCommand)
export class UpdateNotificationPreferencesHandler implements ICommandHandler<UpdateNotificationPreferencesCommand> {
  constructor(
    @Inject(NOTIFICATIONS_REPOSITORY)
    private readonly repository: NotificationsRepository,
  ) {}

  /**
   * Business purpose: Persist the authenticated customer's notification preferences across in-app, email, desktop, and locale settings.
   *
   * Business rules:
   * - Strictly scoped to `input.ownerId`.
   * - Supports partial updates validated against `updateNotificationPreferencesSchema`.
   *
   * Execution flow:
   * 1. Delegate upsert to `NotificationsRepository.upsertPreferencesForOwner`.
   *
   * Failure cases:
   * - Persistence errors propagate through the standard problem filter.
   *
   * Side effects:
   * - Upserts one `NotificationPreference` row in PostgreSQL.
   */
  async execute(
    input: UpdateNotificationPreferencesCommand,
  ): Promise<NotificationPreferences> {
    return this.repository.upsertPreferencesForOwner(
      input.ownerId,
      input.updates,
    );
  }
}
