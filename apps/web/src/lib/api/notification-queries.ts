"use client";

import type { UpdateNotificationPreferencesInput } from "@lcsp/contracts/notifications";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { broadcastNotificationSync } from "@/features/notifications/utils/notification-tab-sync";
import {
  fetchNotificationPreferences,
  fetchNotifications,
  fetchUnreadNotificationCount,
  markAllNotificationsRead,
  markNotificationRead,
  updateNotificationPreferences,
} from "./notification-client";
import { apiQueryKeys } from "./query-keys";

/**
 * Business purpose: Query paginated HITL notifications for the Notification Center popover.
 *
 * Business rules:
 * - Caches under `apiQueryKeys.notifications.list(...)` for consistent cross-component invalidation.
 *
 * Execution flow:
 * 1. Execute `fetchNotifications` via TanStack Query.
 *
 * Failure cases:
 * - Surfaces BFF/network errors in `query.isError`.
 *
 * Side effects:
 * - Populates React Query cache.
 */
export function useNotificationsQuery(params?: {
  limit?: number;
  offset?: number;
  unreadOnly?: boolean;
}) {
  return useQuery({
    queryKey: apiQueryKeys.notifications.list(params),
    /**
     * Business purpose: Fetch paginated notifications from the BFF for React Query cache hydration.
     *
     * Business rules:
     * - Forwards pagination and unread filter parameters unchanged.
     *
     * Execution flow:
     * 1. Delegate to `fetchNotifications(params)`.
     *
     * Failure cases:
     * - Propagates transport or BFF envelope errors to TanStack Query.
     *
     * Side effects:
     * - Issues an HTTP GET to `/api/notifications`.
     */
    queryFn: () => fetchNotifications(params),
  });
}

/**
 * Business purpose: Query unread and open notification counts for the header bell and browser tab indicator.
 *
 * Business rules:
 * - Refetches on window focus so unread counts stay fresh across tabs and navigation.
 *
 * Execution flow:
 * 1. Execute `fetchUnreadNotificationCount` via TanStack Query.
 *
 * Failure cases:
 * - Surfaces errors via `query.isError` without crashing workspace shell rendering.
 *
 * Side effects:
 * - Populates React Query cache.
 */
export function useUnreadNotificationCountQuery() {
  return useQuery({
    queryKey: apiQueryKeys.notifications.unreadCount(),
    queryFn: fetchUnreadNotificationCount,
    refetchOnWindowFocus: true,
  });
}

/**
 * Business purpose: Query persisted user notification preferences across in-app, email, and desktop channels.
 *
 * Business rules:
 * - Caches under `apiQueryKeys.notifications.preferences()`.
 *
 * Execution flow:
 * 1. Execute `fetchNotificationPreferences` via TanStack Query.
 *
 * Failure cases:
 * - Surfaces load failures via `query.isError`.
 *
 * Side effects:
 * - Populates React Query cache.
 */
export function useNotificationPreferencesQuery() {
  return useQuery({
    queryKey: apiQueryKeys.notifications.preferences(),
    queryFn: fetchNotificationPreferences,
  });
}

/**
 * Business purpose: Provide a mutation hook to mark a single notification read and sync all open LCSP tabs.
 *
 * Business rules:
 * - Updates unread-count cache immediately and invalidates notification list queries.
 * - Broadcasts sync message across tabs so badges/titles stay aligned.
 *
 * Execution flow:
 * 1. Execute `markNotificationRead(id)`.
 * 2. Update unread-count query data, invalidate notifications namespace, and broadcast cross-tab sync.
 *
 * Failure cases:
 * - Rejects on BFF errors so callers can keep unread state accurate.
 *
 * Side effects:
 * - Mutates React Query caches and posts to `BroadcastChannel` / `localStorage`.
 */
export function useMarkNotificationReadMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    /**
     * Business purpose: Execute single-notification read acknowledgement against the BFF.
     *
     * Business rules:
     * - Marks only the specified notification belonging to the current owner as read.
     *
     * Execution flow:
     * 1. Call `markNotificationRead(notificationId)`.
     *
     * Failure cases:
     * - Rejects when the notification is missing or the BFF returns an error envelope.
     *
     * Side effects:
     * - Sends `PATCH /api/notifications/:id/read`.
     */
    mutationFn: (notificationId: string) => markNotificationRead(notificationId),
    /**
     * Business purpose: Synchronize React Query notification caches and open browser tabs after marking a notification read.
     *
     * Business rules:
     * - Immediately update unread counts and invalidate notification lists across all subscribers.
     *
     * Execution flow:
     * 1. Write returned counts into `notifications.unreadCount` cache.
     * 2. Invalidate `notifications` queries and emit cross-tab sync signal.
     *
     * Failure cases:
     * - Invalidation failures propagate through React Query mutation lifecycle.
     *
     * Side effects:
     * - Mutates React Query cache and emits cross-tab broadcast event.
     */
    onSuccess: async (data) => {
      queryClient.setQueryData(apiQueryKeys.notifications.unreadCount(), {
        unreadCount: data.unreadCount,
        openCount: data.openCount,
      });
      await queryClient.invalidateQueries({
        queryKey: apiQueryKeys.notifications.all(),
      });
      broadcastNotificationSync();
    },
  });
}

