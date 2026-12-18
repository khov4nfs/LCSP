import { describe, expect, it, jest } from "@jest/globals";
import { COMPLIANCE_RULE_SET_EVENT_TYPES } from "@lcsp/contracts/compliance-rule-set";

import { RuleSetActivatedConsumer } from "./rule-set-activated.consumer.js";

const NOW = new Date("2026-12-18T10:00:00Z");
const OPTIONS = {
  enabled: true,
  pollIntervalMs: 900_000,
  settleMs: 600_000,
  batchSize: 20,
  failureThreshold: 5,
};

function fixture(enabled = true) {
  const consume = jest
    .fn<(input: unknown) => Promise<void>>()
    .mockResolvedValue(undefined);
  const updateMany = jest.fn();
  const consumer = new RuleSetActivatedConsumer(
    { consume } as never,
    { complianceMonitor: { updateMany } } as never,
    { ...OPTIONS, enabled },
  );
  return { consumer, consume, updateMany };
}

describe("RuleSetActivatedConsumer", () => {
  it("subscribes only to reviewed Rule Set publication events", () => {
    const h = fixture();
    h.consumer.onModuleInit();
    expect(h.consume.mock.calls.map(([entry]) => entry)).toEqual([
      expect.objectContaining({
        routingKey: COMPLIANCE_RULE_SET_EVENT_TYPES.ruleSetActivated,
      }),
      expect.objectContaining({
        routingKey: COMPLIANCE_RULE_SET_EVENT_TYPES.ruleSetReactivated,
      }),
    ]);
    expect(h.updateMany).not.toHaveBeenCalled();
  });

  it("wakes later checks and leaves already due or disabled monitors alone", async () => {
    const h = fixture();
    await h.consumer.wake(
      { ruleSetVersionRef: "compliance-rule-set:published-rule-set" },
      NOW,
    );
    expect(h.updateMany).toHaveBeenCalledWith({
      where: {
        enabled: true,
        monitorLegalChanges: true,
        pausedReason: null,
        nextLegalCheckAt: { gt: NOW },
      },
      data: { nextLegalCheckAt: NOW },
    });
  });

  it("does not subscribe or wake monitors while the feature is disabled", async () => {
    const h = fixture(false);
    h.consumer.onModuleInit();
    await h.consumer.wake(
      { ruleSetVersionRef: "compliance-rule-set:published-rule-set" },
      NOW,
    );
    expect(h.consume).not.toHaveBeenCalled();
    expect(h.updateMany).not.toHaveBeenCalled();
  });
});
