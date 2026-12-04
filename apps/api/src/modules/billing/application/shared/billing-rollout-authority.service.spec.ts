import { ConfigService } from "@nestjs/config";
import {
  BILLING_ROLLOUT_MODES,
  MODEL_USAGE_DEBIT_MODES,
} from "@lcsp/contracts/billing";
import { BillingRolloutAuthorityService } from "./billing-rollout-authority.service.js";

describe("local debit authority", () => {
  it("issues configured production ON authority for the named server-local database", () => {
    const service = new BillingRolloutAuthorityService(
      new ConfigService({
        nodeEnv: "production",
        database: { url: "postgresql://test:test@127.0.0.1:5432/lcsp_prod" },
        modelUsageDebit: { mode: MODEL_USAGE_DEBIT_MODES.ON },
      }),
    );
    expect(service.getActiveRolloutAuthority()).toEqual({
      rolloutMode: BILLING_ROLLOUT_MODES.DEBIT_ENABLED,
      debitMode: MODEL_USAGE_DEBIT_MODES.ON,
    });
    // Direct ConfigService injection must not grant debit on an unapproved production target.
    for (const url of [
      "postgresql://test:test@remote:5432/lcsp_prod",
      "postgresql://test:test@127.0.0.1:5432/other_prod",
      "postgresql://test:test@127.0.0.1:5432/lcsp_local",
    ]) {
      const wrongTarget = new BillingRolloutAuthorityService(
        new ConfigService({
          nodeEnv: "production",
          database: { url },
          modelUsageDebit: { mode: MODEL_USAGE_DEBIT_MODES.ON },
        }),
      );
      expect(() => wrongTarget.getActiveRolloutAuthority()).toThrow(
        "MODEL_USAGE_DEBIT",
      );
    }
  });
  it("still refuses production test overrides", () => {
    const previous = process.env.NODE_ENV;
    try {
      const service = new BillingRolloutAuthorityService(new ConfigService());
      process.env.NODE_ENV = "test";
      service.setTestRolloutOverride({
        rolloutMode: BILLING_ROLLOUT_MODES.DEBIT_ENABLED,
        debitMode: MODEL_USAGE_DEBIT_MODES.ON,
      });
      process.env.NODE_ENV = "production";
      expect(() => service.getActiveRolloutAuthority()).toThrow(
        "Test rollout override",
      );
      expect(() => service.setTestRolloutOverride(null)).toThrow(
        "Cannot set test rollout override",
      );
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  });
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
