"use client";

import {
  NOTIFICATION_RESOLUTION_STATES,
  type NotificationSummary,
} from "@lcsp/contracts/notifications";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { CheckIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatRelativeNotificationTime } from "../../utils/relative-time";

export type NotificationItemProps = {
  notification: NotificationSummary;
  locale: Locale;
  isMarkingRead?: boolean;
  onOpen: (notification: NotificationSummary) => void;
  onMarkRead: (notificationId: string) => void;
};

/**
 * Business purpose: Render a single HITL notification row inside the Notification Center with independent read and resolution indicators.
 *
 * Business rules:
 * - Displays assessment name, localized summary, resolution state badge, relative age, and unread indicator.
 * - Clicking the row opens the assessment deep link; clicking the check button marks read without navigating.
 * - Uses `@lcsp/i18n` for every visible and accessible label; no hardcoded display strings or HTML `title` attributes.
 *
 * Execution flow:
 * 1. Format localized summary text, resolution badge label/variant, and relative timestamp.
 * 2. Render interactive row and optional mark-as-read action when unread.
 *
 * Failure cases:
 * - Invalid timestamps fall back to `"justNow"` via `formatRelativeNotificationTime`.
 *
 * Side effects:
 * - Invokes `onOpen` or `onMarkRead` callbacks provided by `NotificationBell`.
 */
export function NotificationItem({
  notification,
  locale,
  isMarkingRead = false,
  onOpen,
  onMarkRead,
}: NotificationItemProps) {
  const t = (key: string) => resolveMessage(locale, key as MessageKey);
  const isUnread = notification.readAt === null;

  const summaryText =
    notification.questionCountInBatch > 1
      ? t("pages.workspace.notifications.inputNeededMultiple")
          .replaceAll("{assessmentName}", notification.assessmentName)
          .replaceAll("{count}", String(notification.questionCountInBatch))
      : t("pages.workspace.notifications.inputNeededSingle").replaceAll(
          "{assessmentName}",
          notification.assessmentName,
        );

  const statusLabelKey =
    notification.resolutionState === NOTIFICATION_RESOLUTION_STATES.resolved
      ? "pages.workspace.notifications.statusResolved"
      : notification.resolutionState ===
          NOTIFICATION_RESOLUTION_STATES.superseded
        ? "pages.workspace.notifications.statusSuperseded"
        : notification.resolutionState ===
            NOTIFICATION_RESOLUTION_STATES.cancelled
          ? "pages.workspace.notifications.statusCancelled"
          : "pages.workspace.notifications.statusOpen";

  const statusVariant =
    notification.resolutionState === NOTIFICATION_RESOLUTION_STATES.open
      ? "default"
      : notification.resolutionState === NOTIFICATION_RESOLUTION_STATES.resolved
        ? "secondary"
        : "outline";

  const relativeTime = formatRelativeNotificationTime(
    notification.createdAt,
    locale,
  );

  return (
    <div
      data-slot="notification-item"
      data-notification-id={notification.id}
      data-unread={isUnread ? "true" : "false"}
      className={cn(
        "flex items-start gap-2.5 rounded-lg border border-transparent px-3 py-2.5 transition-colors hover:bg-muted/60",
        isUnread && "border-border/60 bg-muted/40",
      )}
    >
      <div className="mt-1.5 flex w-2 shrink-0 justify-center">
        {isUnread ? (
          <span
            aria-label={t("pages.workspace.notifications.unreadDotLabel")}
            className="size-2 rounded-full bg-primary"
          />
        ) : null}
      </div>

      <button
        type="button"
        onClick={() => onOpen(notification)}
        className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="truncate text-sm font-medium text-foreground">
            {notification.assessmentName}
          </span>
          <Badge variant={statusVariant} className="text-xs">
            {t(statusLabelKey)}
          </Badge>
        </div>
        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
          {summaryText}
        </p>
        <p className="mt-1 text-xs text-muted-foreground/80">{relativeTime}</p>
      </button>

      {isUnread ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={isMarkingRead}
          aria-label={t("pages.workspace.notifications.markRead")}
          onClick={() => onMarkRead(notification.id)}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <CheckIcon className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
