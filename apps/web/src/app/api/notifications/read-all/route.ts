import { NextRequest } from "next/server";
import {
  notificationMarkAllReadResponseSchema,
  type NotificationListResponse,
  type NotificationMarkAllReadResponse,
  type NotificationPreferences,
} from "@lcsp/contracts/notifications";

import {
  isMockModeEnabled,
  readMockJson,
} from "@/lib/server/fixtures/response";
import { successJson } from "@/lib/server/problem-json";
import { requireSessionToken } from "@/lib/server/session-token";
import {
  upstreamRequest,
  validatedUpstreamJson,
} from "@/lib/server/upstream-request";

type NotificationsMockFile = NotificationListResponse & {
  preferences: NotificationPreferences;
};

/**
 * Business purpose: Validate upstream mark-all-read payload against the contract schema.
 *
 * Business rules:
 * - Must satisfy `notificationMarkAllReadResponseSchema`.
 *
 * Execution flow:
 * 1. Validate with `safeParse` and return typed result or null.
 *
 * Failure cases:
 * - Malformed payloads fail closed as null.
 *
 * Side effects:
 * - Pure validation.
 */
function sanitizeMarkAllReadPayload(
  data: unknown,
): NotificationMarkAllReadResponse | null {
  const parsed = notificationMarkAllReadResponseSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * Business purpose: Mark all unread notifications for the authenticated customer as read via the BFF.
 *
 * Business rules:
 * - Requires authenticated session token.
 *
 * Execution flow:
 * 1. Enforce session token guard.
 * 2. Proxy `POST /notifications/read-all` and validate response shape.
 *
 * Failure cases:
 * - Unauthenticated requests return 401.
 *
 * Side effects:
 * - Mutates `Notification.readAt` upstream for all unread notifications of the authenticated user.
 */
export async function POST(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;

  if (isMockModeEnabled()) {
    const mock = await readMockJson<NotificationsMockFile>("notifications.json");
    return successJson({
      updatedCount: mock.unreadCount,
      unreadCount: 0,
      openCount: mock.openCount,
    });
  }

  const upstream = await upstreamRequest("/notifications/read-all", {
    method: "POST",
    bearerToken: session.token,
  });

  return validatedUpstreamJson(upstream, sanitizeMarkAllReadPayload);
}
