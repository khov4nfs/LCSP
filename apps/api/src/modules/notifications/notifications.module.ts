import { Module } from "@nestjs/common";
import { CqrsModule } from "@nestjs/cqrs";

import { RbacModule } from "../../platform/rbac/rbac.module.js";
import { MarkAllNotificationsReadHandler } from "./application/commands/mark-all-notifications-read/mark-all-notifications-read.handler.js";
import { MarkNotificationReadHandler } from "./application/commands/mark-notification-read/mark-notification-read.handler.js";
import { UpdateNotificationPreferencesHandler } from "./application/commands/update-notification-preferences/update-notification-preferences.handler.js";
import { NOTIFICATIONS_REPOSITORY } from "./application/ports/persistence/notifications.repository.port.js";
import { GetNotificationPreferencesHandler } from "./application/queries/get-notification-preferences/get-notification-preferences.handler.js";
import { GetUnreadNotificationCountHandler } from "./application/queries/get-unread-notification-count/get-unread-notification-count.handler.js";
import { ListNotificationsHandler } from "./application/queries/list-notifications/list-notifications.handler.js";
import { NotificationLifecycleService } from "./application/services/notification-lifecycle.service.js";
import { PrismaNotificationsRepository } from "./infrastructure/persistence/prisma-notifications.repository.js";
import { NotificationsController } from "./presentation/http/notifications.controller.js";

/**
 * Why: Bundle customer HITL notification persistence, CQRS handlers, HTTP APIs, and transaction-bound lifecycle hooks in one cohesive module.
 * How: Wires PrismaNotificationsRepository to NOTIFICATIONS_REPOSITORY and exports NotificationLifecycleService for AssessmentModule.
 * Invariant: Outbox delivery remains in OutboxModule via HumanRequestEmailDeliveryService to avoid module cycles.
 */
@Module({
  imports: [CqrsModule, RbacModule],
  controllers: [NotificationsController],
  providers: [
    PrismaNotificationsRepository,
    {
      provide: NOTIFICATIONS_REPOSITORY,
      useExisting: PrismaNotificationsRepository,
    },
    NotificationLifecycleService,
    ListNotificationsHandler,
    GetUnreadNotificationCountHandler,
    GetNotificationPreferencesHandler,
    MarkNotificationReadHandler,
    MarkAllNotificationsReadHandler,
    UpdateNotificationPreferencesHandler,
  ],
  exports: [NotificationLifecycleService],
})
export class NotificationsModule {}
