import type { MessageKey } from "@lcsp/i18n";

import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";

import {
  FAILURE_CODE_FALLBACK_KEY,
  FAILURE_CODE_MESSAGE_KEYS,
  MATCHED_REASON_FALLBACK_KEY,
  MATCHED_REASON_MESSAGE_KEYS,
} from "../config/legal-discovery.config";

/**
 * Business purpose: Show a topic the relevance filter matched in the administrator's language instead of its
 * internal name.
 *
 * Business rules:
 * - Known topic groups map to localized names; an unknown one shows a generic topic, never the raw identifier.
 *
 * Execution flow:
 * 1. Look the reason up in the configured map, else use the generic key, and resolve it for the active locale.
 *
 * Failure cases:
 * - None: an unknown reason falls back to the generic copy.
 *
 * Side effects:
 * - Pure; reads the active locale only.
 */
export function matchedReasonLabel(reason: string): string {
  return resolveAppMessage(
    MATCHED_REASON_MESSAGE_KEYS[reason] ?? MATCHED_REASON_FALLBACK_KEY,
  );
}

/**
 * Business purpose: Explain why an import or a source run failed in plain language, never as a raw error code.
 *
 * Business rules:
 * - Known import rejections and source failures map to localized sentences; an unknown or missing code shows a
 *   generic sentence.
 *
 * Execution flow:
 * 1. Look the code up in the configured map, else use the generic key, and resolve it for the active locale.
 *
 * Failure cases:
 * - None: an unknown code falls back to the generic copy.
 *
 * Side effects:
 * - Pure; reads the active locale only.
 */
export function failureCodeLabel(code: string | null): string {
  return resolveAppMessage(
    (code ? FAILURE_CODE_MESSAGE_KEYS[code] : undefined) ?? FAILURE_CODE_FALLBACK_KEY,
  );
}

/**
 * Business purpose: Show a timestamp as a localized date and time instead of an ISO string.
 *
 * Business rules:
 * - Uses the active app locale; an unparseable value is shown as the "not available" copy rather than raw text.
 *
 * Execution flow:
 * 1. Parse the ISO string and format it with Intl.DateTimeFormat.
 *
 * Failure cases:
 * - An invalid date returns the shared "not available" copy.
 *
 * Side effects:
 * - Pure; reads the active locale only.
 */
export function formatDiscoveryTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return resolveAppMessage("common.ui.notAvailable");
  return new Intl.DateTimeFormat(appLocale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/**
 * Business purpose: Show a relevance score as a percentage an administrator can read at a glance.
 *
 * Business rules:
 * - The score is 0 to 1 and is shown rounded to a whole percent.
 *
 * Execution flow:
 * 1. Clamp to 0..1 and format with Intl.NumberFormat percent style.
 *
 * Failure cases:
 * - None: out-of-range values are clamped.
 *
 * Side effects:
 * - Pure; reads the active locale only.
 */
export function formatRelevance(score: number): string {
  const clamped = Math.min(Math.max(score, 0), 1);
  return new Intl.NumberFormat(appLocale, { style: "percent", maximumFractionDigits: 0 }).format(clamped);
}

/**
 * Business purpose: Name a library draft version the way administrators already see it ("Version 3"), without
 * showing the internal label.
 *
 * Business rules:
 * - A generated label such as `legal-library.v3` becomes "Version 3"; a custom name is shown as it is.
 *
 * Execution flow:
 * 1. Read the trailing version number and format it with the shared numbered-version copy.
 *
 * Failure cases:
 * - A label without a number is returned unchanged.
 *
 * Side effects:
 * - Pure; reads the active locale only.
 */
export function draftVersionLabel(version: string): string {
  const number = /v?(\d+(?:[._-]\d+)*)$/iu.exec(version)?.[1];
  return number
    ? formatAppMessage("common.ui.numberedVersion" as MessageKey, { version: number })
    : version;
}
