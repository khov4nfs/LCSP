import { OUTBOX_STATUSES } from "@lcsp/contracts/outbox";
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
// Optional TTL overrides are explicit controls; the default write price otherwise covers every write bucket.
export const AI_CACHE_TTL_PRICE_FIELDS = [
  { name: "cacheWrite5m", label: "cacheWrite5m" },
  { name: "cacheWrite1h", label: "cacheWrite1h" },
] as const;
export const AI_FIELD_LABEL_KEYS = {
  name: "name",
  id: "id",
  baseUrl: "baseUrl",
  apiKey: "apiKey",
  model: "model",
  context: "context",
  output: "output",
  // Keep the optional threshold on the same model as its token limits.
  compactionTriggerTokens: "compactionTriggerTokens",
} as const;

// Routing tabs share one RHF form; monitoring has its own validated settings save in the dedicated tab.
export const AI_SETTINGS_TABS = {
  connections: "CONNECTIONS",
  models: "MODELS",
  pricing: "PRICING",
  roles: "ROLES",
  monitoring: "MONITORING",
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

// Keep comparison bucket identities aligned with the existing exact-rate contract.
export const AI_PRICE_COMPARISON_FIELDS = [
  { name: "input", label: "inputPrice", rate: "inputMicrocreditsPerMillion" },
  {
    name: "output",
    label: "outputPrice",
    rate: "outputMicrocreditsPerMillion",
  },
  {
    name: "cache",
    label: "cachePrice",
    rate: "cachedInputMicrocreditsPerMillion",
    policy: "cachedInputPolicy",
  },
  {
    name: "cacheWrite",
    label: "cacheWritePrice",
    rate: "cacheWriteMicrocreditsPerMillion",
    policy: "cacheWritePolicy",
  },
  {
    name: "cacheWrite5m",
    label: "cacheWrite5m",
    rate: "cacheWrite5mMicrocreditsPerMillion",
    policy: "cacheWritePolicy",
  },
  {
    name: "cacheWrite1h",
    label: "cacheWrite1h",
    rate: "cacheWrite1hMicrocreditsPerMillion",
    policy: "cacheWritePolicy",
  },
  {
    name: "reasoning",
    label: "reasoningPrice",
    rate: "reasoningMicrocreditsPerMillion",
    policy: "reasoningPolicy",
  },
] as const;

// Delivery labels distinguish queue acceptance from actual SMTP acknowledgement without exposing provider diagnostics.
export const AI_ALERT_DELIVERY_LABELS = {
  [OUTBOX_STATUSES.pending]: "pages.admin.aiConfiguration.alertQueued",
  [OUTBOX_STATUSES.ownedPending]: "pages.admin.aiConfiguration.alertQueued",
  [OUTBOX_STATUSES.published]: "pages.admin.aiConfiguration.alertSent",
  [OUTBOX_STATUSES.failed]: "pages.admin.aiConfiguration.alertRetry",
  [OUTBOX_STATUSES.dlq]: "pages.admin.aiConfiguration.alertFailed",
  [OUTBOX_STATUSES.cancelled]: "pages.admin.aiConfiguration.alertCancelled",
} as const;
