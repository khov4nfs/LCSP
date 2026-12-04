import { NextRequest } from "next/server";
import {
  NOTIFICATION_ERROR_CODES,
  notificationPreferencesSchema,
  updateNotificationPreferencesSchema,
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
 * Business purpose: Validate upstream notification preferences payload against contract schema.
 *
 * Business rules:
 * - Requires strict conformance with `notificationPreferencesSchema`.
 *
 * Execution flow:
 * 1. Validate with `safeParse` and return typed preferences or null.
 *
 * Failure cases:
 * - Malformed payloads return null to prevent trusting invalid upstream data.
 *
 * Side effects:
 * - Pure validation.
 */
function sanitizePreferencesPayload(
  data: unknown,
): NotificationPreferences | null {
  const parsed = notificationPreferencesSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * Business purpose: Retrieve authenticated user's persisted notification channel preferences via BFF.
 *
 * Business rules:
 * - Requires authenticated session token.
 *
 * Execution flow:
 * 1. Verify session token.
 * 2. Return mock preferences in mock mode or proxy `GET /notifications/preferences`.
 *
 * Failure cases:
 * - Missing session returns 401.
 *
 * Side effects:
 * - Read-only upstream request.
 */
export async function GET(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;

  if (isMockModeEnabled()) {
    const mock = await readMockJson<NotificationsMockFile>("notifications.json");
    return successJson(mock.preferences);
  }

  const upstream = await upstreamRequest("/notifications/preferences", {
    bearerToken: session.token,
  });

  return validatedUpstreamJson(upstream, sanitizePreferencesPayload);
}

/**
 * Business purpose: Persist updates to the authenticated user's notification channel preferences via BFF.
 *
 * Business rules:
 * - Requires authenticated session token.
 * - Body must satisfy `updateNotificationPreferencesSchema`.
 *
 * Execution flow:
 * 1. Verify session token and parse JSON body with Zod `safeParse`.
 * 2. Proxy `PATCH /notifications/preferences` upstream and validate response.
 *
 * Failure cases:
 * - Invalid JSON/body returns 400 `NOTIFICATION_PREFERENCE_INVALID`; missing session returns 401.
 *
 * Side effects:
 * - Persists user notification preferences upstream.
 */
export async function PATCH(request: NextRequest) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problemJson(NOTIFICATION_ERROR_CODES.invalidPreference, {
      status: 400,
    });
  }

  const parsed = updateNotificationPreferencesSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson(NOTIFICATION_ERROR_CODES.invalidPreference, {
      status: 400,
    });
  }

  if (isMockModeEnabled()) {
    const mock = await readMockJson<NotificationsMockFile>("notifications.json");
    return successJson({
      ...mock.preferences,
      ...parsed.data,
    });
  }

  const upstream = await upstreamRequest("/notifications/preferences", {
    method: "PATCH",
    bearerToken: session.token,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(parsed.data),
  });

  return validatedUpstreamJson(upstream, sanitizePreferencesPayload);
}
