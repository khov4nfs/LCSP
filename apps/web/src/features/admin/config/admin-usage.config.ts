import {
  USAGE_TOKEN_FIELDS,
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
  attemptStatus: "",
  operationType: "",
  minDurationMs: "",
  maxDurationMs: "",
} as const;

export const USAGE_INVOCATION_COLUMNS = [
  "occurredAt",
  "model",
  "status",
  "userEmail",
  "durationMs",
  "inputTokensIncludingCache",
  "cachedInputTokens",
  "outputTokens",
  "creditsUsed",
  "details",
] as const;
export const USAGE_INVOCATION_DETAILS = [
  "invocationId",
  "runId",
  "assessmentId",
  "agentRole",
  "provider",
  "model",
  "failureClass",
  "operationType",
  "durationMs",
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

// A shared tab/metric source keeps navigation and chart controls consistent.
export const USAGE_DASHBOARD_TABS = {
  overview: "OVERVIEW",
  users: "USERS",
  models: "MODELS",
  history: "HISTORY",
} as const;
export const USAGE_CHART_METRICS = {
  tokens: "TOKENS",
  credits: "CREDITS",
} as const;
export const USAGE_PERIODS = [1, 7, 30] as const;

export const USAGE_TIME_GRAINS = { auto: "AUTO", month: "MONTH" } as const;
// Agent and feature are separate observed dimensions, never inferred from model assignments.
export const USAGE_MODEL_GROUPS = [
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
