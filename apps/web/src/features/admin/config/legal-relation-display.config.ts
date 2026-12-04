import {
  LEGAL_RELATION_EFFECT_STATES,
  LEGAL_RELATION_GRANULARITIES,
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
  LEGAL_RELATION_REVIEWABLE_KINDS,
  type LegalRelationEffectState,
  type LegalRelationGranularity,
  type LegalRelationKind,
  type LegalRelationReviewState,
} from "@lcsp/contracts/legal-source";

// The trailing separator marks a namespace, not a translatable leaf key.
// Consumers append only the leaf so resolved labels remain unchanged.
const ROOT = "pages.legalSources.relations.";

// These UI groups cover every contract kind while preserving the kind shown on each card.
export const LEGAL_RELATION_TABS = ["references", "amendments", "repeals"] as const;

export const LEGAL_RELATION_TAB_BY_KIND = {
  [LEGAL_RELATION_KINDS.LEGAL_BASIS]: "references",
  [LEGAL_RELATION_KINDS.IMPLEMENTS]: "references",
  [LEGAL_RELATION_KINDS.CITES]: "references",
  [LEGAL_RELATION_KINDS.AMENDS]: "amendments",
  [LEGAL_RELATION_KINDS.REPEALS]: "repeals",
  [LEGAL_RELATION_KINDS.REPLACES]: "repeals",
} satisfies Record<LegalRelationKind, (typeof LEGAL_RELATION_TABS)[number]>;

/** i18n keys of every relation kind; the record type forces a label for each contract value. */
export const LEGAL_RELATION_KIND_LABEL_KEYS = Object.fromEntries(
  Object.values(LEGAL_RELATION_KINDS).map((kind) => [kind, `${ROOT}kind.${kind}`]),
) as Record<LegalRelationKind, string>;

export const LEGAL_RELATION_GRANULARITY_LABEL_KEYS = Object.fromEntries(
  Object.values(LEGAL_RELATION_GRANULARITIES).map((value) => [value, `${ROOT}granularity.${value}`]),
) as Record<LegalRelationGranularity, string>;

export const LEGAL_RELATION_REVIEW_STATE_LABEL_KEYS = Object.fromEntries(
  Object.values(LEGAL_RELATION_REVIEW_STATES).map((value) => [value, `${ROOT}reviewState.${value}`]),
) as Record<LegalRelationReviewState, string>;

export const LEGAL_RELATION_EFFECT_LABEL_KEYS = Object.fromEntries(
  Object.values(LEGAL_RELATION_EFFECT_STATES).map((value) => [value, `${ROOT}effect.${value}`]),
) as Record<LegalRelationEffectState, string>;

/** Effect states an administrator must notice; the others are informational. */
export const LEGAL_RELATION_WARNING_EFFECT_STATES: ReadonlySet<LegalRelationEffectState> =
  new Set([
    LEGAL_RELATION_EFFECT_STATES.PENDING_EFFECTIVE_DATE,
    LEGAL_RELATION_EFFECT_STATES.BLOCKED_BY_MANUAL_STATUS,
  ]);

/** Kinds that expose confirm and reject actions. */
export const LEGAL_RELATION_REVIEWABLE_DISPLAY_KINDS = LEGAL_RELATION_REVIEWABLE_KINDS;

export const LEGAL_RELATION_I18N_ROOT = ROOT;
