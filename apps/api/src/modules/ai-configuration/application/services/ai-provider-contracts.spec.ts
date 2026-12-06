import { describe, it, expect } from "@jest/globals";
import {
  aiProviderMonitoringWriteSchema,
  aiProviderHistoryRequestSchema,
  aiProviderDiscoverySchema,
  AI_PROVIDER_TYPES,
} from "@lcsp/contracts/shared";
const settings = {
  version: 0,
  settings: {
    enabled: true,
    emailEnabled: true,
    thresholdPercent: 80,
    recipient: "admin@example.test",
  },
};
describe("provider management request contracts", () => {
  it("accepts a valid opted-in monitoring policy", () =>
    expect(aiProviderMonitoringWriteSchema.safeParse(settings).success).toBe(
      true,
    ));
  it.each([
    { thresholdPercent: -1 },
    { thresholdPercent: 0 },
    { thresholdPercent: 101 },
    { thresholdPercent: 1.5 },
    { recipient: "" },
    { recipient: "invalid" },
  ])("rejects invalid alert policies %s", (change) =>
    expect(
      aiProviderMonitoringWriteSchema.safeParse({
        ...settings,
        settings: { ...settings.settings, ...change },
      }).success,
    ).toBe(false),
  );
  it("rejects extra financial or credential fields in settings", () =>
    expect(
      aiProviderMonitoringWriteSchema.safeParse({
        ...settings,
        apiKey: "do-not-accept",
      }).success,
    ).toBe(false));
  it.each([0, -1, 1.5, 1_000_001])(
    "rejects invalid provider history page %s",
    (page) =>
      expect(
        aiProviderHistoryRequestSchema.safeParse({ caseId: "case", page })
          .success,
      ).toBe(false),
  );
  it("accepts discovery without requiring a complete model configuration", () =>
    expect(
      aiProviderDiscoverySchema.safeParse({
        id: "new",
        providerType: AI_PROVIDER_TYPES.teamSoclo,
        baseUrl: "https://gpt.teamsoclo.site",
        apiKey: "test-only-key",
      }).success,
    ).toBe(true));
  it("rejects hidden authority fields in draft discovery", () =>
    expect(
      aiProviderDiscoverySchema.safeParse({
        id: "new",
        providerType: AI_PROVIDER_TYPES.teamSoclo,
        baseUrl: "https://gpt.teamsoclo.site",
        walletId: "other",
      }).success,
    ).toBe(false));
});

import {
  newProviderMonitoring,
  applyProviderMonitoringDefaults,
} from "../../infrastructure/schemas/ai-provider-monitoring.schema.js";
describe("approved monitoring defaults", () => {
  it("defaults to minute polling and 80-percent email alerts to Admin", () =>
    expect(newProviderMonitoring().settings).toEqual({
      enabled: true,
      emailEnabled: true,
      thresholdPercent: 80,
      recipient: "minhpnq1807@gmail.com",
    }));
  it("upgrades untouched old defaults but preserves explicitly saved policies", () => {
    const old = {
      ...newProviderMonitoring(),
      settings: {
        enabled: false,
        emailEnabled: false,
        thresholdPercent: 80,
        recipient: "",
      },
    };
    expect(applyProviderMonitoringDefaults(old).settings.enabled).toBe(true);
    expect(
      applyProviderMonitoringDefaults({ ...old, version: 1 }).settings.enabled,
    ).toBe(false);
  });
});
