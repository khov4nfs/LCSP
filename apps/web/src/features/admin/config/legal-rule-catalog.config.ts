import { ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS } from "@lcsp/contracts/legal-rule-catalog";

export const LEGAL_RULE_FILTER_ALL = "ALL";
export const LEGAL_RULE_FILTER_PREPARED_WITH_ASSESSMENT_RULES =
  "PREPARED_WITH_ASSESSMENT_RULES";
export const LEGAL_RULE_COMPARE_NONE = "NONE";

// UI-local workflow modes: the Admin either prepares rules or activates prepared results.
export const LEGAL_RULE_WORKFLOW_MODES = {
  PREPARE: "PREPARE",
  ACTIVATE: "ACTIVATE",
} as const;

// Message keys per mode. Short visible labels stay compact; the long names are kept for assistive technology.
export const LEGAL_RULE_WORKFLOW_MODE_CONFIG = {
  [LEGAL_RULE_WORKFLOW_MODES.PREPARE]: {
    heading: "catalogPreparationHeading",
    clear: "clearCatalogRules",
    submit: "catalogPrepareAction",
    submitLabel: "prepareCatalogSelection",
    variant: "default",
  },
  [LEGAL_RULE_WORKFLOW_MODES.ACTIVATE]: {
    heading: "catalogActivationHeading",
    clear: "clearCatalogPreparedRules",
    submit: "catalogActivateAction",
    submitLabel: "activateCatalogSelection",
    variant: "destructive",
  },
} as const;

// Keep common abbreviations intact when normalizing an all-uppercase instrument title.
export const LEGAL_DOCUMENT_TITLE_ABBREVIATIONS: ReadonlySet<string> = new Set([
  "AI", "BKHCN", "CP", "NĐ", "NQ", "QĐ", "QH", "TT", "TTG", "UBND", "VBHN",
]);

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
