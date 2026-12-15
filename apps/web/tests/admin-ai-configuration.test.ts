import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import {
  aiConfigurationViewSchema,
  aiConfigurationWriteSchema,
} from "@lcsp/contracts/shared";
import {
  normalizeAdminAiRoles,
  toAdminAiForm,
} from "../src/features/admin/schemas/admin-ai-configuration.schema.ts";
import {
  adminModelPriceFormSchema,
  toAdminModelPriceRequest,
} from "../src/features/admin/schemas/admin-model-price-form.schema.ts";
const view = aiConfigurationViewSchema.parse(
  JSON.parse(
    await readFile(
      new URL(
        "../src/public/assets/mocks/admin-ai-configuration.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
test("safe configuration form does not turn key-presence metadata into a secret or payload field", () => {
  const form = toAdminAiForm(view);
  assert.equal("hasApiKey" in form.connections[0], false);
  // RHF needs an explicit undefined baseline; serialized requests must still omit the secret.
  assert.equal(form.connections[0].apiKey, undefined);
  assert.equal(
    "apiKey" in JSON.parse(JSON.stringify(form.connections[0])),
    false,
  );
  assert.equal(
    aiConfigurationWriteSchema.safeParse(normalizeAdminAiRoles(form)).success,
    true,
  );
  assert.equal(
    aiConfigurationWriteSchema.safeParse({
      ...form,
      roles: { default: "missing" },
    }).success,
    false,
  );
});
test("model price form converts credits exactly once and preserves the selected replacement", () => {
  const form = adminModelPriceFormSchema.parse({
    modelId: "sonnet",
    input: "104940",
    output: "524700",
    cache: "10494",
    cacheWrite: "",
    reasoning: "",
    effectiveFrom: "2030-01-02T10:00",
    replacesAssignmentId: "assignment-1",
    auditReason: "UI test",
    idempotencyKey: "price-test-1",
  });
  const request = toAdminModelPriceRequest(form, view);
  assert.equal(request.inputMicrocreditsPerMillion, "104940000000");
  assert.equal(request.cachedInputMicrocreditsPerMillion, "10494000000");
  assert.equal(request.outputMicrocreditsPerMillion, "524700000000");
  assert.equal(request.resolvedModel, "test-model");
  assert.equal(request.replacesAssignmentId, "assignment-1");
  assert.equal(request.idempotencyKey, "price-test-1");
});
test("decimal precision and unknown model reject before requesting a price mutation", () => {
  assert.equal(
    adminModelPriceFormSchema.safeParse({ input: "0.0000001" }).success,
    false,
  );
  const form = adminModelPriceFormSchema.parse({
    modelId: "missing",
    input: "0.000001",
    output: "1",
    cache: "",
    cacheWrite: "",
    reasoning: "",
    effectiveFrom: "2030-01-02T10:00",
    replacesAssignmentId: "",
    auditReason: "Test",
    idempotencyKey: "test",
  });
  assert.throws(() => toAdminModelPriceRequest(form, view));
});

test("blank optional role controls inherit default without bypassing required default validation", () => {
  const form = toAdminAiForm(view);
  const normalized = normalizeAdminAiRoles({
    ...form,
    roles: { ...form.roles, root: undefined, "assessment-root": "" },
  });
  assert.equal(aiConfigurationWriteSchema.safeParse(normalized).success, true);
  assert.equal(
    aiConfigurationWriteSchema.safeParse(
      normalizeAdminAiRoles({ ...form, roles: { default: "" } }),
    ).success,
    false,
  );
});

test("DeepSeek discovery uses explicit metadata without increasing the output budget", async () => {
  const { applyDiscoveredAiModel } =
    await import("../src/features/admin/schemas/admin-ai-configuration.schema.ts");
  const current = { ...view.models[0], name: "", maxOutputTokens: 4096 };
  const selected = {
    id: "deepseek-flash",
    owner: "deepseek",
    protocols: [],
    name: "DeepSeek Flash",
    contextWindowTokens: 1048576,
    maxOutputTokens: 393216,
  };
  const result = applyDiscoveredAiModel(current, selected);
  assert.equal(result.model, "deepseek-flash");
  assert.equal(result.name, "DeepSeek Flash");
  assert.equal(result.contextWindowTokens, 1048576);
  assert.equal(result.maxOutputTokens, 4096);
  assert.equal(
    applyDiscoveredAiModel(current, { ...selected, maxOutputTokens: 1024 })
      .maxOutputTokens,
    1024,
  );
});
