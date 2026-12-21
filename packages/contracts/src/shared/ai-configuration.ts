import { z } from "zod";
import { AI_PROVIDER_TYPES } from "./ai-provider-types.ts";

// Stable UI/API values are distinct from the existing lower-case SDK provider names.
export const AI_PROTOCOLS = {
  anthropic: "ANTHROPIC",
  openai: "OPENAI",
  google: "GOOGLE_GENAI",
} as const;
export const AI_CONFIGURATION_ID = "SYSTEM_AI";
export const AI_RUNTIME_PROVIDER = {
  ANTHROPIC: "anthropic",
  OPENAI: "openai",
  GOOGLE_GENAI: "google_genai",
} as const;
export const AI_AGENT_ROLES = [
  "default",
  "root",
  "assessment-root",
  "repository-researcher",
  "rule-set-preparation",
  "response-transform",
  "claim-author",
] as const;
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
const endpoint = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
});
export const aiConnectionSchema = z.strictObject({
  id,
  name: z.string().trim().min(1).max(100),
  // Optional metadata preserves old saved connections and does not change SDK routing.
  providerType: z.enum(AI_PROVIDER_TYPES).optional(),
  protocol: z.enum(AI_PROTOCOLS),
  baseUrl: endpoint,
  enabled: z.boolean(),
  apiKey: z.string().trim().min(8).max(8192).optional(),
});
// A draft check accepts only connection identity and credentials; it cannot save models or agent assignments.
export const aiConnectionCheckRequestSchema = aiConnectionSchema
  .pick({
    id: true,
    protocol: true,
    baseUrl: true,
    apiKey: true,
  })
  .strict();
export type AiConnectionCheckRequest = z.infer<
  typeof aiConnectionCheckRequestSchema
>;

// Optional inference controls keep historical models unchanged; wire values are separate from vendor spellings.
export const AI_THINKING_MODES = {
  default: "DEFAULT",
  enabled: "ENABLED",
  disabled: "DISABLED",
} as const;
export const AI_REASONING_EFFORTS = {
  default: "DEFAULT",
  low: "LOW",
  high: "HIGH",
  max: "MAX",
} as const;
export const aiInferenceSettingsSchema = z
  .strictObject({
    thinking: z.enum(AI_THINKING_MODES),
    effort: z.enum(AI_REASONING_EFFORTS),
    // Distinct roles may share a single billable model. Omitted roles inherit its effort.
    roleEfforts: z
      .partialRecord(z.enum(AI_AGENT_ROLES), z.enum(AI_REASONING_EFFORTS))
      .optional(),
  })
  .refine(
    (value) =>
      value.thinking !== AI_THINKING_MODES.disabled ||
      (value.effort === AI_REASONING_EFFORTS.default &&
        !Object.keys(value.roleEfforts ?? {}).length),
    {
      message: "Disabled thinking cannot select an effort",
      path: ["effort"],
    },
  );

export const aiModelSchema = z
  .strictObject({
    id,
    name: z.string().trim().min(1).max(100),
    connectionId: id,
    model: z.string().trim().min(1).max(200),
    enabled: z.boolean(),
    contextWindowTokens: z.number().int().positive().max(2147483647),
    maxOutputTokens: z.number().int().positive().max(2147483647),
    // Optional for existing models. Reserve room for output before starting a new turn.
    compactionTriggerTokens: z.number().int().positive().optional(),
    streaming: z.boolean(),
    inference: aiInferenceSettingsSchema.optional(),
  })
  .refine(
    (model) =>
      model.compactionTriggerTokens === undefined ||
      model.compactionTriggerTokens + model.maxOutputTokens <=
        model.contextWindowTokens,
    {
      path: ["compactionTriggerTokens"],
      message: "Compaction must leave room for the output limit",
    },
  );
export const aiConfigurationWriteSchema = z
  .strictObject({
    version: z.number().int().nonnegative(),
    connections: z.array(aiConnectionSchema).min(1).max(30),
    models: z.array(aiModelSchema).min(1).max(100),
    roles: z.partialRecord(z.enum(AI_AGENT_ROLES), id),
  })
  .superRefine((data, ctx) => {
    // Reject broken references before persistence; disabling a selected model requires choosing its replacement.
    const connections = new Map(data.connections.map((c) => [c.id, c]));
    const models = new Map(data.models.map((m) => [m.id, m]));
    if (
      connections.size !== data.connections.length ||
      models.size !== data.models.length ||
      !data.roles.default
    )
      ctx.addIssue({
        code: "custom",
        message: "Unique ids and a default role are required",
      });
    for (const m of data.models)
      if (!connections.has(m.connectionId))
        ctx.addIssue({
          code: "custom",
          message: "Model connection does not exist",
          path: ["models"],
        });
    // Only the official DeepSeek Anthropic path has verified control translation; no vendor options leak to other providers.
    for (const [index, model] of data.models.entries()) {
      const connection = connections.get(model.connectionId);
      if (
        model.inference &&
        (connection?.providerType !== AI_PROVIDER_TYPES.deepSeek ||
          connection.protocol !== AI_PROTOCOLS.anthropic)
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Inference controls require DeepSeek Anthropic",
          path: ["models", index, "inference"],
        });
      }
      if (connection?.providerType === AI_PROVIDER_TYPES.deepSeek) {
        const url = URL.canParse(connection.baseUrl)
          ? new URL(connection.baseUrl)
          : null;
        if (
          !url ||
          url.origin !== "https://api.deepseek.com" ||
          !["/anthropic", "/anthropic/"].includes(url.pathname) ||
          connection.protocol !== AI_PROTOCOLS.anthropic
        ) {
          ctx.addIssue({
            code: "custom",
            message: "DeepSeek requires the official Anthropic endpoint",
            path: ["connections"],
          });
        }
      }
    }
    for (const [role, modelId] of Object.entries(data.roles)) {
      const model = models.get(modelId);
      if (!model?.enabled || !connections.get(model.connectionId)?.enabled)
        ctx.addIssue({
          code: "custom",
          message: "Role must use an enabled model and connection",
          path: ["roles", role],
        });
    }
    const identities = data.models
      .filter((m) => m.enabled)
      .map((m) => `${connections.get(m.connectionId)?.protocol}:${m.model}`);
    if (new Set(identities).size !== identities.length)
      ctx.addIssue({
        code: "custom",
        message: "Enabled model identities must be unambiguous",
        path: ["models"],
      });
  });
export const aiConfigurationViewSchema = z.strictObject({
  version: z.number().int().nonnegative(),
  connections: z.array(
    aiConnectionSchema
      .omit({ apiKey: true })
      .extend({ hasApiKey: z.boolean() }),
  ),
  models: z.array(aiModelSchema),
  roles: z.record(z.string(), z.string()),
});
export type AiConfigurationWrite = z.infer<typeof aiConfigurationWriteSchema>;
export type AiConfigurationView = z.infer<typeof aiConfigurationViewSchema>;

// Connection checks never run inference or return provider response bodies.
export const aiConnectionCheckSchema = z.strictObject({
  connected: z.boolean(),
  status: z.number().int().nullable(),
});
// Inference diagnostics expose only a validated success flag and timing, never provider content or keys.
export const aiModelProbeRequestSchema = z.strictObject({});
export const aiModelProbeResultSchema = aiConnectionCheckSchema.extend({
  latencyMs: z.number().int().nonnegative(),
});
export type AiModelProbeResult = z.infer<typeof aiModelProbeResultSchema>;
