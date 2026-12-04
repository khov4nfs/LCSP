import { NextRequest } from "next/server";
import {
  notificationUnreadCountSchema,
  type NotificationListResponse,
  type NotificationPreferences,
  type NotificationUnreadCount,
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
 * Business purpose: Validate upstream unread/open notification count payload against contract schema.
 *
 * Business rules:
 * - Must satisfy `notificationUnreadCountSchema`.
 *
 * Execution flow:
 * 1. Validate with `safeParse` and return typed counts or null.
 *
 * Failure cases:
 * - Invalid payloads return null to fail closed on contract mismatch.
 *
 * Side effects:
 * - Pure validation.
 */
function sanitizeUnreadCountPayload(
  data: unknown,
): NotificationUnreadCount | null {
  const parsed = notificationUnreadCountSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * Business purpose: Retrieve the authenticated user's unread and open HITL notification counts via the BFF.
 *
 * Business rules:
 * - Requires authenticated session token.
 *
 * Execution flow:
 * 1. Enforce session token guard.
 * 2. Return mock counts in mock mode or proxy `GET /notifications/unread-count`.
 *
 * Failure cases:
 * - Missing session returns 401; upstream errors preserve the problem envelope.
 *
 * Side effects:
 * - Read-only upstream lookup.
 */
export async function GET(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;

  if (isMockModeEnabled()) {
    const mock = await readMockJson<NotificationsMockFile>("notifications.json");
    return successJson({
      unreadCount: mock.unreadCount,
      openCount: mock.openCount,
    });
  }

  const upstream = await upstreamRequest("/notifications/unread-count", {
    bearerToken: session.token,
  });

  return validatedUpstreamJson(upstream, sanitizeUnreadCountPayload);
}
