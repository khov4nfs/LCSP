import {
  LEGAL_RELATION_EFFECT_STATES,
  LEGAL_RELATION_GRANULARITIES,
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
  LEGAL_RELATION_REVIEWABLE_KINDS,
  type LegalDocumentRelationView,
  type LegalRelationEffectState,
  type LegalRelationGranularity,
  type LegalRelationKind,
  type LegalRelationReviewState,
} from "@lcsp/contracts/legal-source";

// The trailing separator marks a namespace, not a translatable leaf key.
// Consumers append only the leaf so resolved labels remain unchanged.
const ROOT = "pages.legalSources.relations.";

// These UI groups cover every contract kind while preserving the kind shown on each card.
export const LEGAL_RELATION_TABS = [
  "references",
  "implementation",
  "legalBasis",
  "amendments",
  "repeals",
  "forms",
] as const;

export const LEGAL_RELATION_TAB_BY_KIND = {
  [LEGAL_RELATION_KINDS.LEGAL_BASIS]: "legalBasis",
  [LEGAL_RELATION_KINDS.IMPLEMENTS]: "implementation",
  [LEGAL_RELATION_KINDS.CITES]: "references",
  [LEGAL_RELATION_KINDS.AMENDS]: "amendments",
  [LEGAL_RELATION_KINDS.REPEALS]: "repeals",
  [LEGAL_RELATION_KINDS.REPLACES]: "repeals",
} satisfies Record<LegalRelationKind, (typeof LEGAL_RELATION_TABS)[number]>;

// The two dedicated tabs use the same translated names as their relation badges.
export const LEGAL_RELATION_TAB_LABEL_KEYS = {
  references: `${ROOT}tabs.references`,
  implementation: `${ROOT}kind.IMPLEMENTS`,
  legalBasis: `${ROOT}kind.LEGAL_BASIS`,
  amendments: `${ROOT}tabs.amendments`,
  repeals: `${ROOT}tabs.repeals`,
  forms: `${ROOT}tabs.forms`,
} satisfies Record<(typeof LEGAL_RELATION_TABS)[number], string>;

/** i18n keys of every relation kind; the record type forces a label for each contract value. */
export const LEGAL_RELATION_KIND_LABEL_KEYS = Object.fromEntries(
  Object.values(LEGAL_RELATION_KINDS).map((kind) => [
    kind,
    `${ROOT}kind.${kind}`,
  ]),
) as Record<LegalRelationKind, string>;

export const LEGAL_RELATION_GRANULARITY_LABEL_KEYS = Object.fromEntries(
  Object.values(LEGAL_RELATION_GRANULARITIES).map((value) => [
    value,
    `${ROOT}granularity.${value}`,
  ]),
) as Record<LegalRelationGranularity, string>;

export const LEGAL_RELATION_REVIEW_STATE_LABEL_KEYS = Object.fromEntries(
  Object.values(LEGAL_RELATION_REVIEW_STATES).map((value) => [
    value,
    `${ROOT}reviewState.${value}`,
  ]),
) as Record<LegalRelationReviewState, string>;

export const LEGAL_RELATION_EFFECT_LABEL_KEYS = Object.fromEntries(
  Object.values(LEGAL_RELATION_EFFECT_STATES).map((value) => [
    value,
    `${ROOT}effect.${value}`,
  ]),
) as Record<LegalRelationEffectState, string>;

/** Effect states an administrator must notice; the others are informational. */
export const LEGAL_RELATION_WARNING_EFFECT_STATES: ReadonlySet<LegalRelationEffectState> =
  new Set([
    LEGAL_RELATION_EFFECT_STATES.PENDING_EFFECTIVE_DATE,
    LEGAL_RELATION_EFFECT_STATES.BLOCKED_BY_MANUAL_STATUS,
  ]);

/** Kinds that expose confirm and reject actions. */
export const LEGAL_RELATION_REVIEWABLE_DISPLAY_KINDS =
  LEGAL_RELATION_REVIEWABLE_KINDS;

