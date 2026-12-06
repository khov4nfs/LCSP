import { z } from "zod";

// These lower-case field names and provider values belong only to the external wire boundary.
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const timestamp = z.number().int().min(-1).max(253402300799);
export const teamSocloModelsSchema = z.object({
  success: z.boolean(),
  data: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        owned_by: z.string().max(200).nullable().optional(),
        supported_endpoint_types: z
          .array(z.string().max(50))
          .max(20)
          .optional(),
      }),
    )
    .max(1000),
});
export const teamSocloAccountSchema = z.object({
  found: z.boolean(),
  state: z.string().max(50).nullable().optional(),
  tier: z.string().max(100).nullable().optional(),
  unlimited: z.boolean().nullable().optional(),
  expired_time: timestamp.nullable().optional(),
  rpm: count.nullable().optional(),
  tokens_total: count.nullable().optional(),
  tokens_used: count.nullable().optional(),
  tokens_left: count.nullable().optional(),
});
export const teamSocloHistorySchema = z.object({
  found: z.boolean(),
  page: z.number().int().positive(),
  logs_total: count.nullable().optional(),
  logs: z
    .array(
      z.object({
        request_id: z.string().max(200).nullable().optional(),
        model: z.string().max(200).nullable().optional(),
        time: timestamp.nullable().optional(),
        input: count.nullable().optional(),
        cache: count.nullable().optional(),
        cache_write: count.nullable().optional(),
        output: count.nullable().optional(),
        ms: count.nullable().optional(),
        quota: count.nullable().optional(),
        ok: z.boolean().nullable().optional(),
      }),
    )
    .max(100),
});
