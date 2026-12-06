import {
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
  jest,
} from "@jest/globals";
import {
  AI_PROVIDER_TYPES,
  AI_PROVIDER_ACCOUNT_STATES,
  AI_PROVIDER_QUOTA_UNITS,
  AI_PROVIDER_ERROR_CODES,
  type AiProviderAccount,
} from "@lcsp/contracts/shared";
import { AiProviderMonitoringService } from "./ai-provider-monitoring.service.js";
import { AiProviderAdapterRegistry } from "./ai-provider-adapter-registry.js";
import { AiProviderAdapterError } from "../ports/ai-provider-adapter.error.js";
import type { AiConfigurationService } from "../../ai-configuration.service.js";
import type { AiProviderMonitoringRepository } from "../../infrastructure/persistence/ai-provider-monitoring.repository.js";
import {
  newProviderMonitoring,
  type ProviderMonitoringStored,
} from "../../infrastructure/schemas/ai-provider-monitoring.schema.js";

const connection = {
  id: "primary",
  providerType: AI_PROVIDER_TYPES.teamSoclo,
  baseUrl: "https://gpt.teamsoclo.site",
  apiKey: "unit-test-only",
  enabled: true,
};
function account(percent: number | null): AiProviderAccount {
  return {
    checkedAt: new Date().toISOString(),
    state: AI_PROVIDER_ACCOUNT_STATES.active,
    tier: null,
    expiresAt: null,
    unlimited: false,
    requestsPerMinute: null,
    quota: {
      unit: AI_PROVIDER_QUOTA_UNITS.providerTokenCredits,
      total: "100",
      used: percent === null ? null : String(percent),
      remaining: percent === null ? null : String(100 - percent),
      usedPercent: percent,
    },
  };
}
function fixture() {
  let state = newProviderMonitoring();
  state.settings = {
    enabled: true,
    emailEnabled: true,
    thresholdPercent: 80,
    recipient: "admin@example.test",
  };
  let configVersion = 1;
  const alerts: string[] = [];
  const repository = {
    delivery: jest.fn(() => Promise.resolve(null)),
    read: jest.fn(() => Promise.resolve(structuredClone(state))),
    change: jest.fn(
      (
        _id: string,
        expected: number | null,
        decide: (
          state: ProviderMonitoringStored,
        ) => ProviderMonitoringStored | null,
        alert?: { id: string },
      ) => {
        if (expected !== null && expected !== configVersion)
          return Promise.resolve(null);
        const next = decide(structuredClone(state));
        if (!next) return Promise.resolve(null);
        state = next;
        if (alert && next.alertId === alert.id) alerts.push(alert.id);
        return Promise.resolve(structuredClone(next));
      },
    ),
  };
  const configuration = {
    refresh: jest.fn(() => Promise.resolve()),
    view: () => ({
      version: configVersion,
      connections: [{ ...connection, name: "Test provider" }],
    }),
    runtime: () => ({ version: configVersion, connections: [connection] }),
  };
  const checkAccount = jest.fn<() => Promise<AiProviderAccount>>(() =>
    Promise.resolve(account(80)),
  );
  const registry = new AiProviderAdapterRegistry([
    { providerType: AI_PROVIDER_TYPES.teamSoclo, checkAccount },
  ]);
  const service = new AiProviderMonitoringService(
    configuration as unknown as AiConfigurationService,
    registry,
    repository as unknown as AiProviderMonitoringRepository,
  );
  return {
    service,
    registry,
    alerts,
    checkAccount,
    configuration,
    repository,
    state: () => structuredClone(state),
    setState: (next: ProviderMonitoringStored) => {
      state = next;
    },
    rotate: () => {
      configVersion++;
    },
  };
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-06T00:00:00Z"));
});
afterEach(() => {
  jest.useRealTimers();
});
describe("provider monitoring", () => {
  it("does not resend after constructing a replacement service instance", async () => {
    const t = fixture();
    await t.service.tick();
    jest.advanceTimersByTime(61_000);
    const replacement = new AiProviderMonitoringService(
      t.configuration as unknown as AiConfigurationService,
      t.registry,
      t.repository as unknown as AiProviderMonitoringRepository,
    );
    await replacement.tick();
    expect(t.alerts).toHaveLength(1);
  });

  it.each([0, 79, 80, 95])(
    "alerts only at/above 80 percent (%s)",
    async (percent) => {
      const t = fixture();
      t.checkAccount.mockResolvedValue(account(percent));
      await t.service.tick();
      expect(t.alerts).toHaveLength(percent >= 80 ? 1 : 0);
    },
  );
  it("never interprets missing quota as exhausted", async () => {
    const t = fixture();
    t.checkAccount.mockResolvedValue(account(null));
    await t.service.tick();
    expect(t.alerts).toHaveLength(0);
  });
  it("deduplicates after repeat ticks and process restart", async () => {
    const t = fixture();
    await t.service.tick();
    jest.advanceTimersByTime(61_000);
    await t.service.tick();
    expect(t.alerts).toHaveLength(1);
    expect(t.checkAccount).toHaveBeenCalledTimes(2);
  });
  it("rearms after topup falls below threshold", async () => {
    const t = fixture();
    await t.service.tick();
    jest.advanceTimersByTime(61_000);
    t.checkAccount.mockResolvedValue(account(20));
    await t.service.tick();
    jest.advanceTimersByTime(61_000);
    t.checkAccount.mockResolvedValue(account(90));
    await t.service.tick();
    expect(t.alerts).toHaveLength(2);
  });
  it("skips disabled policies and future leases", async () => {
    const t = fixture();
    t.setState({
      ...t.state(),
      settings: { ...t.state().settings, enabled: false },
    });
    await t.service.tick();
    expect(t.checkAccount).not.toHaveBeenCalled();
    t.setState({
      ...t.state(),
      settings: { ...t.state().settings, enabled: true },
      lease: "other",
      leaseUntil: new Date(Date.now() + 60_000).toISOString(),
    });
    await t.service.tick();
    expect(t.checkAccount).not.toHaveBeenCalled();
    jest.advanceTimersByTime(61_000);
    await t.service.tick();
    expect(t.checkAccount).toHaveBeenCalledTimes(1);
  });
  it("drops results when config rotates during HTTP", async () => {
    const t = fixture();
    t.checkAccount.mockImplementation(() => {
      t.rotate();
      return Promise.resolve(account(90));
    });
    await t.service.tick();
    expect(t.alerts).toHaveLength(0);
    expect(t.state().account).toBeNull();
  });
  it("drops results when settings change during HTTP", async () => {
    const t = fixture();
    t.checkAccount.mockImplementation(() => {
      t.setState({
        ...t.state(),
        lease: null,
        settings: { ...t.state().settings, enabled: false },
      });
      return Promise.resolve(account(90));
    });
    await t.service.tick();
    expect(t.alerts).toHaveLength(0);
    expect(t.state().account).toBeNull();
  });
  it("retains successful evidence on error without generating another email", async () => {
    const t = fixture();
    await t.service.tick();
    jest.advanceTimersByTime(61_000);
    t.checkAccount.mockRejectedValue(
      new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.rateLimited, 180),
    );
    await t.service.tick();
    expect(t.state().account?.quota?.usedPercent).toBe(80);
    expect(t.state().lastError).toBe(AI_PROVIDER_ERROR_CODES.rateLimited);
    expect(t.alerts).toHaveLength(1);
    expect(Date.parse(t.state().nextCheckAt!) - Date.now()).toBe(180_000);
  });
  it("does not expose credential fingerprints or lease tokens", async () => {
    const t = fixture();
    await t.service.tick();
    const view = await t.service.view(connection.id, "corr");
    expect(view).not.toHaveProperty("generation");
    expect(view).not.toHaveProperty("lease");
    expect(view.account?.quota?.usedPercent).toBe(80);
  });
  it("does not rearm unchanged settings saves", async () => {
    const t = fixture();
    await t.service.tick();
    await t.service.save(
      connection.id,
      { version: 0, settings: t.state().settings },
      "corr",
    );
    jest.advanceTimersByTime(61_000);
    await t.service.tick();
    expect(t.alerts).toHaveLength(1);
  });
  it("rejects stale settings writes", async () => {
    const t = fixture();
    await expect(
      t.service.save(
        connection.id,
        { version: 7, settings: t.state().settings },
        "corr",
      ),
    ).rejects.toThrow();
    expect(t.state().version).toBe(0);
  });
});
