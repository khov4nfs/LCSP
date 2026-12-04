import {
  LEGAL_RELATION_EFFECT_STATES,
  type LegalDocumentRelationView,
} from "@lcsp/contracts/legal-source";
import type { LegalRelationEffectSummary } from "../types/legal-relation-effect-summary.types";

/**
 * Business purpose: Tell an Administrator, before a draft is activated, how many auto-confirmed relations will
 * repeal provisions, are still waiting for their acting document's effective date, or are overruled by a manual status.
 *
 * Business rules:
 * - The server's effect eligibility is the only source of truth; this function never re-derives legal effect.
 * - Relations that never act on legal effect (informational kinds, rejected relations) are not counted.
 *
 * Execution flow:
 * 1. Walk the relations the server returned for the version.
 * 2. Count those whose effect eligibility is ACTIVE, PENDING_EFFECTIVE_DATE or BLOCKED_BY_MANUAL_STATUS.
 *
 * Failure cases:
 * - Nothing is thrown; an empty list yields zero counts.
 *
 * Side effects:
 * - None: pure counting over server data.
 */
export function summarizeLegalRelationEffects(
  relations: readonly LegalDocumentRelationView[],
): LegalRelationEffectSummary {
  const summary: LegalRelationEffectSummary = {
    acting: 0,
    waitingForDate: 0,
    blocked: 0,
  };
  for (const relation of relations) {
    if (relation.effectEligibility === LEGAL_RELATION_EFFECT_STATES.ACTIVE)
      summary.acting += 1;
    else if (
      relation.effectEligibility ===
      LEGAL_RELATION_EFFECT_STATES.PENDING_EFFECTIVE_DATE
    )
      summary.waitingForDate += 1;
    else if (
      relation.effectEligibility ===
      LEGAL_RELATION_EFFECT_STATES.BLOCKED_BY_MANUAL_STATUS
    )
      summary.blocked += 1;
  }
  return summary;
}
