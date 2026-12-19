import {
  CHANGE_FACTORS as F,
  CHANGE_FACTOR_STATES as S,
  type ChangeFactor,
  type ChangeFactorState,
} from "@lcsp/contracts/assessment-domain";
import type { AttributionSide } from "./types.js";

export interface ChangeAttribution {
  factors: Record<ChangeFactor, ChangeFactorState>;
  changedFactors: ChangeFactor[];
  unknownFactors: ChangeFactor[];
  soleCandidate: ChangeFactor | null;
  causeEstablished: false;
}

/**
 * Business purpose: Compare the recorded values of one observed factor.
 * Business rules:
 * - Both values are known.
 * Execution flow:
 * 1. Test the identities for equality.
 * Failure cases:
 * - Different values produce a CHANGED state.
 * Side effects:
 * - Returns a factor state without writing data.
 */
const same = (a: string, b: string): ChangeFactorState =>
  a === b ? S.UNCHANGED : S.CHANGED;
/**
 * Business purpose: Preserve uncertainty when comparing optional telemetry.
 * Business rules:
 * - A missing value on either side means the factor is unknown.
 * Execution flow:
 * 1. Check presence and then compare known values.
 * Failure cases:
 * - Absent telemetry produces UNKNOWN.
 * Side effects:
 * - Returns a factor state without writing data.
 */
const sameKnown = (a: string | null, b: string | null): ChangeFactorState =>
  a === null || b === null ? S.UNKNOWN : same(a, b);

/**
 * Business purpose: List the factors that differ between two assessments and may explain a changed result,
 * without claiming that any of them caused it.
 * Business rules:
 * - Only observed differences are listed; the system never reports a cause as established.
 * - Model and instruction are UNKNOWN when either side has no recorded value (older assessments).
 * - A single candidate is named only when exactly one factor changed and no factor is UNKNOWN, because an
 *   unknown factor could equally explain the change.
 * Execution flow:
 * 1. Compare each factor's recorded value.
 * 2. Collect changed and unknown factors in a fixed order.
 * 3. Name a sole candidate only under the rule above.
 * Failure cases:
 * - Empty inputs return an empty result or the documented fallback.
 * Side effects:
 * - Pure calculation.
 */
export function attributeChanges(
  base: AttributionSide,
  target: AttributionSide,
): ChangeAttribution {
  const factors: Record<ChangeFactor, ChangeFactorState> = {
    [F.REPOSITORY]: same(base.repositoryPin, target.repositoryPin),
    [F.LEGAL_SOURCE]: same(
      base.legalSourceVersionId,
      target.legalSourceVersionId,
    ),
    [F.RULE_SET]:
      base.ruleSetVersionId === target.ruleSetVersionId &&
      base.ruleSetDigest === target.ruleSetDigest
        ? S.UNCHANGED
        : S.CHANGED,
    [F.BUSINESS_FACTS]: sameKnown(
      base.businessFactsDigest,
      target.businessFactsDigest,
    ),
    [F.MODEL]: sameKnown(
      base.models?.join("|") ?? null,
      target.models?.join("|") ?? null,
    ),
    [F.INSTRUCTION]: sameKnown(base.rootAgentVersion, target.rootAgentVersion),
  };
  const order = Object.values(F);
  const changedFactors = order.filter((f) => factors[f] === S.CHANGED);
  const unknownFactors = order.filter((f) => factors[f] === S.UNKNOWN);
  const soleCandidate =
    changedFactors.length === 1 && unknownFactors.length === 0
      ? changedFactors[0]
      : null;
  return {
    factors,
    changedFactors,
    unknownFactors,
    soleCandidate,
    causeEstablished: false,
  };
}
