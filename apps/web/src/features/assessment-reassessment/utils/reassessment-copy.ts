import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";

/**
 * Business purpose: Present reassessment wording in the customer's language, filling in names, counts and dates.
 * Business rules:
 * - Values are display text only and are never treated as message keys.
 * Execution flow:
 * 1. Resolve the key in the requested locale. 2. Replace each named placeholder with its value.
 * Failure cases:
 * - An unknown key returns the key itself; a placeholder without a value stays visible so it is noticed.
 * Side effects:
 * - Pure calculation.
 */
export function reassessmentCopy(
  locale: Locale,
  key: MessageKey,
  values: Record<string, string | number> = {},
): string {
  let text = resolveMessage(locale, key);
  for (const [name, value] of Object.entries(values)) {
    text = text.replaceAll(`{${name}}`, String(value));
  }
  return text;
}

/**
 * Business purpose: Show a calendar day (such as the legal evaluation date) the same way for everyone.
 * Business rules:
 * - The day is a plain calendar date, so it is formatted in UTC and never shifts with the viewer's time zone.
 * Execution flow:
 * 1. Parse the day at UTC midnight. 2. Format it for the locale.
 * Failure cases:
 * - An unparseable value is returned unchanged.
 * Side effects:
 * - Pure calculation.
 */
export function formatReassessmentDay(locale: Locale, day: string): string {
  const date = new Date(`${day.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return day;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(date);
}

/**
 * Business purpose: Show when a preview stops being valid, in the viewer's own clock.
 * Business rules:
 * - A moment in time is shown in the viewer's local time zone, unlike a calendar day.
 * Execution flow:
 * 1. Parse the instant. 2. Format its time for the locale.
 * Failure cases:
 * - An unparseable value is returned unchanged.
 * Side effects:
 * - Pure calculation.
 */
export function formatReassessmentTime(locale: Locale, instant: string): string {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return instant;
  return new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(date);
}
