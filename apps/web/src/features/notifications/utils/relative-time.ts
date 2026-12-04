import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import type { Locale } from "@lcsp/contracts/shared";

/**
 * Business purpose: Format a notification timestamp as a concise localized relative age string.
 *
 * Business rules:
 * - Under 1 minute renders `"justNow"`; under 1 hour renders minutes; under 24 hours renders hours; otherwise renders days.
 * - Uses `@lcsp/i18n` exclusively for display labels.
 *
 * Execution flow:
 * 1. Parse ISO timestamp and compute elapsed milliseconds from `nowMs`.
 * 2. Select localized relative bucket and interpolate `{count}`.
 *
 * Failure cases:
 * - Invalid timestamps fall back to `"justNow"` without throwing.
 *
 * Side effects:
 * - Pure date formatting; no I/O.
 */
export function formatRelativeNotificationTime(
  isoTimestamp: string,
  locale: Locale,
  nowMs: number = Date.now(),
): string {
  const parsedMs = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsedMs)) {
    return resolveMessage(
      locale,
      "pages.workspace.notifications.justNow" as MessageKey,
    );
  }

  const diffSeconds = Math.max(0, Math.floor((nowMs - parsedMs) / 1000));
  if (diffSeconds < 60) {
    return resolveMessage(
      locale,
      "pages.workspace.notifications.justNow" as MessageKey,
    );
  }

  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return resolveMessage(
      locale,
      "pages.workspace.notifications.minutesAgo" as MessageKey,
    ).replaceAll("{count}", String(diffMinutes));
  }

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return resolveMessage(
      locale,
      "pages.workspace.notifications.hoursAgo" as MessageKey,
    ).replaceAll("{count}", String(diffHours));
  }

  const diffDays = Math.floor(diffHours / 24);
  return resolveMessage(
    locale,
    "pages.workspace.notifications.daysAgo" as MessageKey,
  ).replaceAll("{count}", String(diffDays));
}
