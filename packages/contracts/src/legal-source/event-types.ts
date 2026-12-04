// Only live version and document events remain after whole-source deletion is retired.
export const LEGAL_SOURCE_EVENT_TYPES = {
  documentEffectUpdated: "LEGAL_SOURCE_DOCUMENT_EFFECT_UPDATED",
  documentCorpusRoleUpdated: "LEGAL_SOURCE_DOCUMENT_CORPUS_ROLE_UPDATED",
  relationReviewed: "LEGAL_SOURCE_RELATION_REVIEWED",
  legalSourceIngested: "legal_source.ingested",
  legalSourceVersionActivated: "event.legal-source.activated.v1",
} as const;
