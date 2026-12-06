import {
  USAGE_TOKEN_FIELDS,
  MODEL_USAGE_OPERATIONAL_WARNINGS,
  USAGE_INFERRED_FEATURES,
  USAGE_OPERATION_TYPES,
  USAGE_ANALYTICS_DIMENSIONS,
} from "@lcsp/contracts/billing";
export const USAGE_FILTER_FIELDS = [
  "from",
  "to",
  "provider",
  "model",
  "agentRole",
  "assessmentId",
  "userEmail",
  // Domain scope keeps presentation cohorts separate without removing historical charges.
  "userEmailDomain",
  "operationType",
  "minDurationMs",
  "maxDurationMs",
] as const;
export const USAGE_SUMMARY_FIELDS = [
  "calls",
  "successfulResponses",
  "failedAttempts",
  "unresolvedAttempts",
] as const;
// Primary totals stay separate from the full accounting bucket inventory shown on demand.
export const USAGE_PRIMARY_TOKEN_FIELDS = [
  "totalTokens",
  "inputTokensIncludingCache",
  "cachedInputTokens",
  "outputTokens",
] as const;
export { USAGE_TOKEN_FIELDS, USAGE_ANALYTICS_DIMENSIONS };
export const DEFAULT_USAGE_FILTERS = {
  from: "",
  to: "",
  provider: "",
  model: "",
  agentRole: "",
  assessmentId: "",
  userEmail: "",
  userEmailDomain: "",
  attemptStatus: "",
  operationType: "",
  minDurationMs: "",
  maxDurationMs: "",
} as const;

// Keep model and execution context together; total tokens expose expensive attempts without opening every row.
export const USAGE_INVOCATION_COLUMNS = [
  "occurredAt", "context", "model", "agentRole", "status", "totalTokens", "creditsUsed", "durationMs",
] as const;
// Removing the action column reserves space for readable numeric headers; the whole row opens inspection.
export const USAGE_HISTORY_COLUMN_WIDTHS = [14, 16, 14, 13, 11, 8, 13, 11] as const;
export const USAGE_INVOCATION_DETAILS = [
  "invocationId",
  "runId",
  "assessmentId",
] as const;
export const USAGE_BREAKDOWN_COLUMNS = [
  "group",
  "calls",
  "totalTokens",
  "knownSubtotal",
  "incompleteCostInvocations",
] as const;
// The operational dialog omits provider-specific cache TTL variants unless investigating raw telemetry.
export const USAGE_DETAIL_TOKEN_FIELDS = [
  "inputTokensIncludingCache",
  "cachedInputTokens",
  "cacheWriteTokens",
  "outputTokens",
  "reasoningTokens",
  "totalTokens",
] as const;

// Three operator tasks keep overview, analysis and history distinct; full user rankings live in analysis.
export const USAGE_DASHBOARD_TABS = {
  overview: "OVERVIEW",
  models: "MODELS",
  history: "HISTORY",
} as const;
export const USAGE_CHART_METRICS = {
  tokens: "TOKENS",
  credits: "CREDITS",
} as const;
export const USAGE_PERIODS = [1, 7, 30, 365] as const;

export const USAGE_TIME_GRAINS = { auto: "AUTO", month: "MONTH" } as const;
// Agent and feature are separate observed dimensions, never inferred from model assignments.
export const USAGE_MODEL_GROUPS = [
  USAGE_ANALYTICS_DIMENSIONS.USER,
  USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE,
  USAGE_ANALYTICS_DIMENSIONS.MODEL,
  USAGE_ANALYTICS_DIMENSIONS.PROVIDER,
  USAGE_ANALYTICS_DIMENSIONS.FEATURE,
] as const;
export const USAGE_ALERT_FIELDS = [
  "dailyTokenLimit",
  "dailyCreditLimit",
  "warningPercent",
  "errorRateLimit",
  "minimumRequests",
] as const;

// Display mappings do not change stored operation identities or infer a priced workflow.
export const USAGE_FEATURE_LABEL_KEYS: Readonly<Record<string, string>> = {
  [USAGE_INFERRED_FEATURES.assessment]: "featureAssessment",
  [USAGE_INFERRED_FEATURES.preparation]: "featurePreparation",
  [USAGE_OPERATION_TYPES.summarization]: "featureSummary",
  [USAGE_OPERATION_TYPES.responseTransform]: "featureTransform",
  [USAGE_OPERATION_TYPES.synthesis]: "featureSynthesis",
  [USAGE_OPERATION_TYPES.sourceReader]: "featureSourceReader",
  [USAGE_OPERATION_TYPES.agentModel]: "featureAgent",
  [USAGE_OPERATION_TYPES.unknown]: "UNKNOWN",
};

// Teal, mint and blue mirror the requested reference; dark labels carry contrast independently of slice colors.
export const USAGE_DONUT_COLORS = [
  "#26baa9", "#98dfb9", "#86bddc", "#99d9dc", "#b9c9e4",
  "color-mix(in oklab, var(--chart-1) 65%, var(--background))",
  "color-mix(in oklab, var(--chart-2) 65%, var(--background))",
  "color-mix(in oklab, var(--chart-5) 65%, var(--background))",
] as const;

// Group filters by the operator's task; latency remains optional rather than crowding the primary scope.
export const USAGE_FILTER_GROUPS = [
  { label: "filterPeriod", fields: ["from", "to"] },
  { label: "filterScope", fields: ["userEmail", "userEmailDomain", "assessmentId"] },
  { label: "filterExecution", fields: ["provider", "model", "attemptStatus", "agentRole", "operationType"] },
] as const;
export const USAGE_LATENCY_FILTER_FIELDS = ["minDurationMs", "maxDurationMs"] as const;

// Native selects mirror the Input primitive's shape and focus treatment, with one responsive height for every filter control.
export const USAGE_FILTER_CONTROL_CLASS_NAME = "h-11 w-full min-w-0 rounded-lg border border-input bg-transparent px-3 py-1 text-base text-foreground transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 sm:h-10 md:text-sm dark:bg-input/30";

// Operational observations remain separate from failures and actionable financial reconciliation.
export const USAGE_OPERATIONAL_WARNING_LABELS = {
  [MODEL_USAGE_OPERATIONAL_WARNINGS.costAboveEstimate]: "costAboveEstimate",
  [MODEL_USAGE_OPERATIONAL_WARNINGS.outputLimitReached]: "outputLimitReached",
} as const;
