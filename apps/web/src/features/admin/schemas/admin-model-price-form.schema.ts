import { z } from "zod";
import {
  createModelTariffSnapshotSchema,
  parseDecimalToMicrocredits,
  MODEL_PRICING_SCOPES,
  TOKEN_BUCKET_POLICIES,
  formatMicrocreditsToDecimal,
  type ModelTariffRateScheduleView,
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
    cacheWriteTtlOverrides: z.boolean().optional(),
    cacheWrite5m: z.string().optional(),
    cacheWrite1h: z.string().optional(),
    reasoning: credits.or(z.literal("")),
    effectiveFrom: z.string(),
    replacesAssignmentId: z.string(),
    auditReason: z.string().trim().min(1).max(500),
    idempotencyKey: z.string().min(1),
  })
  // Enabled TTL prices may be blank by intent; disabled overrides still inherit the common write price.
  .refine(
    (form) =>
      !form.cacheWriteTtlOverrides ||
      credits.or(z.literal("")).safeParse(form.cacheWrite5m ?? "").success,
    {
      path: ["cacheWrite5m"],
    },
  )
  .refine(
    (form) =>
      !form.cacheWriteTtlOverrides ||
      credits.or(z.literal("")).safeParse(form.cacheWrite1h ?? "").success,
    {
      path: ["cacheWrite1h"],
    },
  )
  .refine(
    (form) =>
      form.applyImmediately ||
      // The browser gives early feedback; the transaction clock remains authoritative at save time.
      (Number.isFinite(new Date(form.effectiveFrom).getTime()) &&
        new Date(form.effectiveFrom).getTime() >= Date.now()),
    { path: ["effectiveFrom"] },
  );
export type AdminModelPriceFormData = z.infer<typeof adminModelPriceFormSchema>;
/**
 * Business purpose: Convert human-readable credit rates into the canonical immutable-price request.
 * Business rules:
 * - The selected enabled model determines provider identity; only exact integer microcredit conversion is used.
 * - Unchanged policies are preserved; generic cache-write prices cover aggregate/5m/1h unless explicit overrides are enabled.
 * - Blank optional/TTL prices deliberately mean free and remain null in the published request.
 * Execution flow: 1. Resolve model/connection. 2. Convert decimal rates. 3. Materialize flat or explicit cache-write TTL prices. 4. Convert local time to ISO and validate shared request.
 * Failure cases:
 * - Missing model, invalid amount or interval rejects before any financial mutation.
 * Side effects:
 * - Pure transformation; no price or model configuration is persisted here.
 */
export function toAdminModelPriceRequest(
  form: AdminModelPriceFormData,
  view: AiConfigurationView,
  currentRates?: ModelTariffRateScheduleView | null,
) {
  const model = view.models.find((m) => m.id === form.modelId && m.enabled);
  const connection = view.connections.find(
    (c) => c.id === model?.connectionId && c.enabled,
  );
  if (!model || !connection) throw new Error("Invalid configured model");

  // Unchanged optional buckets retain their existing policy and TTL rates instead of being reset by blank legacy fields.
  const sameCache =
    currentRates &&
    form.cache ===
      (currentRates.cachedInputMicrocreditsPerMillion === null
        ? ""
        : formatMicrocreditsToDecimal(
            BigInt(currentRates.cachedInputMicrocreditsPerMillion),
          ));
  const write = form.cacheWrite
    ? parseDecimalToMicrocredits(form.cacheWrite).toString()
    : null;
  // Materialize the effective TTL prices once; review and persistence use the same canonical values.
  const write5m = form.cacheWriteTtlOverrides
    ? form.cacheWrite5m
      ? parseDecimalToMicrocredits(form.cacheWrite5m).toString()
      : null
    : write;
  const write1h = form.cacheWriteTtlOverrides
    ? form.cacheWrite1h
      ? parseDecimalToMicrocredits(form.cacheWrite1h).toString()
      : null
    : write;
  const sameWrite =
    currentRates &&
    write === currentRates.cacheWriteMicrocreditsPerMillion &&
    write5m === currentRates.cacheWrite5mMicrocreditsPerMillion &&
    write1h === currentRates.cacheWrite1hMicrocreditsPerMillion;
  const sameReasoning =
    currentRates &&
    form.reasoning ===
      (currentRates.reasoningMicrocreditsPerMillion === null
        ? ""
        : formatMicrocreditsToDecimal(
            BigInt(currentRates.reasoningMicrocreditsPerMillion),
          ));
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
    cachedInputPolicy: sameCache
      ? currentRates.cachedInputPolicy
      : form.cache
        ? TOKEN_BUCKET_POLICIES.separateRate
        : TOKEN_BUCKET_POLICIES.unsupported,
    cachedInputMicrocreditsPerMillion: form.cache
      ? parseDecimalToMicrocredits(form.cache).toString()
      : null,
    cacheWritePolicy: sameWrite
      ? currentRates.cacheWritePolicy
      : write !== null || write5m !== null || write1h !== null
        ? TOKEN_BUCKET_POLICIES.separateRate
        : TOKEN_BUCKET_POLICIES.unsupported,
    cacheWriteMicrocreditsPerMillion: form.cacheWrite
      ? parseDecimalToMicrocredits(form.cacheWrite).toString()
      : null,
    reasoningPolicy: sameReasoning
      ? currentRates.reasoningPolicy
      : form.reasoning
        ? TOKEN_BUCKET_POLICIES.separateRate
        : TOKEN_BUCKET_POLICIES.includedInOutput,
    reasoningMicrocreditsPerMillion: form.reasoning
      ? parseDecimalToMicrocredits(form.reasoning).toString()
      : null,
    cacheWrite5mMicrocreditsPerMillion: write5m,
    cacheWrite1hMicrocreditsPerMillion: write1h,
    applyImmediately: form.applyImmediately,
    effectiveFrom: form.applyImmediately
      ? "1970-01-01T00:00:00.000Z"
      : new Date(form.effectiveFrom).toISOString(),
    replacesAssignmentId: form.replacesAssignmentId || undefined,
    auditReason: form.auditReason,
    idempotencyKey: form.idempotencyKey,
  });
}
