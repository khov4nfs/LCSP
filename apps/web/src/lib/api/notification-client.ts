import {
  notificationListResponseSchema,
  notificationMarkAllReadResponseSchema,
  notificationMarkReadResponseSchema,
  notificationPreferencesSchema,
  notificationUnreadCountSchema,
  type NotificationListResponse,
  type NotificationMarkAllReadResponse,
  type NotificationMarkReadResponse,
  type NotificationPreferences,
  type NotificationUnreadCount,
  type UpdateNotificationPreferencesInput,
} from "@lcsp/contracts/notifications";

import { apiRequest, ApiRequestError } from "./api-request";

/**
 * Business purpose: Fetch paginated owner-scoped HITL notifications through the shared BFF request helper.
 *
 * Business rules:
 * - Validates response against `notificationListResponseSchema`.
 *
 * Execution flow:
 * 1. Build query parameters and call `/api/notifications` via `apiRequest`.
 * 2. Parse and return validated `NotificationListResponse`.
 *
 * Failure cases:
 * - Throws `ApiRequestError` on HTTP or schema validation errors.
 *
 * Side effects:
 * - Issues GET request to `/api/notifications`.
 */
export async function fetchNotifications(params?: {
  limit?: number;
  offset?: number;
  unreadOnly?: boolean;
}): Promise<NotificationListResponse> {
  const search = new URLSearchParams();
  if (params?.limit !== undefined) search.set("limit", String(params.limit));
  if (params?.offset !== undefined) search.set("offset", String(params.offset));
  if (params?.unreadOnly !== undefined) {
    search.set("unreadOnly", String(params.unreadOnly));
  }
  const suffix = search.toString();
  const { ok, payload, problemCode } = await apiRequest(
    suffix ? `/api/notifications?${suffix}` : "/api/notifications",
  );
  if (!ok) {
    throw new ApiRequestError(problemCode ?? "NOTIFICATION_FETCH_FAILED");
  }
  const parsed = notificationListResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiRequestError("NOTIFICATION_INVALID_RESPONSE");
  }
  return parsed.data;
}

/**
 * Business purpose: Fetch the authenticated user's unread and open notification counts.
 *
 * Business rules:
 * - Validates response against `notificationUnreadCountSchema`.
 *
 * Execution flow:
 * 1. Request `/api/notifications/unread-count` via `apiRequest`.
 * 2. Parse and return validated counts.
 *
 * Failure cases:
 * - Throws `ApiRequestError` on failed or malformed responses.
 *
 * Side effects:
 * - Issues GET request to `/api/notifications/unread-count`.
 */
export async function fetchUnreadNotificationCount(): Promise<NotificationUnreadCount> {
  const { ok, payload, problemCode } = await apiRequest(
    "/api/notifications/unread-count",
  );
  if (!ok) {
    throw new ApiRequestError(problemCode ?? "NOTIFICATION_COUNT_FAILED");
  }
  const parsed = notificationUnreadCountSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiRequestError("NOTIFICATION_INVALID_RESPONSE");
  }
  return parsed.data;
}

/**
 * Business purpose: Mark one notification as read via the BFF without altering its resolution state.
 *
 * Business rules:
 * - Validates response against `notificationMarkReadResponseSchema`.
 *
 * Execution flow:
 * 1. Issue PATCH `/api/notifications/:id/read` via `apiRequest`.
 * 2. Validate and return updated notification + unread counts.
 *
 * Failure cases:
 * - Throws `ApiRequestError` when unauthorized, missing, or malformed.
 *
 * Side effects:
 * - Issues PATCH request to `/api/notifications/:id/read`.
 */
export async function markNotificationRead(
  notificationId: string,
): Promise<NotificationMarkReadResponse> {
  const { ok, payload, problemCode } = await apiRequest(
    `/api/notifications/${encodeURIComponent(notificationId)}/read`,
    { method: "PATCH" },
  );
  if (!ok) {
    throw new ApiRequestError(problemCode ?? "NOTIFICATION_MARK_READ_FAILED");
  }
  const parsed = notificationMarkReadResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiRequestError("NOTIFICATION_INVALID_RESPONSE");
  }
  return parsed.data;
}

/**
 * Business purpose: Mark all unread notifications for the authenticated user as read via the BFF.
 *
 * Business rules:
 * - Validates response against `notificationMarkAllReadResponseSchema`.
 *
 * Execution flow:
 * 1. Issue POST `/api/notifications/read-all` via `apiRequest`.
 * 2. Validate and return updated counts.
 *
 * Failure cases:
 * - Throws `ApiRequestError` on failure or contract mismatch.
 *
 * Side effects:
 * - Issues POST request to `/api/notifications/read-all`.
 */
export async function markAllNotificationsRead(): Promise<NotificationMarkAllReadResponse> {
  const { ok, payload, problemCode } = await apiRequest(
    "/api/notifications/read-all",
    { method: "POST" },
  );
  if (!ok) {
    throw new ApiRequestError(
      problemCode ?? "NOTIFICATION_MARK_ALL_READ_FAILED",
    );
  }
  const parsed = notificationMarkAllReadResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiRequestError("NOTIFICATION_INVALID_RESPONSE");
  }
  return parsed.data;
}

/**
 * Business purpose: Fetch persisted notification channel preferences for the authenticated user.
 *
 * Business rules:
 * - Validates response against `notificationPreferencesSchema`.
 *
 * Execution flow:
 * 1. Request `/api/notifications/preferences` via `apiRequest`.
 * 2. Parse and return `NotificationPreferences`.
 *
 * Failure cases:
 * - Throws `ApiRequestError` on failure or invalid shape.
 *
 * Side effects:
 * - Issues GET request to `/api/notifications/preferences`.
 */
export async function fetchNotificationPreferences(): Promise<NotificationPreferences> {
  const { ok, payload, problemCode } = await apiRequest(
    "/api/notifications/preferences",
  );
  if (!ok) {
    throw new ApiRequestError(problemCode ?? "NOTIFICATION_PREFS_LOAD_FAILED");
  }
  const parsed = notificationPreferencesSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiRequestError("NOTIFICATION_INVALID_RESPONSE");
  }
  return parsed.data;
}

/**
 * Business purpose: Persist updated notification channel preferences via the BFF.
 *
 * Business rules:
 * - Sends partial preference fields and validates returned state against `notificationPreferencesSchema`.
 *
 * Execution flow:
 * 1. Issue PATCH `/api/notifications/preferences` with JSON body.
 * 2. Validate and return persisted `NotificationPreferences`.
 *
 * Failure cases:
 * - Throws `ApiRequestError` on validation, network, or authorization failures.
 *
 * Side effects:
 * - Issues PATCH request to `/api/notifications/preferences`.
 */
export async function updateNotificationPreferences(
  updates: UpdateNotificationPreferencesInput,
): Promise<NotificationPreferences> {
  const { ok, payload, problemCode } = await apiRequest(
    "/api/notifications/preferences",
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(updates),
    },
  );
  if (!ok) {
    throw new ApiRequestError(problemCode ?? "NOTIFICATION_PREFS_SAVE_FAILED");
  }
  const parsed = notificationPreferencesSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiRequestError("NOTIFICATION_INVALID_RESPONSE");
  }
  return parsed.data;
}
