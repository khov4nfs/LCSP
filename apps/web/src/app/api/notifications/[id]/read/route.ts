import { NextRequest } from "next/server";
import {
  NOTIFICATION_ERROR_CODES,
  notificationMarkReadResponseSchema,
  type NotificationListResponse,
  type NotificationMarkReadResponse,
  type NotificationPreferences,
} from "@lcsp/contracts/notifications";
import { z } from "zod";

import {
  isMockModeEnabled,
  readMockJson,
} from "@/lib/server/fixtures/response";
import { problemJson, successJson } from "@/lib/server/problem-json";
import { requireSessionToken } from "@/lib/server/session-token";
import {
  upstreamRequest,
  validatedUpstreamJson,
} from "@/lib/server/upstream-request";

const notificationIdSchema = z.uuid();

type NotificationsMockFile = NotificationListResponse & {
  preferences: NotificationPreferences;
};

/**
 * Business purpose: Validate upstream mark-read response payload against the contract schema.
 *
 * Business rules:
 * - Requires conformance with `notificationMarkReadResponseSchema`.
 *
 * Execution flow:
 * 1. Validate with `safeParse` and return typed result or null.
 *
 * Failure cases:
 * - Invalid upstream shapes return null to trigger safe upstream validation error handling.
 *
 * Side effects:
 * - Pure validation.
 */
function sanitizeMarkReadPayload(
  data: unknown,
): NotificationMarkReadResponse | null {
  const parsed = notificationMarkReadResponseSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * Business purpose: Mark a single notification belonging to the authenticated user as read via the BFF.
 *
 * Business rules:
 * - Validates `:id` as a UUID before forwarding upstream.
 * - Requires an active customer session token.
 *
 * Execution flow:
 * 1. Validate session token and `:id` route param.
 * 2. Return mock update in mock mode or proxy `PATCH /notifications/:id/read`.
 *
 * Failure cases:
 * - Missing session returns 401; malformed UUID returns 400 `NOTIFICATION_VALIDATION_FAILED`.
 *
 * Side effects:
 * - Mutates `Notification.readAt` upstream.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;

  const { id } = await context.params;
  const parsedId = notificationIdSchema.safeParse(id);
  if (!parsedId.success) {
    return problemJson(NOTIFICATION_ERROR_CODES.validationFailed, {
      status: 400,
    });
  }

  if (isMockModeEnabled()) {
    const mock = await readMockJson<NotificationsMockFile>("notifications.json");
    const target = mock.items.find((item) => item.id === parsedId.data);
    if (!target) {
      return problemJson(NOTIFICATION_ERROR_CODES.notFound, { status: 404 });
    }
    return successJson({
      notification: {
        ...target,
        readAt: target.readAt ?? new Date().toISOString(),
      },
      unreadCount: 0,
      openCount: mock.openCount,
    });
  }

  const upstream = await upstreamRequest(
    `/notifications/${encodeURIComponent(parsedId.data)}/read`,
    {
      method: "PATCH",
      bearerToken: session.token,
    },
  );

  return validatedUpstreamJson(upstream, sanitizeMarkReadPayload);
}
