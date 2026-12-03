import { describe, expect, it } from "@jest/globals";
import { legacySponsorshipRates } from "./legacy-sponsorship-rates.js";

const identity = { id: "legacy", provider: "anthropic", model: "model" };
const policy = {
  id: identity.id,
  provider: identity.provider,
  resolvedModel: identity.model,
  inputMicrocreditsPerMillion: "9007199254740993",
  outputMicrocreditsPerMillion: "15000000",
};

describe("legacy sponsorship pins", () => {
  it("preserves exact bigint rates without resolving a current price", () => {
    // Archived decimal strings must survive values above JavaScript's safe integer range.
    expect(legacySponsorshipRates(policy, identity)).toMatchObject({
      input: 9007199254740993n,
      output: 15000000n,
    });
  });
  it.each([
    null,
    {},
    { ...policy, id: "other" },
    { ...policy, provider: "other" },
    { ...policy, resolvedModel: "other" },
    { ...policy, inputMicrocreditsPerMillion: 3000000 },
    { ...policy, outputMicrocreditsPerMillion: "-1" },
    { ...policy, inputMicrocreditsPerMillion: "3.5" },
  ])(
    "rejects missing, mismatched or malformed historical prices: %j",
    (value) => {
      // A missing historical rate must never silently become zero or today's tariff.
      expect(legacySponsorshipRates(value, identity)).toBeNull();
    },
  );
});
