import { describe, expect, it, jest } from "@jest/globals";

import {
  DEV_ALLOW_RESAMPLE_AFTER_SETTLE_ENV,
  devAllowsResampleAfterSettle,
  devReleaseUnresolvedAttempts,
} from "./dev-admission-policy.js";

describe("devAllowsResampleAfterSettle", () => {
  it("is off unless the explicit flag is 1", () => {
    expect(devAllowsResampleAfterSettle({})).toBe(false);
    expect(
      devAllowsResampleAfterSettle({
        [DEV_ALLOW_RESAMPLE_AFTER_SETTLE_ENV]: "0",
      }),
    ).toBe(false);
    expect(
      devAllowsResampleAfterSettle({
        [DEV_ALLOW_RESAMPLE_AFTER_SETTLE_ENV]: "true",
      }),
    ).toBe(false);
  });

  it("is on for the flag outside production", () => {
    expect(
      devAllowsResampleAfterSettle({
        [DEV_ALLOW_RESAMPLE_AFTER_SETTLE_ENV]: "1",
        NODE_ENV: "development",
      }),
    ).toBe(true);
  });

  it("never applies in production", () => {
    expect(
      devAllowsResampleAfterSettle({
        [DEV_ALLOW_RESAMPLE_AFTER_SETTLE_ENV]: "1",
        NODE_ENV: "production",
      }),
    ).toBe(false);
  });
});

describe("devReleaseUnresolvedAttempts", () => {
  const on = { [DEV_ALLOW_RESAMPLE_AFTER_SETTLE_ENV]: "1" };
  const makeTx = () => ({
    billableInvocationAdmission: {
      updateMany: jest
        .fn<(args: unknown) => Promise<unknown>>()
        .mockResolvedValue({}),
    },
    billingReconciliationCase: {
      updateMany: jest
        .fn<(args: unknown) => Promise<unknown>>()
        .mockResolvedValue({}),
    },
  });
  const attempts = [
    { id: "a3", state: "DISPATCH_UNKNOWN" },
    { id: "a2", state: "SETTLED" },
    { id: "a1", state: "ADMITTED" },
  ];

  it("changes nothing when the flag is off or in production", async () => {
    const tx = makeTx();
    expect(await devReleaseUnresolvedAttempts(tx, attempts, {})).toBe(attempts);
    expect(
      await devReleaseUnresolvedAttempts(tx, attempts, {
        ...on,
        NODE_ENV: "production",
      }),
    ).toBe(attempts);
    expect(tx.billableInvocationAdmission.updateMany).not.toHaveBeenCalled();
  });

  it("releases only failed or unverified attempts and closes their cases", async () => {
    const tx = makeTx();
    const result = await devReleaseUnresolvedAttempts(tx, attempts, on);
    expect(result.map((a) => a.state)).toEqual([
      "CONFIRMED_NO_USAGE",
      "SETTLED",
      "ADMITTED",
    ]);
    expect(tx.billableInvocationAdmission.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["a3"] } } }),
    );
    expect(tx.billingReconciliationCase.updateMany).toHaveBeenCalledTimes(1);
  });
});
