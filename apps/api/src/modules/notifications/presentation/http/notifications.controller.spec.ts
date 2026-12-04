import { describe, expect, it, jest } from "@jest/globals";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  NOTIFICATION_RESOLUTION_STATES,
  NOTIFICATION_TYPES,
} from "@lcsp/contracts/notifications";
import type { CommandBus, QueryBus } from "@nestjs/cqrs";

import { RBAC_METADATA_KEY } from "../../../../platform/rbac/decorators/rbac-metadata.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { MarkAllNotificationsReadCommand } from "../../application/commands/mark-all-notifications-read/mark-all-notifications-read.command.js";
import { MarkNotificationReadCommand } from "../../application/commands/mark-notification-read/mark-notification-read.command.js";
import { UpdateNotificationPreferencesCommand } from "../../application/commands/update-notification-preferences/update-notification-preferences.command.js";
import { GetNotificationPreferencesQuery } from "../../application/queries/get-notification-preferences/get-notification-preferences.query.js";
import { GetUnreadNotificationCountQuery } from "../../application/queries/get-unread-notification-count/get-unread-notification-count.query.js";
import { ListNotificationsQuery } from "../../application/queries/list-notifications/list-notifications.query.js";
import { NotificationsController } from "./notifications.controller.js";

function makeRequest(
  userId = "11111111-1111-4111-8111-111111111111",
): AuthenticatedRequest {
  return {
    rbacContext: {
      userId,
      role: AUTH_USER_ROLES.customer,
    },
    correlationId: "corr-notif-1",
  } as unknown as AuthenticatedRequest;
}

describe("NotificationsController", () => {
  it("restricts all notification routes strictly to Customer role (blocks ADMIN)", () => {
    const requiredRoles: unknown = Reflect.getMetadata(
      RBAC_METADATA_KEY,
      NotificationsController,
    );
    expect(requiredRoles).toEqual({
      type: "roles",
      roles: [AUTH_USER_ROLES.customer],
    });
  });

  it("dispatches ListNotificationsQuery with authenticated owner userId and wraps envelope", async () => {
    const listResult = {
      items: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          type: NOTIFICATION_TYPES.humanInputRequired,
          resolutionState: NOTIFICATION_RESOLUTION_STATES.open,
          assessmentId: "33333333-3333-4333-8333-333333333333",
          assessmentTitle: "Compliance Check",
          humanRequestId: "44444444-4444-4444-8444-444444444444",
          questionCount: 1,
          deepLink:
            "/assessments/33333333-3333-4333-8333-333333333333?requestId=44444444-4444-4444-8444-444444444444",
          readAt: null,
          resolvedAt: null,
          createdAt: "2026-12-04T10:00:00.000Z",
        },
      ],
      unreadCount: 1,
      nextCursor: null,
    };
    const queryExecute = jest
      .fn<QueryBus["execute"]>()
      .mockResolvedValue(listResult);
    const queries = {
      execute: queryExecute,
    } as unknown as QueryBus;
    const commands = {
      execute: jest.fn<CommandBus["execute"]>(),
    } as unknown as CommandBus;

    const controller = new NotificationsController(queries, commands);
    const response = await controller.list(makeRequest(), {
      limit: 20,
      offset: 0,
    });

    expect(queryExecute).toHaveBeenCalledWith(
      expect.any(ListNotificationsQuery),
    );
    const dispatched = queryExecute.mock
      .calls[0]?.[0] as ListNotificationsQuery;
    expect(dispatched.ownerId).toBe("11111111-1111-4111-8111-111111111111");
    expect(response).toEqual({ ok: true, data: listResult });
  });

  it("dispatches unreadCount, markRead, markAllRead, getPreferences, and updatePreferences with owner scope", async () => {
    const queries = {
      execute: jest
        .fn<QueryBus["execute"]>()
        .mockResolvedValueOnce({ unreadCount: 3 })
        .mockResolvedValueOnce({
          inAppEnabled: true,
          emailEnabled: true,
          desktopEnabled: false,
        }),
    } as unknown as QueryBus;
    const commands = {
      execute: jest
        .fn<CommandBus["execute"]>()
        .mockResolvedValueOnce({
          id: "n1",
          readAt: "2026-12-04T10:05:00.000Z",
          unreadCount: 2,
        })
        .mockResolvedValueOnce({ updatedCount: 2, unreadCount: 0 })
        .mockResolvedValueOnce({
          inAppEnabled: true,
          emailEnabled: false,
          desktopEnabled: true,
        }),
    } as unknown as CommandBus;

    const controller = new NotificationsController(queries, commands);
    const req = makeRequest();

    const unreadRes = await controller.unreadCount(req);
    expect(unreadRes).toEqual({ ok: true, data: { unreadCount: 3 } });
    expect((queries.execute as jest.Mock).mock.calls[0]?.[0]).toBeInstanceOf(
      GetUnreadNotificationCountQuery,
    );

    const prefsRes = await controller.getPreferences(req);
    expect(prefsRes).toEqual({
      ok: true,
      data: { inAppEnabled: true, emailEnabled: true, desktopEnabled: false },
    });
    expect((queries.execute as jest.Mock).mock.calls[1]?.[0]).toBeInstanceOf(
      GetNotificationPreferencesQuery,
    );

    const markOneRes = await controller.markRead(
      req,
      "22222222-2222-4222-8222-222222222222",
    );
    expect(markOneRes).toEqual({
      ok: true,
      data: { id: "n1", readAt: "2026-12-04T10:05:00.000Z", unreadCount: 2 },
    });
    expect((commands.execute as jest.Mock).mock.calls[0]?.[0]).toBeInstanceOf(
      MarkNotificationReadCommand,
    );

    const markAllRes = await controller.markAllRead(req);
    expect(markAllRes).toEqual({
      ok: true,
      data: { updatedCount: 2, unreadCount: 0 },
    });
    expect((commands.execute as jest.Mock).mock.calls[1]?.[0]).toBeInstanceOf(
      MarkAllNotificationsReadCommand,
    );

    const updatePrefsRes = await controller.updatePreferences(req, {
      emailEnabled: false,
      desktopEnabled: true,
    });
    expect(updatePrefsRes).toEqual({
      ok: true,
      data: { inAppEnabled: true, emailEnabled: false, desktopEnabled: true },
    });
    expect((commands.execute as jest.Mock).mock.calls[2]?.[0]).toBeInstanceOf(
      UpdateNotificationPreferencesCommand,
    );
  });
});
