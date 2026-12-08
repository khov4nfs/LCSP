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

// Retiring draft storage must not leave the actual local seed entry point on the old workflow.
test("seed creates a direct snapshot without draft handlers or caller fingerprint", async () => {
  let received;
  const result = await seedDevModelPricing({
    prisma: {customerModelTariffSnapshot: {count: async () => 0}, user: {findFirst: async () => ({id:"admin"})}},
    createHandler: {execute: async command => {received=command.input; return {snapshot:{id:"snapshot",scope:"GLOBAL_DEFAULT"},assignment:{id:"assignment"}};}},
    CreateCommand: class {constructor(input){this.input=input;}}, now: 2000000000000,
  });
  assert.equal(result.snapshotId,"snapshot");
  assert.equal(received.idempotencyKey,"DEV-LOCAL-PRICING:GLOBAL_DEFAULT");
  assert.equal(received.draftId,undefined);
  assert.equal(received.requestFingerprint,undefined);
  assert.equal(received.operationalAssumptions,undefined);
});
