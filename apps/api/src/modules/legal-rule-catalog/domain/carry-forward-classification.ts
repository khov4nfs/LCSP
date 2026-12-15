import {
  CARRY_FORWARD_CITATION_CHANGES as CHANGE,
  CARRY_FORWARD_CLASSIFICATIONS as CLASS,
  type CarryForwardCitationChange,
  type CarryForwardClassification,
} from "@lcsp/contracts/legal-rule-catalog";

/**
 * The wording of one provision, reduced to layout-free fingerprints by the caller so this module stays pure.
 * Several fingerprints are one provision read several plausible ways (for example a gazette header before or after
 * its page number); any shared fingerprint proves the same text.
 */
export interface ProvisionWording {
  fingerprints: readonly string[];
  /**
   * Fingerprints of the wording once confirmed amendments are applied.
   * Absent or null means no amendment applies; an empty list means the provision has been removed.
   */
  effectiveFingerprints?: readonly string[] | null;
  /** A blocking effect issue on the provision or an ancestor prevents reliance on the derived wording. */
  effectUnresolved?: boolean;
}

export interface CarryForwardCitation {
  documentId: string;
  locator: string;
  /** The wording this rule was prepared against on the base Legal Source Version. */
  base: ProvisionWording;
}

export interface CarryForwardRule {
  legalRuleId: string;
  citations: readonly CarryForwardCitation[];
}

export interface CarryForwardCitationReport {
  documentId: string;
  locator: string;
  change: CarryForwardCitationChange;
}

export interface CarryForwardVerdict {
  legalRuleId: string;
  classification: CarryForwardClassification;
  /** Every changed citation, in the rule's citation order; empty when the rule is UNCHANGED. */
  changes: CarryForwardCitationReport[];
}

/** Draft provisions by `provisionKey`. */
export type DraftProvisions = ReadonlyMap<string, ProvisionWording>;

const SEPARATOR = "\u0000";

/**
 * Business purpose: Name one provision of one source document so base and draft provisions can be matched.
 *
 * Business rules:
 * - The same locator in two documents is two provisions, so the document is part of the identity.
 *
 * Execution flow:
 * 1. Join the document id and the locator with a character neither can contain.
 *
 * Failure cases:
 * - None; any pair of strings yields a key.
 *
 * Side effects:
 * - None: pure string construction.
 */
export function provisionKey(documentId: string, locator: string): string {
  return `${documentId}${SEPARATOR}${locator}`;
}

/**
 * Business purpose: Read the document and locator back out of a provision key, so reports can name a provision.
 *
 * Business rules:
 * - The inverse of `provisionKey`; the first separator ends the document id, so a locator may itself contain any text.
 *
 * Execution flow:
 * 1. Split at the first separator.
 *
 * Failure cases:
 * - A string that is not a provision key yields the whole text as the document and an empty locator; nothing is thrown.
 *
 * Side effects:
 * - None: pure string parsing.
 */
export function splitProvisionKey(key: string): {
  documentId: string;
  locator: string;
} {
  const at = key.indexOf(SEPARATOR);
  return at === -1
    ? { documentId: key, locator: "" }
    : { documentId: key.slice(0, at), locator: key.slice(at + 1) };
}

// Physical removal and changed source text are conclusive. Unresolved effects outrank proven amendments.
const SEVERITY: Record<CarryForwardCitationChange, number> = {
  [CHANGE.AMENDED]: 1,
  [CHANGE.EFFECT_UNRESOLVED]: 2,
  [CHANGE.CONTENT_CHANGED]: 3,
  [CHANGE.REMOVED]: 4,
};

const CLASSIFICATION_OF_CHANGE: Record<
  CarryForwardCitationChange,
  CarryForwardClassification
> = {
  [CHANGE.AMENDED]: CLASS.AMENDED,
  [CHANGE.EFFECT_UNRESOLVED]: CLASS.EFFECT_UNRESOLVED,
  [CHANGE.CONTENT_CHANGED]: CLASS.CONTENT_CHANGED,
  [CHANGE.REMOVED]: CLASS.CITATION_REMOVED,
};

/**
 * Business purpose: Prove that two readings of a provision are the same text, because a result may only be carried
 * on proof and never on a guess.
 *
 * Business rules:
 * - One shared fingerprint is proof; two lists with no common fingerprint, or an empty list, are not.
 *
 * Execution flow:
 * 1. Index one list and look for any fingerprint of the other in it.
 *
 * Failure cases:
 * - None; an empty side simply shares nothing.
 *
 * Side effects:
 * - None: pure comparison.
 */
function sharesFingerprint(
  left: readonly string[],
  right: readonly string[],
): boolean {
  const known = new Set(left);
  return right.some((fingerprint) => known.has(fingerprint));
}

/**
 * Business purpose: Read the wording a provision has in force, so an amendment that changes the obligation is seen
 * even when the published text did not change.
 *
 * Business rules:
 * - No amendment applying (null or absent) means the stored wording is the wording in force.
 * - An empty list means the provision has been removed and has no wording in force.
 *
 * Execution flow:
 * 1. Return the effective fingerprints when given, otherwise the stored ones.
 *
 * Failure cases:
 * - None; a provision no amendment touches falls back to its stored wording instead of failing.
 *
 * Side effects:
 * - None: pure selection.
 */
function effectiveOf(wording: ProvisionWording): readonly string[] {
  return wording.effectiveFingerprints ?? wording.fingerprints;
}

