import { z } from "zod";
import { MODEL_USAGE_OPERATIONAL_WARNINGS } from "./operational-warnings.ts";

export const MODEL_ATTEMPT_STATUSES = {
  STARTED: "STARTED",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
  OUTCOME_UNKNOWN: "OUTCOME_UNKNOWN",
} as const;
export type ModelAttemptStatus =
  (typeof MODEL_ATTEMPT_STATUSES)[keyof typeof MODEL_ATTEMPT_STATUSES];

// Historical enrichment is reported with provenance and never rewrites billing receipts.
export const USAGE_METADATA_SOURCES = { recorded: "RECORDED", runtime: "RUNTIME_EVENT", inferred: "CONTEXT_INFERRED", unknown: "UNKNOWN" } as const;
export const USAGE_OPERATION_TYPES = { agentModel: "AGENT_MODEL", unknown: "UNKNOWN", summarization: "SUMMARIZATION", responseTransform: "RESPONSE_TRANSFORM", synthesis: "SYNTHESIS", sourceReader: "SOURCE_READER" } as const;
export const USAGE_INFERRED_FEATURES = { assessment: "ASSESSMENT", preparation: "RULE_SET_PREPARATION" } as const;
export const REFERENCE_COST_STATUSES = {
  COMPLETE: "COMPLETE",
  PARTIAL: "PARTIAL",
  UNPRICED: "UNPRICED",
  UNKNOWN: "UNKNOWN",
} as const;
export const USAGE_ANALYTICS_DIMENSIONS = {
  PROVIDER: "PROVIDER",
  MODEL: "MODEL",
  AGENT_ROLE: "AGENT_ROLE",
  WORKFLOW: "WORKFLOW",
  FEATURE: "FEATURE",
  ASSESSMENT: "ASSESSMENT",
  MONTH: "MONTH",
  DAY: "DAY",
  HOUR: "HOUR",
  USER: "USER",
  STATUS: "STATUS",
} as const;
export const REFERENCE_COST_BASIS = "OFFICIAL_MODEL_PRICING";
export const REFERENCE_COST_CURRENCY = "USD";
export const REFERENCE_PRICE_SCOPE = "STANDARD_TOKEN_CONSUMPTION";
export const USAGE_TOKEN_FIELDS = [
  "inputTokens",
  "inputTokensIncludingCache",
  "cachedInputTokens",
  "cacheWriteTokens",
  "cacheWrite5mTokens",
  "cacheWrite1hTokens",
  "outputTokens",
  "visibleOutputTokens",
  "reasoningTokens",
  "totalTokens",
] as const;
export type UsageTokenField = (typeof USAGE_TOKEN_FIELDS)[number];

const text = z.string().trim().min(1).max(200);
const count = z.string().regex(/^\d+$/);
export const adminUsageQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    provider: text.optional(),
    model: text.optional(),
    agentRole: text.optional(),
    assessmentId: text.optional(),
    runId: text.optional(),
    userId: text.optional(),
    // Admin search accepts normalized email; authenticated Customer owner scope remains a separate AND condition.
    userEmail: z.string().trim().toLowerCase().pipe(z.email().max(254)).optional(),
    // Exact domains select account cohorts without wildcard matching or weakening owner scope.
    userEmailDomain: z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/).optional(),
    attemptStatus: z.enum(MODEL_ATTEMPT_STATUSES).optional(),
    operationType: text.optional(),
    minDurationMs: z.coerce.number().int().nonnegative().optional(),
    maxDurationMs: z.coerce.number().int().nonnegative().optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    // Keep the operational usage log readable on initial load and after applying filters.
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine((x, ctx) => {
    const to = x.to ? Date.parse(x.to) : Date.now();
    const from = x.from ? Date.parse(x.from) : to - 30 * 86400000;
    // Annual usage views need a bounded year-long window, including leap years.
    if ((x.minDurationMs !== undefined && x.maxDurationMs !== undefined && x.minDurationMs > x.maxDurationMs) || from > to || to - from > 366 * 86400000)
      ctx.addIssue({
        code: "custom",
        message: "Usage period must be ordered and at most 366 days",
      });
  });
export type AdminUsageQuery = z.infer<typeof adminUsageQuerySchema>;

