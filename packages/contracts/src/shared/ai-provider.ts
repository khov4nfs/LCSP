import { OUTBOX_STATUSES } from "../outbox/outbox-message.types.ts";
import { AI_PROVIDER_TYPES } from "./ai-provider-types.ts";
import { z } from "zod";
import { AI_PROTOCOLS, AI_REASONING_EFFORTS } from "./ai-configuration.ts";

export { AI_PROVIDER_TYPES, type AiProviderType } from "./ai-provider-types.ts";
export const AI_PROVIDER_ACCOUNT_STATES = {
  active: "ACTIVE",
  expired: "EXPIRED",
  inactive: "INACTIVE",
  notFound: "NOT_FOUND",
  unknown: "UNKNOWN",
} as const;
export const AI_PROVIDER_REQUEST_STATES = {
  succeeded: "SUCCEEDED",
  failed: "FAILED",
  unknown: "UNKNOWN",
} as const;
export const AI_PROVIDER_QUOTA_UNITS = {
  providerTokenCredits: "PROVIDER_TOKEN_CREDITS",
  tokens: "TOKENS",
  requests: "REQUESTS",
  // Why: Providers like DeepSeek report prepaid account balances in fiat currency (USD/CNY) rather than token credits.
  // How: Declare canonical SCREAMING_SNAKE_CASE currency units so API/UI format balances without guessing a monetary rate.
  // Invariants: Provider balances remain external vendor metadata and never mutate LCSP customer wallets.
  currencyUsd: "CURRENCY_USD",
  currencyCny: "CURRENCY_CNY",
} as const;
export const AI_PROVIDER_ERROR_CODES = {
  unsupported: "AI_PROVIDER_UNSUPPORTED",
  invalidConnection: "AI_PROVIDER_INVALID_CONNECTION",
  authenticationFailed: "AI_PROVIDER_AUTHENTICATION_FAILED",
  rateLimited: "AI_PROVIDER_RATE_LIMITED",
  unavailable: "AI_PROVIDER_UNAVAILABLE",
  timeout: "AI_PROVIDER_TIMEOUT",
  invalidResponse: "AI_PROVIDER_INVALID_RESPONSE",
} as const;
export type AiProviderErrorCode =
  (typeof AI_PROVIDER_ERROR_CODES)[keyof typeof AI_PROVIDER_ERROR_CODES];
// Counts stay decimal strings across API/DB boundaries; absent evidence is null, never fabricated zero.
const count = z.string().regex(/^\d+$/).max(32);
// Why: Currency-based provider balance APIs (such as DeepSeek /user/balance) return fixed-decimal strings like "14.52".
// How: Allow up to 6 fractional digits on account quota amounts while keeping integer token/request counts strictly integral.
// Invariants: Rejects negative/NaN/exponential strings so UI formatting and monitoring never crash on malformed payloads.
const quotaAmount = z.string().regex(/^\d+(?:\.\d{1,6})?$/).max(32);
export const aiProviderCapabilitiesSchema = z.strictObject({
  listModels: z.boolean(),
  checkAccount: z.boolean(),
  listRequests: z.boolean(),
});
export const aiProviderModelListSchema = z.strictObject({
  checkedAt: z.iso.datetime(),
  models: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(200),
        owner: z.string().max(200).nullable(),
        // Metadata comes from provider discovery, never from display-name guesses or pricing.
        name: z.string().min(1).max(100).optional(),
        contextWindowTokens: z
          .number()
          .int()
          .positive()
          .max(2147483647)
          .optional(),
        maxOutputTokens: z.number().int().positive().max(2147483647).optional(),
        effortLevels: z
          .array(z.enum(AI_REASONING_EFFORTS))
          .min(1)
          .max(4)
          .optional(),
        protocols: z.array(z.enum(AI_PROTOCOLS)),
      }),
    )
    .max(1000),
});
export const aiProviderAccountSchema = z.strictObject({
  checkedAt: z.iso.datetime(),
  state: z.enum(AI_PROVIDER_ACCOUNT_STATES),
  tier: z.string().max(100).nullable(),
  expiresAt: z.iso.datetime().nullable(),
  unlimited: z.boolean().nullable(),
  requestsPerMinute: z.number().int().nonnegative().nullable(),
  quota: z
    .strictObject({
      unit: z.enum(AI_PROVIDER_QUOTA_UNITS),
      total: quotaAmount.nullable(),
      used: quotaAmount.nullable(),
      remaining: quotaAmount.nullable(),
      usedPercent: z.number().finite().nonnegative().nullable(),
    })
    .nullable(),
});
export const aiProviderRequestPageSchema = z.strictObject({
  checkedAt: z.iso.datetime(),
  page: z.number().int().positive(),
  total: z.number().int().nonnegative().nullable(),
  requests: z
    .array(
      z.strictObject({
        requestId: z.string().max(200).nullable(),
        model: z.string().max(200).nullable(),
        occurredAt: z.iso.datetime().nullable(),
        inputTokens: count.nullable(),
        cachedInputTokens: count.nullable(),
        cacheWriteTokens: count.nullable(),
        outputTokens: count.nullable(),
        durationMs: z.number().int().nonnegative().nullable(),
        state: z.enum(AI_PROVIDER_REQUEST_STATES),
        // Provider quota is an opaque accounting unit, not an LCSP charge or a raw token total.
        providerQuotaUnits: count.nullable(),
      }),
    )
    .max(100),
});
export type AiProviderCapabilities = z.infer<
  typeof aiProviderCapabilitiesSchema
