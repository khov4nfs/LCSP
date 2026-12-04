import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  NOTIFICATION_ERROR_CODES,
  notificationListQuerySchema,
  updateNotificationPreferencesSchema,
  type NotificationListQuery,
  type UpdateNotificationPreferencesInput,
} from "@lcsp/contracts/notifications";
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import { z } from "zod";

import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { RequireRoles } from "../../../../platform/rbac/decorators/require-roles.decorator.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { MarkAllNotificationsReadCommand } from "../../application/commands/mark-all-notifications-read/mark-all-notifications-read.command.js";
import { MarkNotificationReadCommand } from "../../application/commands/mark-notification-read/mark-notification-read.command.js";
import { UpdateNotificationPreferencesCommand } from "../../application/commands/update-notification-preferences/update-notification-preferences.command.js";
import { GetNotificationPreferencesQuery } from "../../application/queries/get-notification-preferences/get-notification-preferences.query.js";
import { GetUnreadNotificationCountQuery } from "../../application/queries/get-unread-notification-count/get-unread-notification-count.query.js";
import { ListNotificationsQuery } from "../../application/queries/list-notifications/list-notifications.query.js";

const notificationIdParamSchema = z.uuid();

/**
 * Why: Expose owner-scoped HTTP endpoints for customer Notification Center, unread counts, and persistent channel preferences.
 * How: Thin controller validating inputs with Zod pipes and dispatching CQRS queries/commands guarded by Customer-only RBAC.
 * Invariant: Never queries Prisma directly, enforces standard `{ ok: true, data }` envelope, and blocks ADMIN/cross-user access.
 */
@Controller("notifications")
@UseGuards(RbacGuard)
@RequireRoles(AUTH_USER_ROLES.customer)
export class NotificationsController {
  constructor(
    private readonly queries: QueryBus,
    private readonly commands: CommandBus,
  ) {}

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query(
      new ZodValidationPipe(
        notificationListQuerySchema,
        NOTIFICATION_ERROR_CODES.validationFailed,
      ),
    )
    query: NotificationListQuery,
  ) {
    const data = await this.queries.execute(
      new ListNotificationsQuery(
        request.rbacContext.userId,
        query,
        request.correlationId ?? "",
      ),
    );
    return { ok: true, data };
  }

  @Get("unread-count")
  async unreadCount(@Req() request: AuthenticatedRequest) {
    const data = await this.queries.execute(
      new GetUnreadNotificationCountQuery(
        request.rbacContext.userId,
        request.correlationId ?? "",
      ),
    );
    return { ok: true, data };
  }

  @Patch(":id/read")
  async markRead(
    @Req() request: AuthenticatedRequest,
    @Param(
      "id",
      new ZodValidationPipe(
        notificationIdParamSchema,
        NOTIFICATION_ERROR_CODES.validationFailed,
      ),
    )
    notificationId: string,
  ) {
    const data = await this.commands.execute(
      new MarkNotificationReadCommand(
        request.rbacContext.userId,
        notificationId,
        request.correlationId ?? "",
      ),
    );
    return { ok: true, data };
  }

  @Post("read-all")
  async markAllRead(@Req() request: AuthenticatedRequest) {
    const data = await this.commands.execute(
      new MarkAllNotificationsReadCommand(
        request.rbacContext.userId,
        request.correlationId ?? "",
      ),
    );
    return { ok: true, data };
  }

  @Get("preferences")
  async getPreferences(@Req() request: AuthenticatedRequest) {
    const data = await this.queries.execute(
      new GetNotificationPreferencesQuery(
        request.rbacContext.userId,
        request.correlationId ?? "",
      ),
    );
    return { ok: true, data };
  }

  @Patch("preferences")
  async updatePreferences(
    @Req() request: AuthenticatedRequest,
    @Body(
      new ZodValidationPipe(
        updateNotificationPreferencesSchema,
        NOTIFICATION_ERROR_CODES.invalidPreference,
      ),
    )
    body: UpdateNotificationPreferencesInput,
  ) {
    const data = await this.commands.execute(
      new UpdateNotificationPreferencesCommand(
        request.rbacContext.userId,
        body,
        request.correlationId ?? "",
      ),
    );
    return { ok: true, data };
  }
}
