import { NextRequest } from "next/server";
import {
  NOTIFICATION_ERROR_CODES,
  notificationListQuerySchema,
  notificationListResponseSchema,
  type NotificationListResponse,
  type NotificationPreferences,
} from "@lcsp/contracts/notifications";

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

type NotificationsMockFile = NotificationListResponse & {
  preferences: NotificationPreferences;
};

/**
 * Business purpose: Validate upstream paginated notifications payload before returning it to the browser.
 *
 * Business rules:
 * - Payload must strictly conform to `notificationListResponseSchema`.
 *
 * Execution flow:
 * 1. Parse payload with `notificationListResponseSchema.safeParse`.
 * 2. Return validated list response or null when invalid.
 *
 * Failure cases:
 * - Malformed payloads return null so `validatedUpstreamJson` emits an upstream contract problem.
 *
 * Side effects:
 * - Pure schema validation.
 */
function sanitizeNotificationListPayload(
  data: unknown,
): NotificationListResponse | null {
  const parsed = notificationListResponseSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * Business purpose: Proxy owner-scoped notification listing from the Next.js BFF to the NestJS API.
 *
 * Business rules:
 * - Requires a valid customer session cookie/bearer token.
 * - Normalizes and validates query parameters (`limit`, `offset`, `unreadOnly`, `resolutionState`) via Zod.
 *
 * Execution flow:
 * 1. Verify authenticated session token.
 * 2. Validate search parameters against `notificationListQuerySchema`.
 * 3. Return mock fixture in mock mode or forward to `GET /notifications`.
 *
 * Failure cases:
 * - Missing session returns 401; invalid query params return 400 `NOTIFICATION_VALIDATION_FAILED`.
 *
 * Side effects:
 * - Read-only upstream proxy request.
 */
export async function GET(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;

  const rawParams = Object.fromEntries(request.nextUrl.searchParams.entries());
  const parsedQuery = notificationListQuerySchema.safeParse(rawParams);
  if (!parsedQuery.success) {
    return problemJson(NOTIFICATION_ERROR_CODES.validationFailed, {
      status: 400,
    });
  }

  if (isMockModeEnabled()) {
    const mock = await readMockJson<NotificationsMockFile>("notifications.json");
    return successJson({
      items: mock.items,
      total: mock.total,
      unreadCount: mock.unreadCount,
      openCount: mock.openCount,
      hasMore: mock.hasMore,
    });
  }

  const upstreamParams = new URLSearchParams({
    limit: String(parsedQuery.data.limit),
    offset: String(parsedQuery.data.offset),
  });
  if (parsedQuery.data.unreadOnly !== undefined) {
    upstreamParams.set("unreadOnly", String(parsedQuery.data.unreadOnly));
  }
  if (parsedQuery.data.resolutionState !== undefined) {
    upstreamParams.set("resolutionState", parsedQuery.data.resolutionState);
  }

  const upstream = await upstreamRequest(
    `/notifications?${upstreamParams.toString()}`,
    { bearerToken: session.token },
  );

  return validatedUpstreamJson(upstream, sanitizeNotificationListPayload);
}
