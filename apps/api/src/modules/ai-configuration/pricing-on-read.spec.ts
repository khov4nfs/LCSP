import { it, expect } from "@jest/globals";
import { ConfigService } from "@nestjs/config";
import {
  MODEL_USAGE_DEBIT_MODES,
  adminModelPricingOverviewResponseSchema,
} from "@lcsp/contracts/billing";
import { readSafeModelUsageDebitMode } from "../billing/application/mappers/model-pricing-view.mapper.js";
it("allows Admin price inspection while the configured debit mode is ON without authorizing any debit", () => {
  expect(
    readSafeModelUsageDebitMode(
      new ConfigService({
        modelUsageDebit: { mode: MODEL_USAGE_DEBIT_MODES.ON },
      }),
    ),
  ).toBe(MODEL_USAGE_DEBIT_MODES.ON);
  expect(
    adminModelPricingOverviewResponseSchema.safeParse({
      debitMode: MODEL_USAGE_DEBIT_MODES.ON,
      dbUtcNow: "2026-12-03T00:00:00Z",
      allowlistedModels: [],
      coverage: [],
      assignments: [],
      drafts: [],
      snapshots: [],
    }).success,
  ).toBe(true);
});
