"use client";

import type { NotificationSummary } from "@lcsp/contracts/notifications";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { BellIcon, CheckCheckIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useMarkAllNotificationsReadMutation,
  useMarkNotificationReadMutation,
  useNotificationsQuery,
  useUnreadNotificationCountQuery,
} from "@/lib/api/notification-queries";
import { getAppLocaleSnapshot, subscribeToAppLocale } from "@/lib/locale";
import { NotificationItem } from "../molecules/notification-item";

const FALLBACK_ROUTER = {
  /**
   * Business purpose: Provide a safe no-op router when NotificationBell renders outside Next App Router context.
   *
   * Business rules:
   * - Prevents runtime errors during isolated test rendering.
   *
   * Execution flow:
   * 1. Accept href and return without navigating.
   *
   * Failure cases:
   * - None: inert fallback.
   *
   * Side effects:
   * - None.
   */
  push: () => {},
};

/**
 * Business purpose: Safely access Next App Router inside NotificationBell without crashing isolated renders.
 *
 * Business rules:
 * - Returns Next.js router when present; otherwise returns `FALLBACK_ROUTER`.
 *
 * Execution flow:
 * 1. Call `useRouter()` inside try/catch.
 *
 * Failure cases:
 * - Missing App Router context falls back cleanly.
 *
 * Side effects:
 * - Read-only router context access.
 */
function useSafeRouter() {
  try {
    return useRouter();
  } catch {
    return FALLBACK_ROUTER;
  }
}

/**
 * Business purpose: Render the workspace header Notification Center bell, unread count badge, and dropdown feed.
 *
 * Business rules:
 * - Displays live unread badge count (capped visually at `99+`) driven by `useUnreadNotificationCountQuery`.
 * - Opening a notification marks it read (if unread) and navigates directly to its canonical Assessment + `requestId` deep link.
 * - Supports marking individual items read or marking all unread notifications read while preserving open/resolved badges.
 *
 * Execution flow:
 * 1. Subscribe to unread counts, paginated notification list, and mark-read mutations.
 * 2. Render bell trigger with unread badge and accessible label.
 * 3. Render dropdown content with header actions, loading/error/empty states, and `NotificationItem` list.
 *
 * Failure cases:
 * - Query failures display an explicit retry state instead of blanking the shell.
 * - Individual mark-read errors do not prevent deep-link navigation.
 *
 * Side effects:
 * - Issues notification queries/mutations through `/api/notifications/*` and navigates on item click.
 */
export function NotificationBell() {
  const router = useSafeRouter();
  const [open, setOpen] = useState(false);
  const locale = useSyncExternalStore(
    subscribeToAppLocale,
    getAppLocaleSnapshot,
    getAppLocaleSnapshot,
  );
  const t = (key: string) => resolveMessage(locale, key as MessageKey);

  const unreadQuery = useUnreadNotificationCountQuery();
  const listQuery = useNotificationsQuery({ limit: 20, offset: 0 });
  const markReadMutation = useMarkNotificationReadMutation();
  const markAllMutation = useMarkAllNotificationsReadMutation();

  const unreadCount =
    unreadQuery.data?.unreadCount ?? listQuery.data?.unreadCount ?? 0;
  const badgeText = unreadCount > 99 ? "99+" : String(unreadCount);
  const items = listQuery.data?.items ?? [];

  /**
   * Business purpose: Mark an unread notification read when clicked and navigate to its Assessment deep link.
   *
   * Business rules:
   * - Closes the dropdown immediately for responsive UX.
   * - Only dispatches `markReadMutation` when `notification.readAt === null`.
   *
   * Execution flow:
   * 1. Close dropdown menu and navigate to `notification.deepLinkPath`.
   * 2. Trigger `markReadMutation.mutateAsync` in the background if unread.
   *
   * Failure cases:
   * - Failed mark-read requests are swallowed after navigation so user access is never blocked.
   *
   * Side effects:
   * - Navigates browser route and issues `PATCH /api/notifications/:id/read` when unread.
   */
  async function handleOpenNotification(notification: NotificationSummary) {
    setOpen(false);
    router.push(notification.deepLinkPath);
    if (notification.readAt === null) {
      try {
        await markReadMutation.mutateAsync(notification.id);
      } catch {
        // Navigation succeeded; unread count will resync on next query refetch.
      }
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            data-slot="notification-bell-trigger"
            aria-label={t("pages.workspace.notifications.bellAriaLabel")}
            className="relative"
          >
            <BellIcon className="size-4" aria-hidden="true" />
            {unreadCount > 0 ? (
              <Badge
                variant="destructive"
                data-slot="notification-unread-badge"
                className="pointer-events-none absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs leading-none font-semibold"
              >
                {badgeText}
              </Badge>
            ) : null}
          </Button>
        }
      />

      <DropdownMenuContent
        align="end"
        sideOffset={8}
        data-slot="notification-center-popover"
        className="w-80 rounded-xl border-border bg-popover p-0 shadow-xl sm:w-96"
      >
        <div className="flex items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              {t("pages.workspace.notifications.centerTitle")}
            </h2>
            {unreadCount > 0 ? (
              <Badge variant="secondary" className="text-xs">
                {badgeText}
              </Badge>
            ) : null}
          </div>
          {unreadCount > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={markAllMutation.isPending}
              onClick={() => void markAllMutation.mutateAsync()}
              className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <CheckCheckIcon className="size-3.5" aria-hidden="true" />
              {t("pages.workspace.notifications.markAllRead")}
            </Button>
          ) : null}
        </div>

        <Separator />

        <div className="max-h-96 overflow-y-auto p-2">
          {listQuery.isPending ? (
            <div className="space-y-2 p-2">
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-16 w-full rounded-lg" />
            </div>
          ) : listQuery.isError ? (
            <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
              <p className="text-xs text-muted-foreground">
                {t("pages.workspace.notifications.loadError")}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void listQuery.refetch()}
              >
                {t("pages.workspace.notifications.retry")}
              </Button>
            </div>
          ) : items.length === 0 ? (
            <div className="px-4 py-8 text-center">
              <p className="text-sm font-medium text-foreground">
                {t("pages.workspace.notifications.emptyTitle")}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("pages.workspace.notifications.emptyDescription")}
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              {items.map((item) => (
                <NotificationItem
                  key={item.id}
                  notification={item}
                  locale={locale}
                  isMarkingRead={markReadMutation.isPending}
                  onOpen={(target) => void handleOpenNotification(target)}
                  onMarkRead={(id) => void markReadMutation.mutateAsync(id)}
                />
              ))}
            </div>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
