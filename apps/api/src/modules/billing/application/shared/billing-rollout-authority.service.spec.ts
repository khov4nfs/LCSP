import { ConfigService } from "@nestjs/config";
import {
  BILLING_ROLLOUT_MODES,
  MODEL_USAGE_DEBIT_MODES,
} from "@lcsp/contracts/billing";
import { BillingRolloutAuthorityService } from "./billing-rollout-authority.service.js";

describe("local debit authority", () => {
  it("issues ON authority only for the exact development database", () => {
    // A mock config can bypass boot validation; issuance must recheck the target.
    const make = (nodeEnv: string, url: string) =>
      new BillingRolloutAuthorityService(
        new ConfigService({
          nodeEnv,
          database: { url },
          modelUsageDebit: { mode: MODEL_USAGE_DEBIT_MODES.ON },
        }),
      );
    const local = "postgresql://test:test@127.0.0.1:5432/lcsp_local";
    expect(make("development", local).getActiveRolloutAuthority()).toEqual({
      rolloutMode: BILLING_ROLLOUT_MODES.DEBIT_ENABLED,
      debitMode: MODEL_USAGE_DEBIT_MODES.ON,
    });
    expect(() =>
      make("production", local).getActiveRolloutAuthority(),
    ).toThrow();
    expect(() =>
      make(
        "development",
        "postgresql://test:test@remote:5432/lcsp_local",
      ).getActiveRolloutAuthority(),
    ).toThrow();
  });
});
