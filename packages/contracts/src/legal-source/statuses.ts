export const LEGAL_SOURCE_LIFECYCLE_STATUSES = {
  draft: "DRAFT",
  active: "ACTIVE",
  invalid: "INVALID",
  superseded: "SUPERSEDED",
} as const;

export type LegalSourceLifecycleStatus =
  (typeof LEGAL_SOURCE_LIFECYCLE_STATUSES)[keyof typeof LEGAL_SOURCE_LIFECYCLE_STATUSES];

// Shared across management.ts and document-graph.ts to avoid circular ESM imports.
export const LEGAL_REFERENCE_RESOLUTION_STATES = {
  RESOLVED: "RESOLVED",
  AMBIGUOUS: "AMBIGUOUS",
  UNRESOLVED: "UNRESOLVED",
} as const;
export type LegalReferenceResolutionState =
  (typeof LEGAL_REFERENCE_RESOLUTION_STATES)[keyof typeof LEGAL_REFERENCE_RESOLUTION_STATES];
