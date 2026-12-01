import { ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS } from "@lcsp/contracts/legal-rule-catalog";

export const LEGAL_RULE_FILTER_ALL = "ALL";
export const LEGAL_RULE_FILTER_PREPARED_WITH_ASSESSMENT_RULES =
  "PREPARED_WITH_ASSESSMENT_RULES";
export const LEGAL_RULE_COMPARE_NONE = "NONE";

// A UI-local cap on one import run; each document is still limited to 256 items by the API contract.
export const ASSESSMENT_RULE_IMPORT_MAX_FILES = 32;
// Mirrors the import contract's bounded self-attestation reason.
export const ASSESSMENT_RULE_IMPORT_REASON_MAX = 2000;
// Message keys (resolved from @lcsp/i18n) explaining why a chosen file cannot be sent.
export const ASSESSMENT_RULE_IMPORT_FILE_ISSUES = {
  INVALID_JSON: "importFileInvalidJson",
  INVALID_DOCUMENT: "importFileInvalidDocument",
  WRONG_CATALOG: "importFileWrongCatalog",
  STALE_REVISION: "importFileStaleRevision",
  DUPLICATE_FILE: "importFileDuplicate",
} as const;
// Message keys explaining why a portable import entry was skipped for the selected catalog.
export const ASSESSMENT_RULE_IMPORT_UNMATCHED_REASON_KEYS = {
  [ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS.NOT_IN_CATALOG]:
    "importUnmatchedNotInCatalog",
  [ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS.SOURCE_TEXT_CHANGED]:
    "importUnmatchedTextChanged",
  [ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS.AMBIGUOUS]:
    "importUnmatchedAmbiguous",
} as const;
// The import dialog moves IDLE -> CHECKING -> CHECKED -> IMPORTING -> DONE | PARTIAL -> ACTIVATION_CONFIRMING -> ACTIVATED; file/attestation edits reset to IDLE.
export const ASSESSMENT_RULE_IMPORT_STAGES = {
  IDLE: "IDLE",
  CHECKING: "CHECKING",
  CHECKED: "CHECKED",
  IMPORTING: "IMPORTING",
  DONE: "DONE",
  PARTIAL: "PARTIAL",
  ACTIVATION_CONFIRMING: "ACTIVATION_CONFIRMING",
  ACTIVATED: "ACTIVATED",
} as const;
