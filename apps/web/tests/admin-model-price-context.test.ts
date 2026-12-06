import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  adminModelPricingOverviewResponseSchema,
  MODEL_PRICING_SCOPES,
  parseDecimalToMicrocredits,
} from "@lcsp/contracts/billing";
import {
  replaceableModelAssignments,
  modelPriceFormDefaults,
} from "../src/features/admin/utils/admin-model-price-context.ts";

const overview = adminModelPricingOverviewResponseSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/admin-model-pricing.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);

test("replacement candidates are limited to the selected model's live exact scope", () => {
  const active = overview.assignments.find(
    (item) => item.scope === MODEL_PRICING_SCOPES.exactModel,
  )!;
  assert.ok(active);
  const candidates = replaceableModelAssignments(
    overview,
    active.normalizedScopeKey,
  );
  assert.ok(
    candidates.every(
      (item) =>
        item.normalizedScopeKey === active.normalizedScopeKey &&
        !item.cancelledAt &&
        !item.supersededByAssignmentId &&
        (!item.effectiveTo || item.effectiveTo > overview.dbUtcNow),
    ),
  );
  assert.deepEqual(
    replaceableModelAssignments(overview, "EXACT_MODEL:missing:model"),
    [],
  );
});

test("prefill converts existing rates exactly and preserves sub-microcredit precision", () => {
  const row = overview.coverage.find((item) => item.rates)!;
  const defaults = modelPriceFormDefaults("selected-model", row);
  assert.equal(defaults.modelId, "selected-model");
  assert.equal(
    parseDecimalToMicrocredits(defaults.input),
    BigInt(row.rates!.inputMicrocreditsPerMillion),
  );
  assert.equal(defaults.auditReason, "");
});

test("editing an existing price preserves untouched policies and cache TTL rates", async () => {
  const { toAdminModelPriceRequest } =
    await import("../src/features/admin/schemas/admin-model-price-form.schema.ts");
  const { aiConfigurationViewSchema } = await import("@lcsp/contracts/shared");
  const config = aiConfigurationViewSchema.parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../src/public/assets/mocks/admin-ai-configuration.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
  for (const row of overview.coverage.filter((item) => item.rates)) {
    const form = {
      ...modelPriceFormDefaults(config.models[0].id, row),
      auditReason: "Preserve existing rate policies",
    };
    const request = toAdminModelPriceRequest(form, config, row.rates);
    assert.equal(request.reasoningPolicy, row.rates!.reasoningPolicy);
    assert.equal(request.cachedInputPolicy, row.rates!.cachedInputPolicy);
    assert.equal(request.cacheWritePolicy, row.rates!.cacheWritePolicy);
    assert.equal(
      request.cacheWrite5mMicrocreditsPerMillion,
      row.rates!.cacheWrite5mMicrocreditsPerMillion,
    );
    assert.equal(
      request.cacheWrite1hMicrocreditsPerMillion,
      row.rates!.cacheWrite1hMicrocreditsPerMillion,
    );
  }
});

test("pricing save errors distinguish canonical overlap, stale interval and unknown outcomes", async () => {
  const { modelPriceErrorMessage } =
    await import("../src/features/admin/utils/admin-model-price-errors.ts");
  const { BILLING_ERROR_CODES } = await import("@lcsp/contracts/billing");
  assert.equal(
    modelPriceErrorMessage(
      new Error(BILLING_ERROR_CODES.modelPricingOverlapConflict),
    ),
    "pages.admin.aiConfiguration.overlapError",
  );
  assert.equal(
    modelPriceErrorMessage(
      new Error(BILLING_ERROR_CODES.modelPricingInvalidState),
    ),
    "pages.admin.aiConfiguration.stalePriceError",
  );
  assert.equal(
    modelPriceErrorMessage(new Error(BILLING_ERROR_CODES.modelPricingNotFound)),
    "pages.admin.aiConfiguration.stalePriceError",
  );
  assert.equal(
    modelPriceErrorMessage(
      new Error(BILLING_ERROR_CODES.modelPricingInvalidInterval),
    ),
    "pages.admin.aiConfiguration.intervalPriceError",
  );
  assert.equal(
    modelPriceErrorMessage(
      new Error(BILLING_ERROR_CODES.modelPricingIncompleteRates),
    ),
    "pages.admin.aiConfiguration.incompletePriceError",
  );
  assert.equal(
    modelPriceErrorMessage(new Error(BILLING_ERROR_CODES.idempotencyConflict)),
    "pages.admin.aiConfiguration.identityPriceError",
  );
  assert.equal(
    modelPriceErrorMessage(null),
    "pages.admin.aiConfiguration.connectionPriceError",
  );
});

// Scheduling is forward-only; immediate mode delegates the actual instant to the database.
test("price form refuses historical starts while allowing immediate and future prices", async () => {
  const { adminModelPriceFormSchema } =
    await import("../src/features/admin/schemas/admin-model-price-form.schema.ts");
  const form = {
    ...modelPriceFormDefaults("test-model"),
    input: "1",
    output: "1",
    auditReason: "Set price",
    applyImmediately: false,
    effectiveFrom: "2000-01-01T10:00",
  };
  assert.equal(adminModelPriceFormSchema.safeParse(form).success, false);
  assert.equal(
    adminModelPriceFormSchema.safeParse({ ...form, applyImmediately: true })
      .success,
    true,
  );
  assert.equal(
    adminModelPriceFormSchema.safeParse({
      ...form,
      effectiveFrom: "2099-01-01T10:00",
    }).success,
    true,
  );
});

