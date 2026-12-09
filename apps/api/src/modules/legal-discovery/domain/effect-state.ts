import {
  LEGAL_DISCOVERY_EFFECT_STATES as STATES,
  type LegalDiscoveryEffectState,
} from "@lcsp/contracts/legal-discovery";

/** Source wording (VBPL and Công báo registry names, diacritics folded) and the library's own statuses. */
const STATE_BY_WORDING: Readonly<Record<string, LegalDiscoveryEffectState>> = {
  "con hieu luc": STATES.inForce,
  "het hieu luc mot phan": STATES.partlyExpired,
  "chua co hieu luc": STATES.notYetInForce,
  "ngung hieu luc": STATES.suspended,
  "het hieu luc toan bo": STATES.expired,
  "khong con phu hop": STATES.noLongerApplicable,
  effective: STATES.inForce,
  repealed: STATES.expired,
  future: STATES.notYetInForce,
};

/**
 * Business purpose: Compare the legal effect a source states with the one the library holds even though the
 * two are written in different vocabularies, so a library document is flagged only when its effect really
 * changed.
 *
 * Business rules:
 * - Source wording ("Còn hiệu lực") and the library's own statuses (EFFECTIVE, REPEALED, FUTURE) map onto one
 *   set of effect states; case and diacritics are ignored.
 * - A status that is not stated (NOT_STATED, UNKNOWN, empty) or not recognised has no effect state, so it can
 *   never be reported as a change.
 *
 * Execution flow:
 * 1. Fold diacritics and case and trim the text.
 * 2. Look the wording up in the table.
 *
 * Failure cases:
 * - Returns null for anything unstated or unrecognised; nothing is thrown.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
export function classifyEffectStatus(
  raw: string,
): LegalDiscoveryEffectState | null {
  const folded = raw
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[đĐ]/gu, "d")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
  return STATE_BY_WORDING[folded] ?? null;
}
