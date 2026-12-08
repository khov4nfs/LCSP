import type { NotificationMarkAllReadResponse } from "@lcsp/contracts/notifications";
import { Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import {
  NOTIFICATIONS_REPOSITORY,
  type NotificationsRepository,
} from "../../ports/persistence/notifications.repository.port.js";
import { MarkAllNotificationsReadCommand } from "./mark-all-notifications-read.command.js";

@CommandHandler(MarkAllNotificationsReadCommand)
export class MarkAllNotificationsReadHandler implements ICommandHandler<MarkAllNotificationsReadCommand> {
  constructor(
    @Inject(NOTIFICATIONS_REPOSITORY)
    private readonly repository: NotificationsRepository,
  ) {}

  /**
   * Business purpose: Mark all unread notifications for the authenticated customer as read.
   *
   * Business rules:
   * - Scoped strictly to `input.ownerId`.
   * - Leaves `resolutionState` and `resolvedAt` untouched so pending HumanRequests remain visible as open.
   *
   * Execution flow:
   * 1. Delegate bulk read update to `NotificationsRepository.markAllReadForOwner`.
   *
   * Failure cases:
   * - Persistence errors propagate through the global problem filter.
   *
   * Side effects:
   * - Updates `Notification.readAt` across unread rows owned by `input.ownerId`.
   */
  async execute(
    input: MarkAllNotificationsReadCommand,
  ): Promise<NotificationMarkAllReadResponse> {
    return this.repository.markAllReadForOwner({
      ownerId: input.ownerId,
      readAt: new Date(),
    });
  }
}
