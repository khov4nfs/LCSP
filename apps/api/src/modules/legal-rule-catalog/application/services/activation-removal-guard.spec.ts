import { describe, expect, it } from "@jest/globals";
import { LEGAL_RULE_CATALOG_ERRORS as E } from "@lcsp/contracts/legal-rule-catalog";
import { assertRemovalsAcknowledged } from "./activation-removal-guard.js";

const status = (fn: () => void) => {
  try {
    fn();
  } catch (error) {
    return {
      status: (error as { getStatus(): number }).getStatus(),
      body: JSON.stringify((error as { getResponse(): unknown }).getResponse()),
    };
  }
  return null;
};

describe("assertRemovalsAcknowledged", () => {
  it("rejects with 422 when rules are removed and nothing was acknowledged", () => {
    for (const ack of [undefined, false]) {
      const rejected = status(() =>
        assertRemovalsAcknowledged({ removed: 2 }, ack, "cid"),
      );
      expect(rejected?.status).toBe(422);
      expect(rejected?.body).toContain(E.REMOVAL_ACKNOWLEDGEMENT_REQUIRED);
    }
  });

  it("passes when acknowledged or when nothing is removed", () => {
    expect(
      status(() => assertRemovalsAcknowledged({ removed: 2 }, true, "cid")),
    ).toBeNull();
    expect(
      status(() =>
        assertRemovalsAcknowledged({ removed: 0 }, undefined, "cid"),
      ),
    ).toBeNull();
  });
});
