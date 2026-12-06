import { z } from "zod";
import { MODEL_USAGE_DEBIT_MODES } from "./usage-settlement.ts";

// Admin supplies only provider evidence; model, wallet, price and debit authority remain server-owned.
export const RECONCILIATION_SETTLEMENT_TOKEN_FIELDS = ["inputTokens", "outputTokens", "totalTokens", "cachedInputTokens", "cacheWriteTokens", "cacheWrite5mTokens", "cacheWrite1hTokens", "reasoningTokens"] as const;
const tokens = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const usageShape = {
  inputTokens: tokens,
  outputTokens: tokens,
  totalTokens: tokens.optional(),
  cachedInputTokens: tokens.optional(),
  cacheWriteTokens: tokens.optional(),
  cacheWrite5mTokens: tokens.optional(),
  cacheWrite1hTokens: tokens.optional(),
  reasoningTokens: tokens.optional(),
  providerResponseId: z.string().trim().min(1).max(200),
  auditRationale: z.string().trim().min(10).max(1000),
};
/**
 * Business purpose: Reject contradictory manual provider evidence before preview or financial settlement.
 * Business rules:
 * - Counts are nonnegative safe integers; a supplied total cannot be smaller than input plus output; TTL writes cannot exceed a supplied aggregate.
 * Execution flow: 1. Check total consistency. 2. Check aggregate write consistency.
 * Failure cases:
 * - Add field validation issues; no guessed bucket or charge is created.
 * Side effects:
 * - Pure validation without persistence or external calls.
 */
function validateUsage(value: z.infer<z.ZodObject<typeof usageShape>>, ctx: z.RefinementCtx) {
  // Optional buckets remain absent unless the Admin has evidence; zero is an explicit reported value.
  if (value.totalTokens !== undefined && value.totalTokens < value.inputTokens + value.outputTokens) ctx.addIssue({code:"custom",path:["totalTokens"],message:"Invalid total"});
  if (value.cacheWriteTokens !== undefined && (value.cacheWrite5mTokens ?? 0) + (value.cacheWrite1hTokens ?? 0) > value.cacheWriteTokens) ctx.addIssue({code:"custom",path:["cacheWriteTokens"],message:"Invalid aggregate"});
}
export const reconciliationSettlementUsageSchema = z.strictObject(usageShape).superRefine(validateUsage);
export const reconciliationSettlementConfirmSchema = z.strictObject({...usageShape,previewToken:z.string().regex(/^[a-f0-9]{64}$/)}).superRefine(validateUsage);
export type ReconciliationSettlementUsage = z.infer<typeof reconciliationSettlementUsageSchema>;
export type ReconciliationSettlementConfirm = z.infer<typeof reconciliationSettlementConfirmSchema>;
export const reconciliationSettlementPreviewSchema = z.object({
  caseId:z.string(), invocationId:z.string(), previewToken:z.string(),
  calculatedMicrocredits:z.string().regex(/^\d+$/), debitedMicrocredits:z.string().regex(/^\d+$/),
  debitMode:z.nativeEnum(MODEL_USAGE_DEBIT_MODES), tariffSnapshotId:z.string().nullable(),
  walletBalanceMicrocredits:z.string().regex(/^-?\d+$/).nullable(), walletAfterMicrocredits:z.string().regex(/^-?\d+$/).nullable(),
});
export type ReconciliationSettlementPreview = z.infer<typeof reconciliationSettlementPreviewSchema>;