export const referenceCostSnapshotSchema = z.object({
  basis: z.literal(REFERENCE_COST_BASIS),
  currency: z.literal(REFERENCE_COST_CURRENCY),
  scope: z.literal(REFERENCE_PRICE_SCOPE),
  status: z.enum(REFERENCE_COST_STATUSES),
  priceVersionId: z.string().nullable(),
  developer: z.string().nullable(),
  canonicalModel: z.string().nullable(),
  sourceUrl: z.url().nullable(),
  evidenceSha256: z.string().nullable(),
  knownCostAttodollars: count,
  knownCostUsd: z.string(),
  estimatedCostUsd: z.string().nullable(),
  missingCategories: z.array(z.string()),
  ratesPerMillion: z.record(z.string(), z.string().nullable()).nullable(),
});
export type ReferenceCostSnapshot = z.infer<typeof referenceCostSnapshotSchema>;
const metric = z.object({
  known: count,
  unknownInvocations: z.number().int().nonnegative(),
});
export const usageAnalyticsSummarySchema = z.object({
  inferredFeatureInvocations: z.number().int().nonnegative().optional(),
  recoveredLatencyInvocations: z.number().int().nonnegative().optional(),
  averageDurationMs: z.number().nonnegative().nullable().optional(),
  p95DurationMs: z.number().nonnegative().nullable().optional(),
  // Financial aggregates remain separate from official-price estimates and expose missing settlements explicitly.
  debitedMicrocredits: count.optional(),
  missingSettlementInvocations: z.number().int().nonnegative().optional(),
  calls: z.number().int().nonnegative(),
  successfulResponses: z.number().int().nonnegative(),
  failedAttempts: z.number().int().nonnegative(),
  unresolvedAttempts: z.number().int().nonnegative(),
  usageUnknownInvocations: z.number().int().nonnegative(),
  unpricedInvocations: z.number().int().nonnegative(),
  incompleteCostInvocations: z.number().int().nonnegative(),
  tokens: z.record(z.enum(USAGE_TOKEN_FIELDS), metric),
  knownEstimatedCostUsd: z.string(),
  estimatedCostUsd: z.string().nullable(),
});
export type UsageAnalyticsSummary = z.infer<typeof usageAnalyticsSummarySchema>;
export const adminUsageInvocationSchema = z.object({
  // Operational notices are independent from attempt status and from financial reconciliation.
  operationalWarnings: z.array(z.nativeEnum(MODEL_USAGE_OPERATIONAL_WARNINGS)).optional(),
  expectedCostMicrocredits: count.nullable().optional(),
  calculatedMicrocredits: count.nullable().optional(),
  outputTokenLimit: z.number().int().positive().nullable().optional(),
  durationSource: z.enum(USAGE_METADATA_SOURCES).optional(),
  operationTypeSource: z.enum(USAGE_METADATA_SOURCES).optional(),
  userId: z.string().nullable().optional(),
  userLabel: z.string().nullable().optional(),
  userEmail: z.string().nullable().optional(),
  assessmentName: z.string().nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  operationType: z.string().nullable().optional(),
  // Preserve the settled debit already emitted by the reader; absent settlement is never displayed as zero.
  debitedMicrocredits: count.nullable().optional(),
  id: z.string(),
  invocationId: z.string(),
  runId: z.string().nullable(),
  assessmentId: z.string().nullable(),
  agentRole: z.string(),
  provider: z.string(),
  model: z.string(),
  attemptStatus: z.enum(MODEL_ATTEMPT_STATUSES).nullable(),
  failureClass: z.string().nullable(),
  tokens: z.record(z.enum(USAGE_TOKEN_FIELDS), count.nullable()),
  referenceCost: referenceCostSnapshotSchema.nullable(),
  occurredAt: z.iso.datetime(),
});
export const adminUsageAnalyticsSchema = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  summary: usageAnalyticsSummarySchema,
  breakdowns: z.array(
    z.object({
      dimension: z.enum(USAGE_ANALYTICS_DIMENSIONS),
      key: z.string(),
      label: z.string().nullable().optional(),
      // Keep the recorded account name separate from the email-backed filter label.
      displayName: z.string().nullable().optional(),
      summary: usageAnalyticsSummarySchema,
    }),
  ),
  items: z.array(adminUsageInvocationSchema),
  page: z.number(),
  pageSize: z.number(),
  totalCount: z.number(),
});
export type AdminUsageAnalytics = z.infer<typeof adminUsageAnalyticsSchema>;
