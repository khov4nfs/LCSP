import type { NotificationMarkReadResponse } from "@lcsp/contracts/notifications";
import { Command } from "@nestjs/cqrs";

export class MarkNotificationReadCommand extends Command<NotificationMarkReadResponse> {
  constructor(
    public readonly ownerId: string,
    public readonly notificationId: string,
    public readonly correlationId: string,
  ) {
    super();
  }
}