/**
 * Business purpose: Decide whether the published text a rule was prepared against is still the text on the draft.
 *
 * Business rules:
 * - Equal only by a shared fingerprint; a provision with no fingerprint on either side is never proven equal.
 *
 * Execution flow:
 * 1. Compare the stored fingerprints of base and draft.
 *
 * Failure cases:
 * - None; doubt returns false so the rule is treated as changed.
 *
 * Side effects:
 * - None: pure decision.
 */
function sameStoredWording(base: ProvisionWording, draft: ProvisionWording) {
  return sharesFingerprint(base.fingerprints, draft.fingerprints);
}

/**
 * Business purpose: Decide whether the wording in force after confirmed amendments is the same on base and draft.
 *
 * Business rules:
 * - Two removed provisions agree; a removed provision never matches one that still has wording.
 * - Otherwise equal only by a shared fingerprint of the wording in force.
 *
 * Execution flow:
 * 1. Resolve the wording in force on each side.
 * 2. Treat two removals as equal, else compare by shared fingerprint.
 *
 * Failure cases:
 * - None; doubt returns false so the rule is treated as amended.
 *
 * Side effects:
 * - None: pure decision.
 */
function sameEffectiveWording(base: ProvisionWording, draft: ProvisionWording) {
  const left = effectiveOf(base);
  const right = effectiveOf(draft);
  if (left.length === 0 && right.length === 0) return true;
  return sharesFingerprint(left, right);
}

/**
 * Business purpose: Say what, if anything, happened to one cited provision between the base source and the draft.
 *
 * Business rules:
 * - A provision missing from the draft is REMOVED.
 * - Changed stored wording is CONTENT_CHANGED. Identical stored text with a blocking issue is EFFECT_UNRESOLVED.
 * - Identical stored text with a proven change to the wording in force is AMENDED.
 *
 * Execution flow:
 * 1. Return REMOVED when the draft has no such provision.
 * 2. Compare stored wording, check for unresolved effects, then compare wording in force.
 *
 * Failure cases:
 * - None; null means the citation is unchanged.
 *
 * Side effects:
 * - None: pure decision.
 */
function changeOf(
  citation: CarryForwardCitation,
  draft: ProvisionWording | undefined,
): CarryForwardCitationChange | null {
  if (!draft) return CHANGE.REMOVED;
  if (!sameStoredWording(citation.base, draft)) return CHANGE.CONTENT_CHANGED;
  // Stored text cannot prove equivalence while the draft's effect is uncertain.
  if (draft.effectUnresolved) return CHANGE.EFFECT_UNRESOLVED;
  if (!sameEffectiveWording(citation.base, draft)) return CHANGE.AMENDED;
  return null;
}

/**
 * Business purpose: Decide whether a rule prepared on the base source can be carried onto a draft without a new
 * preparation, so only rules whose legal basis moved cost a new model run.
 *
 * Business rules:
 * - A rule is UNCHANGED only when every cited provision still exists with the same stored wording and the same
 *   effective wording and no blocking effect issue; only then may its earlier result be carried forward.
 * - Stored wording is compared by layout-free fingerprints: any shared fingerprint proves the same text, and a
 *   provision with nothing to compare is never proven unchanged.
 * - A provision whose stored wording is the same but whose wording in force differs because of a confirmed
 *   amendment is AMENDED; two removed provisions agree.
 * - Changed stored wording outranks an effective change on the same citation.
 * - The rule takes its most severe citation change: CITATION_REMOVED, CONTENT_CHANGED, EFFECT_UNRESOLVED, then AMENDED.
 * - A rule that cites nothing can never be proven unchanged and is treated as CONTENT_CHANGED.
 *
 * Execution flow:
 * 1. Look each cited provision up in the draft by document and locator.
 * 2. Compare stored wording, then effective wording, and record any change in citation order.
 * 3. Classify the rule by its most severe change, or UNCHANGED when there is none.
 *
 * Failure cases:
 * - Nothing is thrown; every doubt resolves to a changed classification so a result is never carried on a guess.
 *
 * Side effects:
 * - None: pure decision over the supplied snapshots.
 */
export function classifyCarryForward(
  rule: CarryForwardRule,
  draft: DraftProvisions,
): CarryForwardVerdict {
  if (rule.citations.length === 0)
    return {
      legalRuleId: rule.legalRuleId,
      classification: CLASS.CONTENT_CHANGED,
      changes: [],
    };
  const changes: CarryForwardCitationReport[] = [];
  let worst: CarryForwardCitationChange | null = null;
  for (const citation of rule.citations) {
    const change = changeOf(
      citation,
      draft.get(provisionKey(citation.documentId, citation.locator)),
    );
    if (change === null) continue;
    changes.push({
      documentId: citation.documentId,
      locator: citation.locator,
      change,
    });
    if (worst === null || SEVERITY[change] > SEVERITY[worst]) worst = change;
  }
  return {
    legalRuleId: rule.legalRuleId,
    classification:
      worst === null ? CLASS.UNCHANGED : CLASSIFICATION_OF_CHANGE[worst],
    changes,
  };
}

/**
 * Business purpose: Tell an Admin which provisions the draft added, so new obligations are not silently left
 * without a rule after rules are carried forward.
 *
 * Business rules:
 * - A provision is new when the draft has it and the base source did not; it is only reported, never turned into a rule.
 *
 * Execution flow:
 * 1. Index the base provision keys.
 * 2. Keep each distinct draft key the base lacks and return them sorted.
 *
 * Failure cases:
 * - None; empty inputs yield an empty list.
 *
 * Side effects:
 * - None: pure comparison.
 */
export function findNewProvisionKeys(
  baseKeys: Iterable<string>,
  draftKeys: Iterable<string>,
): string[] {
  const base = new Set(baseKeys);
  return [...new Set(draftKeys)].filter((key) => !base.has(key)).sort();
}