// A flat cache-write price must cover either aggregate or provider-reported TTL usage.
test("new cache-write price fills both TTL rates and can settle split usage", async () => {
  const { toAdminModelPriceRequest } =
    await import("../src/features/admin/schemas/admin-model-price-form.schema.ts");
  const { calculateMicrocreditCharge, TOKEN_BUCKET_POLICIES } =
    await import("@lcsp/contracts/billing");
  const config = JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/admin-ai-configuration-pricing.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const request = toAdminModelPriceRequest(
    {
      ...modelPriceFormDefaults(config.models[0].id),
      input: "1",
      output: "1",
      cacheWrite: "9",
      auditReason: "Flat cache-write rate",
    },
    config,
  );
  assert.equal(request.cacheWrite5mMicrocreditsPerMillion, "9000000");
  assert.equal(request.cacheWrite1hMicrocreditsPerMillion, "9000000");
  assert.equal(
    calculateMicrocreditCharge({
      usage: {
        inputTokens: BigInt(0),
        outputTokens: BigInt(0),
        cacheWriteTokens: BigInt(1000),
        cacheWrite5mTokens: BigInt(400),
        cacheWrite1hTokens: BigInt(600),
      },
      ratesMicrocreditsPerMillion: {
        input: BigInt(1000000),
        output: BigInt(1000000),
        reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
        cacheWritePolicy: TOKEN_BUCKET_POLICIES.separateRate,
        cacheWrite: BigInt(request.cacheWriteMicrocreditsPerMillion!),
        cacheWrite5m: BigInt(request.cacheWrite5mMicrocreditsPerMillion!),
        cacheWrite1h: BigInt(request.cacheWrite1hMicrocreditsPerMillion!),
      },
    }),
    BigInt(9000),
  );
});

test("turning off TTL overrides applies the edited common price to every write bucket", async () => {
  const { toAdminModelPriceRequest } =
    await import("../src/features/admin/schemas/admin-model-price-form.schema.ts");
  const config = JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/admin-ai-configuration-pricing.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const row = overview.coverage.find(
    (item) => item.rates?.cacheWrite5mMicrocreditsPerMillion,
  )!;
  const request = toAdminModelPriceRequest(
    {
      ...modelPriceFormDefaults(config.models[0].id, row),
      cacheWrite: "9",
      cacheWriteTtlOverrides: false,
      auditReason: "Use flat pricing",
    },
    config,
    row.rates,
  );
  assert.equal(request.cacheWrite5mMicrocreditsPerMillion, "9000000");
  assert.equal(request.cacheWrite1hMicrocreditsPerMillion, "9000000");
});

test("disabled TTL overrides ignore hidden drafts; enabled overrides reject negative prices but accept intentional blanks", async () => {
  const { adminModelPriceFormSchema } =
    await import("../src/features/admin/schemas/admin-model-price-form.schema.ts");
  const form = {
    ...modelPriceFormDefaults("test-model"),
    input: "1",
    output: "1",
    cacheWrite: "9",
    cacheWriteTtlOverrides: false,
    cacheWrite5m: "-1",
    cacheWrite1h: "",
    auditReason: "Flat cache-write pricing",
  };
  assert.equal(adminModelPriceFormSchema.safeParse(form).success, true);
  assert.equal(
    adminModelPriceFormSchema.safeParse({
      ...form,
      cacheWriteTtlOverrides: true,
    }).success,
    false,
  );
  assert.equal(
    adminModelPriceFormSchema.safeParse({
      ...form,
      cacheWriteTtlOverrides: true,
      cacheWrite: "",
      cacheWrite5m: "4",
      cacheWrite1h: "",
    }).success,
    true,
  );
});

test("a blank TTL price stays free while its configured sibling remains billable", async () => {
  const { toAdminModelPriceRequest } =
    await import("../src/features/admin/schemas/admin-model-price-form.schema.ts");
  const config = JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/admin-ai-configuration-pricing.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const request = toAdminModelPriceRequest(
    {
      ...modelPriceFormDefaults(config.models[0].id),
      input: "1",
      output: "1",
      cacheWrite: "",
      cacheWriteTtlOverrides: true,
      cacheWrite5m: "4",
      cacheWrite1h: "",
      auditReason: "Intentionally free 1h cache writes",
    },
    config,
  );
  assert.equal(request.cacheWrite5mMicrocreditsPerMillion, "4000000");
  assert.equal(request.cacheWrite1hMicrocreditsPerMillion, null);
});

// The active span remains editable even when its end is already linked to a future scheduled price.
test("replacement candidates retain current intervals with future successors", async () => {
  const { PRICING_ASSIGNMENT_STATUSES } =
    await import("@lcsp/contracts/billing");
  const old = overview.assignments.find(
    (item) => item.scope === MODEL_PRICING_SCOPES.exactModel,
  )!;
  const linked = {
    ...old,
    status: PRICING_ASSIGNMENT_STATUSES.active,
    supersededByAssignmentId: "future-price",
    effectiveTo: "2099-01-01T00:00:00.000Z",
  };
  const choices = replaceableModelAssignments(
    { ...overview, assignments: [linked] },
    linked.normalizedScopeKey,
  );
  assert.deepEqual(
    choices.map((item) => item.id),
    [linked.id],
  );
});
