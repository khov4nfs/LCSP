import type { NotificationMarkAllReadResponse } from "@lcsp/contracts/notifications";
import { Command } from "@nestjs/cqrs";

export class MarkAllNotificationsReadCommand extends Command<NotificationMarkAllReadResponse> {
  constructor(
    public readonly ownerId: string,
    public readonly correlationId: string,
  ) {
    super();
  }
}