>;
export type AiProviderModelList = z.infer<typeof aiProviderModelListSchema>;
export type AiProviderAccount = z.infer<typeof aiProviderAccountSchema>;
export type AiProviderRequestPage = z.infer<typeof aiProviderRequestPageSchema>;

// Draft discovery breaks the first-connection bootstrap dependency without persisting credentials.
export const aiProviderDiscoverySchema = z.strictObject({
  id: z.string().min(1).max(100),
  providerType: z.enum(AI_PROVIDER_TYPES),
  baseUrl: z.url(),
  apiKey: z.string().min(1).max(4096).optional(),
});
export type AiProviderDiscovery = z.infer<typeof aiProviderDiscoverySchema>;

// A dedicated local event is never published to RabbitMQ or interpreted as a model debit.
export const AI_PROVIDER_EVENTS = {
  quotaAlert: "AI_PROVIDER_QUOTA_ALERT",
} as const;
export const AI_PROVIDER_MONITORING_ID = "AI_PROVIDER_MONITORING";
export const aiProviderMonitoringSettingsSchema = z
  .strictObject({
    enabled: z.boolean(),
    emailEnabled: z.boolean(),
    thresholdPercent: z.number().int().min(1).max(100),
    recipient: z.union([z.email().max(254), z.literal("")]),
  })
  .refine((value) => !value.emailEnabled || !!value.recipient, {
    message: "Email recipient is required",
    path: ["recipient"],
  });
export const aiProviderMonitoringWriteSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  settings: aiProviderMonitoringSettingsSchema,
});
export const aiProviderMonitoringViewSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  settings: aiProviderMonitoringSettingsSchema,
  lastCheckedAt: z.iso.datetime().nullable(),
  lastSuccessfulAt: z.iso.datetime().nullable(),
  lastError: z.enum(AI_PROVIDER_ERROR_CODES).nullable(),
  account: aiProviderAccountSchema.nullable(),
  nextCheckAt: z.iso.datetime().nullable(),
  alertQueuedAt: z.iso.datetime().nullable(),
  alertDelivery: z
    .strictObject({
      status: z.enum(OUTBOX_STATUSES),
      attempts: z.number().int().nonnegative(),
      sentAt: z.iso.datetime().nullable(),
      nextAttemptAt: z.iso.datetime().nullable(),
    })
    .nullable()
    .optional(),
});
export type AiProviderMonitoringSettings = z.infer<
  typeof aiProviderMonitoringSettingsSchema
>;
export type AiProviderMonitoringWrite = z.infer<
  typeof aiProviderMonitoringWriteSchema
>;
export type AiProviderMonitoringView = z.infer<
  typeof aiProviderMonitoringViewSchema
>;

export const AI_PROVIDER_EVIDENCE_STATES = {
  verified: "VERIFIED",
  manualReview: "MANUAL_REVIEW_REQUIRED",
} as const;
export const AI_PROVIDER_AUDIT_EVENTS = {
  evidenceRecorded: "AI_PROVIDER_EVIDENCE_RECORDED",
} as const;
export const aiProviderHistoryRequestSchema = z.strictObject({
  caseId: z.string().min(1).max(200),
  page: z.number().int().min(1).max(1_000_000),
});
export const aiProviderEvidenceRequestSchema =
  aiProviderHistoryRequestSchema.extend({
    requestId: z.string().min(1).max(200),
  });
export const aiProviderEvidenceSchema = z.strictObject({
  evidenceId: z.string(),
  caseId: z.string(),
  invocationId: z.string(),
  checkedAt: z.iso.datetime(),
  verification: z.enum(AI_PROVIDER_EVIDENCE_STATES),
  request: aiProviderRequestPageSchema.shape.requests.element,
});
export type AiProviderHistoryRequest = z.infer<
  typeof aiProviderHistoryRequestSchema
>;
export type AiProviderEvidenceRequest = z.infer<
  typeof aiProviderEvidenceRequestSchema
>;
export type AiProviderEvidence = z.infer<typeof aiProviderEvidenceSchema>;

// Admin-approved defaults make new supported connections observable without an additional setup step.
export const AI_PROVIDER_MONITORING_DEFAULTS = {
  enabled: true,
  emailEnabled: true,
  thresholdPercent: 80,
  recipient: "minhpnq1807@gmail.com",
} as const;
export const aiProviderTestEmailSchema = z.strictObject({ sent: z.boolean() });
