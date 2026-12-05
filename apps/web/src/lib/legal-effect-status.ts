import { LEGAL_SOURCE_CHUNK_STATUSES } from "@lcsp/contracts/legal-source";
import type { MessageKey } from "@lcsp/i18n";

import { resolveAppMessage } from "@/lib/i18n";

// Explicit mapping for both canonical chunk statuses and historical document fallback tokens
// (`NOT_STATED` on unmigrated uploads and `IN_FORCE` on historical result fixtures).
const EFFECT_STATUS_MESSAGE_KEYS: Readonly<Record<string, MessageKey>> = {
  [LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE]:
    "pages.legalSources.effectStatuses.EFFECTIVE",
  [LEGAL_SOURCE_CHUNK_STATUSES.REPEALED]:
    "pages.legalSources.effectStatuses.REPEALED",
  [LEGAL_SOURCE_CHUNK_STATUSES.FUTURE]:
    "pages.legalSources.effectStatuses.FUTURE",
  [LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN]:
    "pages.legalSources.effectStatuses.UNKNOWN",
  NOT_STATED: "pages.legalSources.effectStatuses.NOT_STATED",
  IN_FORCE: "pages.legalSources.effectStatuses.IN_FORCE",
};

/**
 * Business purpose: Translate raw legal-source effect status tokens (including historical `NOT_STATED`
 * and `IN_FORCE` tokens) into human-readable localized labels for Admin and Legal Library views.
 *
 * Business rules:
 * - Known canonical and legacy effect status tokens always resolve via `@lcsp/i18n`.
 * - Missing or blank values resolve to the localized `NOT_STATED` label rather than exposing raw tokens.
 *
 * Execution flow:
 * 1. Normalize whitespace and uppercase on the incoming status token.
 * 2. Look up the matching `@lcsp/i18n` message key and resolve it for the active locale.
 *
 * Failure cases:
 * - Unrecognized custom strings fall back to the raw string only when no known token matches.
 *
 * Side effects:
 * - None: pure localized presentation helper.
 */
export function formatLegalEffectStatus(
  status: string | null | undefined,
): string {
  const normalized = status?.trim().toUpperCase();
  if (!normalized) {
    return resolveAppMessage("pages.legalSources.effectStatuses.NOT_STATED");
  }
  const key = EFFECT_STATUS_MESSAGE_KEYS[normalized];
  return key ? resolveAppMessage(key) : status!;
}
