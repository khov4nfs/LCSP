import assert from "node:assert/strict";
import { test } from "node:test";

import { DEV_PRICING, seedDevModelPricing } from "./dev-seed-model-pricing.mjs";

test("seeding never overwrites an existing tariff", async () => {
  const prisma = { customerModelTariffSnapshot: { count: async () => 1 } };
  const result = await seedDevModelPricing({ prisma });
  assert.equal(result.seeded, false);
});

test("placeholder tariff is one GLOBAL_DEFAULT schedule with explicit cache rates", () => {
  assert.equal(DEV_PRICING.scope, "GLOBAL_DEFAULT");
  assert.equal(DEV_PRICING.cachedInputPolicy, "SEPARATE_RATE");
  assert.ok(DEV_PRICING.cachedInputMicrocreditsPerMillion);
  assert.ok(DEV_PRICING.cacheWriteMicrocreditsPerMillion);
});
