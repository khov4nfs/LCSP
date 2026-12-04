// These defaults mirror the existing route's token settings; they are editable model settings, not new run budgets.
export const NEW_AI_MODEL_OPTIONS = {
  contextWindowTokens: 1000000,
  maxOutputTokens: 65536,
  streaming: true,
};
export const AI_PRICE_FIELDS = [
  { name: "input", label: "inputPrice" },
  { name: "output", label: "outputPrice" },
  { name: "cache", label: "cachePrice" },
  { name: "cacheWrite", label: "cacheWritePrice" },
  { name: "reasoning", label: "reasoningPrice" },
] as const;
export const AI_FIELD_LABEL_KEYS = {
  name: "name",
  id: "id",
  baseUrl: "baseUrl",
  apiKey: "apiKey",
  model: "model",
  context: "context",
  output: "output",
} as const;

// Task navigation is UI-only; all tabs share one RHF form and one versioned server save.
export const AI_SETTINGS_TABS = {
  connections: "CONNECTIONS",
  models: "MODELS",
  roles: "ROLES",
} as const;
export const AI_SETTINGS_CONTROL_CLASS =
  "h-11 w-full min-w-0 rounded-md border border-muted-foreground bg-background px-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-10 sm:text-sm";
export const AI_ROLE_LABEL_KEYS = {
  default: "pages.admin.aiConfiguration.defaultRole",
  root: "pages.admin.aiConfiguration.settingsUi.roleLabels.root",
  "assessment-root":
    "pages.admin.aiConfiguration.settingsUi.roleLabels.assessmentRoot",
  "repository-researcher":
    "pages.admin.aiConfiguration.settingsUi.roleLabels.repositoryResearcher",
  "rule-set-preparation":
    "pages.admin.aiConfiguration.settingsUi.roleLabels.ruleSetPreparation",
  "response-transform":
    "pages.admin.aiConfiguration.settingsUi.roleLabels.responseTransform",
  "claim-author":
    "pages.admin.aiConfiguration.settingsUi.roleLabels.claimAuthor",
} as const;

// Bound list height independently from how many routes are configured.
export const AI_SETTINGS_PAGE_SIZE = 10;
export const AI_SETTINGS_FORM_ID = "admin-ai-settings-form";