export const LEGAL_RELATION_I18N_ROOT = ROOT;

// Curated anchors identify a form by its instrument, structural locator and
// heading together. Keep labels in i18n and anchors on the pinned Công Báo edition.
export const LEGAL_RELATION_FORM_PREVIEWS = [
  {
    documentId: /(?:^|[-_])356[-_]2025[-_]n[đd][-_]cp$/iu,
    locator: /(?:^|\/)part\/a(?:\/occurrence\/\d+)?$/iu,
    heading:
      /^(?:a\s+—\s+|phần\s+a\.\s+)?hồ sơ đánh giá tác động chuyển dữ liệu cá nhân xuyên/iu,
    labelKey: "formPreview.transferImpactPartA",
    url: "https://congbaocdn.chinhphu.vn/180507251028987904/2026/1/17/356signed-1768638052103952849513.pdf#page=56",
  },
  {
    documentId: /(?:^|[-_])356[-_]2025[-_]n[đd][-_]cp$/iu,
    locator: /(?:^|\/)part\/a(?:\/occurrence\/\d+)?$/iu,
    heading:
      /^(?:a\s+—\s+|phần\s+a\.\s+)?hồ sơ đánh giá tác động xử lý dữ liệu cá nhân của bên/iu,
    labelKey: "formPreview.processingImpactPartA",
    url: "https://congbaocdn.chinhphu.vn/180507251028987904/2026/1/17/356signed-1768638052103952849513.pdf#page=64",
  },
] as const;

/**
 * Business purpose: Identify a known long form and link to its official publication.
 * Business rules: Require the instrument identifier, locator and heading to agree
 * before linking to a curated PDF page.
 * Execution flow:
 * 1. Compare the relation endpoint with the approved form metadata.
 * 2. Return a matching publication anchor and form name.
 * Failure cases: Missing or conflicting identity yields no form preview.
 * Side effects: Read-only lookup.
 */
export function findLegalRelationFormPreview(
  documentId?: string | null,
  locator?: string | null,
  title?: string | null,
) {
  const heading = (title ?? "").normalize("NFC").replace(/\s+/gu, " ").trim();
  return LEGAL_RELATION_FORM_PREVIEWS.find(
    (form) =>
      form.documentId.test(documentId ?? "") &&
      form.locator.test(locator ?? "") &&
      form.heading.test(heading),
  );
}

const ANNEX_LOCATOR = /(?:^|\/)(?:annex|schedule)\/[^/]+(?:\/|$)/iu;

/**
 * Business purpose: Keep informational form and annex citations in their own tab.
 * Business rules: Use explicit annex paths or verified form identities. Preserve
 * the existing review tab for relations capable of changing legal effect.
 * Execution flow:
 * 1. Map the relation kind to its regular tab.
 * 2. For an informational citation, inspect the two endpoints for a form or annex.
 * Failure cases: Unknown endpoints remain in the regular tab for their kind.
 * Side effects: Presentation only. No index or review decision is changed.
 */
export function legalRelationTabFor(
  relation: LegalDocumentRelationView,
): (typeof LEGAL_RELATION_TABS)[number] {
  const tab = LEGAL_RELATION_TAB_BY_KIND[relation.kind];
  // Reviewable effects must remain discoverable in the amendment or repeal tab.
  if (LEGAL_RELATION_REVIEWABLE_KINDS.has(relation.kind)) return tab;

  // An appendix can be either endpoint, including citations coming from a form.
  const endpoints = [
    [relation.fromDocumentId, relation.fromLocator, relation.fromTitle],
    [relation.toDocumentId, relation.toLocator, relation.toTitle],
  ] as const;
  return endpoints.some(
    ([documentId, locator, title]) =>
      ANNEX_LOCATOR.test(locator ?? "") ||
      findLegalRelationFormPreview(documentId, locator, title),
  )
    ? "forms"
    : tab;
}
