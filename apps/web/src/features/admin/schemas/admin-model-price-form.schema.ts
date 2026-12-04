import { z } from "zod";
import {
  createModelTariffSnapshotSchema,
  parseDecimalToMicrocredits,
  MODEL_PRICING_SCOPES,
  TOKEN_BUCKET_POLICIES,
} from "@lcsp/contracts/billing";
import {
  AI_RUNTIME_PROVIDER,
  type AiConfigurationView,
} from "@lcsp/contracts/shared";
const credits = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/);
// Form rates are decimal credits per million tokens; conversion is exact and occurs once at the boundary.
export const adminModelPriceFormSchema = z
  .strictObject({
    applyImmediately: z.boolean().optional(),
    modelId: z.string().min(1),
    input: credits,
    output: credits,
    cache: credits.or(z.literal("")),
    cacheWrite: credits.or(z.literal("")),
    reasoning: credits.or(z.literal("")),
    effectiveFrom: z.string(),
    replacesAssignmentId: z.string(),
    auditReason: z.string().trim().min(1).max(500),
    idempotencyKey: z.string().min(1),
  })
  .refine(
    (form) =>
      form.applyImmediately ||
      Number.isFinite(new Date(form.effectiveFrom).getTime()),
    { path: ["effectiveFrom"] },
  );
export type AdminModelPriceFormData = z.infer<typeof adminModelPriceFormSchema>;
/**
 * Business purpose: Convert human-readable credit rates into the canonical immutable-price request.
 * Business rules:
 * - The selected enabled model determines provider identity; only exact integer microcredit conversion is used.
 * Execution flow: 1. Resolve model/connection. 2. Convert decimal rates. 3. Convert local time to ISO. 4. Validate shared request.
 * Failure cases:
 * - Missing model, invalid amount or interval rejects before any financial mutation.
 * Side effects:
 * - Pure transformation; no price or model configuration is persisted here.
 */
export function toAdminModelPriceRequest(
  form: AdminModelPriceFormData,
  view: AiConfigurationView,
) {
  const model = view.models.find((m) => m.id === form.modelId && m.enabled);
  const connection = view.connections.find(
    (c) => c.id === model?.connectionId && c.enabled,
  );
  if (!model || !connection) throw new Error("Invalid configured model");

  return createModelTariffSnapshotSchema.parse({
    scope: MODEL_PRICING_SCOPES.exactModel,
    provider: AI_RUNTIME_PROVIDER[connection.protocol],
    resolvedModel: model.model,
    inputMicrocreditsPerMillion: parseDecimalToMicrocredits(
      form.input,
    ).toString(),
    outputMicrocreditsPerMillion: parseDecimalToMicrocredits(
      form.output,
    ).toString(),
    cachedInputPolicy: form.cache
      ? TOKEN_BUCKET_POLICIES.separateRate
      : TOKEN_BUCKET_POLICIES.unsupported,
    cachedInputMicrocreditsPerMillion: form.cache
      ? parseDecimalToMicrocredits(form.cache).toString()
      : null,
    cacheWritePolicy: form.cacheWrite
      ? TOKEN_BUCKET_POLICIES.separateRate
      : TOKEN_BUCKET_POLICIES.unsupported,
    cacheWriteMicrocreditsPerMillion: form.cacheWrite
      ? parseDecimalToMicrocredits(form.cacheWrite).toString()
      : null,
    reasoningPolicy: form.reasoning
      ? TOKEN_BUCKET_POLICIES.separateRate
      : TOKEN_BUCKET_POLICIES.includedInOutput,
    reasoningMicrocreditsPerMillion: form.reasoning
      ? parseDecimalToMicrocredits(form.reasoning).toString()
      : null,
    applyImmediately: form.applyImmediately,
    effectiveFrom: form.applyImmediately
      ? "1970-01-01T00:00:00.000Z"
      : new Date(form.effectiveFrom).toISOString(),
    replacesAssignmentId: form.replacesAssignmentId || undefined,
    auditReason: form.auditReason,
    idempotencyKey: form.idempotencyKey,
  });
}
