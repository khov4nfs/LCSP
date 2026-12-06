import { describe, expect, it } from "@jest/globals";
import { modelUsageOperationalWarnings, MODEL_USAGE_OPERATIONAL_WARNINGS, PROVIDER_COMPLETION_STATES } from "../src/billing/index.ts";

describe("Model operational warnings", () => {
  it("compares original estimates with exact bigint arithmetic without treating an overrun as integrity failure", () => {
    const original = 9007199254740993n;
    expect(modelUsageOperationalWarnings({ initialExposureMicrocredits: original, calculatedMicrocredits: original + 1n })).toEqual([MODEL_USAGE_OPERATIONAL_WARNINGS.costAboveEstimate]);
    expect(modelUsageOperationalWarnings({ initialExposureMicrocredits: original, calculatedMicrocredits: original })).toEqual([]);
  });
  it.each(["max_tokens", "length", "MAX_TOKENS", "max_output_tokens"])("recognizes a provider output stop %s without guessing a failure", finishReason => {
    expect(modelUsageOperationalWarnings({ finishReason })).toEqual([MODEL_USAGE_OPERATIONAL_WARNINGS.outputLimitReached]);
  });
  it("recognizes the configured token boundary and explicit MAX_TOKENS completion", () => {
    expect(modelUsageOperationalWarnings({ outputTokens: 100n, appliedMaxOutputTokens: 100 })).toEqual([MODEL_USAGE_OPERATIONAL_WARNINGS.outputLimitReached]);
    expect(modelUsageOperationalWarnings({ providerCompletionState: PROVIDER_COMPLETION_STATES.MAX_TOKENS })).toEqual([MODEL_USAGE_OPERATIONAL_WARNINGS.outputLimitReached]);
  });
  it("does not invent an estimate warning for legacy data or an output warning for timeout/truncation alone", () => {
    expect(modelUsageOperationalWarnings({ calculatedMicrocredits: 100000n, initialExposureMicrocredits: null, outputTokens: null, providerCompletionState: PROVIDER_COMPLETION_STATES.OUTCOME_UNKNOWN })).toEqual([]);
    expect(modelUsageOperationalWarnings({ providerCompletionState: PROVIDER_COMPLETION_STATES.TRUNCATED, finishReason: "network_error" })).toEqual([]);
  });
});
