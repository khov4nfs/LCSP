import {
  NOTIFICATION_ERROR_CODES,
  type NotificationMarkReadResponse,
} from "@lcsp/contracts/notifications";
import { HttpStatus, Inject } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import {
  NOTIFICATIONS_REPOSITORY,
  type NotificationsRepository,
} from "../../ports/persistence/notifications.repository.port.js";
import { MarkNotificationReadCommand } from "./mark-notification-read.command.js";

@CommandHandler(MarkNotificationReadCommand)
export class MarkNotificationReadHandler implements ICommandHandler<MarkNotificationReadCommand> {
  constructor(
    @Inject(NOTIFICATIONS_REPOSITORY)
    private readonly repository: NotificationsRepository,
  ) {}

  /**
   * Business purpose: Mark a single owner-scoped notification as read without modifying its HITL resolution state.
   *
   * Business rules:
   * - Only the authenticated notification recipient (`ownerId`) may mark it read.
   * - Cross-owner or missing notification IDs fail closed with 404 `NOTIFICATION_NOT_FOUND` to avoid resource enumeration.
   *
   * Execution flow:
   * 1. Call `NotificationsRepository.markReadForOwner` with `notificationId`, `ownerId`, and current timestamp.
   * 2. Throw `NOTIFICATION_NOT_FOUND` when null; otherwise return updated notification and counts.
   *
   * Failure cases:
   * - Foreign or nonexistent notification IDs throw HTTP 404 `NOTIFICATION_NOT_FOUND`.
   *
   * Side effects:
   * - Sets `Notification.readAt` on one owned row in PostgreSQL.
   */
  async execute(
    input: MarkNotificationReadCommand,
  ): Promise<NotificationMarkReadResponse> {
    const result = await this.repository.markReadForOwner({
      id: input.notificationId,
      ownerId: input.ownerId,
      readAt: new Date(),
    });

    if (!result) {
      throw problemException(
        NOTIFICATION_ERROR_CODES.notFound,
        input.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }

    return result;
  }
}
