import { z } from "zod";
import { usageAnalyticsSummarySchema } from "./usage-analytics.ts";
export const USAGE_ALERT_SETTINGS_ID = "BILLING_USAGE_ALERT_SETTINGS";
export const USAGE_ALERT_KINDS = {
  tokens: "TOKENS",
  credits: "CREDITS",
  errors: "ERRORS",
} as const;
// Zero disables a threshold; these settings never authorize runtime throttling or model fallback.
export const usageAlertSettingsSchema = z
  .object({
    version: z.number().int().nonnegative(),
    enabled: z.boolean(),
    dailyTokenLimit: z.string().regex(/^\d{1,40}$/),
    dailyCreditLimit: z.string().regex(/^\d{1,30}(\.\d{1,6})?$/),
    warningPercent: z.number().int().min(1).max(100),
    errorRateLimit: z.number().min(0).max(100),
    minimumRequests: z.number().int().min(1).max(1000000),
  })
  .strict();
export type UsageAlertSettings = z.infer<typeof usageAlertSettingsSchema>;
export const DEFAULT_USAGE_ALERT_SETTINGS: UsageAlertSettings = {
  version: 0,
  enabled: false,
  dailyTokenLimit: "0",
  dailyCreditLimit: "0",
  warningPercent: 80,
  errorRateLimit: 10,
  minimumRequests: 20,
};
export const usageAlertOverviewSchema = z.object({
  settings: usageAlertSettingsSchema,
  today: usageAnalyticsSummarySchema,
  from: z.iso.datetime(),
  to: z.iso.datetime(),
});