/**
 * Business purpose: Provide a mutation hook to mark all unread notifications read and sync all open LCSP tabs.
 *
 * Business rules:
 * - Resets unread count to 0 immediately and preserves open HITL resolution status.
 *
 * Execution flow:
 * 1. Execute `markAllNotificationsRead()`.
 * 2. Update unread-count cache, invalidate notifications namespace, and broadcast cross-tab sync.
 *
 * Failure cases:
 * - Propagates network or BFF failures.
 *
 * Side effects:
 * - Mutates React Query caches and emits cross-tab broadcast event.
 */
export function useMarkAllNotificationsReadMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    /**
     * Business purpose: Acknowledge all unread notifications for the authenticated customer.
     *
     * Business rules:
     * - Transitions unread notification timestamps without altering open HITL resolution states.
     *
     * Execution flow:
     * 1. Call `markAllNotificationsRead()`.
     *
     * Failure cases:
     * - Propagates HTTP/BFF failure responses to mutation error state.
     *
     * Side effects:
     * - Sends `POST /api/notifications/read-all`.
     */
    mutationFn: () => markAllNotificationsRead(),
    /**
     * Business purpose: Synchronize unread counts and notification list caches across tabs after bulk read.
     *
     * Business rules:
     * - Immediately update unread count to the server-confirmed value and invalidate list queries.
     *
     * Execution flow:
     * 1. Set `notifications.unreadCount` cache data.
     * 2. Invalidate `notifications` queries and emit cross-tab sync signal.
     *
     * Failure cases:
     * - Invalidation errors propagate normally.
     *
     * Side effects:
     * - Mutates React Query cache and emits cross-tab broadcast event.
     */
    onSuccess: async (data) => {
      queryClient.setQueryData(apiQueryKeys.notifications.unreadCount(), {
        unreadCount: data.unreadCount,
        openCount: data.openCount,
      });
      await queryClient.invalidateQueries({
        queryKey: apiQueryKeys.notifications.all(),
      });
      broadcastNotificationSync();
    },
  });
}

/**
 * Business purpose: Persist changes to notification channel preferences and refresh cached state across tabs.
 *
 * Business rules:
 * - Updates `apiQueryKeys.notifications.preferences()` immediately upon server confirmation.
 *
 * Execution flow:
 * 1. Execute `updateNotificationPreferences(updates)`.
 * 2. Store confirmed server response in query cache and broadcast cross-tab sync.
 *
 * Failure cases:
 * - Rejects on validation or transport errors without overwriting confirmed cache state.
 *
 * Side effects:
 * - Mutates React Query cache and emits cross-tab broadcast event.
 */
export function useUpdateNotificationPreferencesMutation() {
  const queryClient = useQueryClient();

  return useMutation({
    /**
     * Business purpose: Persist updated channel preference flags via the BFF.
     *
     * Business rules:
     * - Sends partial or full `UpdateNotificationPreferencesInput` payload validated by contract schemas.
     *
     * Execution flow:
     * 1. Call `updateNotificationPreferences(updates)`.
     *
     * Failure cases:
     * - Rejects on Zod/upstream validation errors so previous cache state stays intact.
     *
     * Side effects:
     * - Sends `PATCH /api/notifications/preferences`.
     */
    mutationFn: (updates: UpdateNotificationPreferencesInput) =>
      updateNotificationPreferences(updates),
    /**
     * Business purpose: Update cached notification preferences and notify sibling tabs after save succeeds.
     *
     * Business rules:
     * - Cache reflects authoritative server payload only.
     *
     * Execution flow:
     * 1. Write confirmed preferences into React Query cache and broadcast sync.
     *
     * Failure cases:
     * - None: pure cache update.
     *
     * Side effects:
     * - Mutates React Query cache and emits cross-tab sync message.
     */
    onSuccess: (data) => {
      queryClient.setQueryData(apiQueryKeys.notifications.preferences(), data);
      broadcastNotificationSync();
    },
  });
}
