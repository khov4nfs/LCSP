import {
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  LEGAL_DISCOVERY_RUN_STATES as RUN,
  type CandidateView,
  type JobState,
} from "@lcsp/contracts/legal-discovery";
import type { MessageKey } from "@lcsp/i18n";

import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";

import {
  BACKFILL_PANEL_MODES,
  CANDIDATE_ACTIONS_KINDS,
  type BackfillPanelMode,
  type CandidateActionKind,
} from "../types/legal-discovery.types";
import {
  BACKFILL_STALL_AFTER_MS,
  CANDIDATE_ACTIONS,
  EFFECT_STATE_MESSAGE_KEYS,
  FAILURE_CODE_FALLBACK_KEY,
  FAILURE_CODE_MESSAGE_KEYS,
  MATCHED_REASON_FALLBACK_KEY,
  MATCHED_REASON_MESSAGE_KEYS,
  STALE_IMPORT_AFTER_MS,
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

/**
 * Business purpose: Tell whether an approved law's import has run so long that it must have died, so the
 * administrator is not left with a candidate that can never be decided.
 *
 * Business rules:
 * - Only an APPROVED (import in flight) candidate can be stalled, and only after 15 minutes; a candidate with
 *   no recorded decision time is treated as stalled because nothing can show it is still running.
 *
 * Execution flow:
 * 1. Check the status, then compare the decision time with the clock.
 *
 * Failure cases:
 * - None: an unparseable time counts as stalled.
 *
 * Side effects:
 * - Pure; reads the clock only through its parameter.
 */
export function isImportStalled(candidate: CandidateView, now: number = Date.now()): boolean {
  if (candidate.status !== STATUS.approved) return false;
  const decidedAt = candidate.decidedAt ? Date.parse(candidate.decidedAt) : Number.NaN;
  return Number.isNaN(decidedAt) || now - decidedAt > STALE_IMPORT_AFTER_MS;
}

/**
 * Business purpose: Decide which actions to offer on a candidate so an administrator is never shown a
 * decision the server would refuse.
 *
 * Business rules:
 * - The decisions follow the candidate's status; a stalled import additionally offers retry and dismiss, a
 *   running one offers nothing.
 *
 * Execution flow:
 * 1. Use the stalled-import actions when the import is stalled, else the status's configured actions.
 *
 * Failure cases:
 * - None thrown; an unknown status offers no action.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
export function candidateActionsFor(
  candidate: CandidateView,
  now: number = Date.now(),
): readonly CandidateActionKind[] {
  return isImportStalled(candidate, now)
    ? [CANDIDATE_ACTIONS_KINDS.retry, CANDIDATE_ACTIONS_KINDS.dismiss]
    : CANDIDATE_ACTIONS[candidate.status];
}

/**
 * Business purpose: Show the legal effect an alert names in plain words instead of an internal state.
 *
 * Business rules:
 * - Only the known effect states are shown; anything else yields nothing, so a raw value never reaches the screen.
 *
 * Execution flow:
 * 1. Look the value up in the configured map and resolve it for the active locale.
 *
 * Failure cases:
 * - Returns null for a missing or unknown value.
 *
 * Side effects:
 * - Pure; reads the active locale only.
 */
export function effectStateLabel(value: unknown): string | null {
  const key = typeof value === "string" ? (EFFECT_STATE_MESSAGE_KEYS as Record<string, MessageKey>)[value] : undefined;
  return key ? resolveAppMessage(key) : null;
}

/**
 * Business purpose: Decide how to present the VBPL backfill so an administrator knows whether it is running,
 * waiting for them, finished or stuck.
 *
 * Business rules:
 * - No state, or a state that never ran, is "not started".
 * - A RUNNING run with no progress for 30 minutes is "stalled": its worker or command was lost and the
 *   administrator must resume it.
 *
 * Execution flow:
 * 1. Read the run state and, for RUNNING, compare the last progress time with the clock.
 *
 * Failure cases:
 * - None thrown; an unreadable progress time counts as stalled.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network; the clock comes in as a parameter.
 */
export function backfillPanelMode(state: JobState | undefined, now: number = Date.now()): BackfillPanelMode {
  if (!state || state.runState === null) return BACKFILL_PANEL_MODES.notStarted;
  if (state.runState === RUN.finished) return BACKFILL_PANEL_MODES.finished;
  if (state.runState === RUN.stopped) return BACKFILL_PANEL_MODES.stopped;
  const last = state.progressAt ? Date.parse(state.progressAt) : Number.NaN;
  return Number.isNaN(last) || now - last > BACKFILL_STALL_AFTER_MS
    ? BACKFILL_PANEL_MODES.stalled
    : BACKFILL_PANEL_MODES.running;
}

/**
 * Business purpose: Show a count as a number grouped for the administrator's language.
 *
 * Business rules:
 * - Uses the active app locale.
 *
 * Execution flow:
 * 1. Format with Intl.NumberFormat.
 *
 * Failure cases:
 * - None thrown; zero and large counts format like any other number.
 *
 * Side effects:
 * - Pure; reads the active locale only.
 */
export function formatDiscoveryCount(value: number): string {
  return new Intl.NumberFormat(appLocale).format(value);
}
