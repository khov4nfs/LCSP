import { afterEach, describe, it, expect, jest } from "@jest/globals";
import { AiProviderMonitoringRunner } from "./ai-provider-monitoring.runner.js";
import type { AiProviderMonitoringService } from "../application/services/ai-provider-monitoring.service.js";
import type { AiProviderAlertService } from "../application/services/ai-provider-alert.service.js";
afterEach(() => {
  jest.useRealTimers();
});
function fixture() {
  const monitoring = { tick: jest.fn(() => Promise.resolve()) };
  const alerts = { deliver: jest.fn(() => Promise.resolve()) };
  return {
    monitoring,
    alerts,
    runner: new AiProviderMonitoringRunner(
      monitoring as unknown as AiProviderMonitoringService,
      alerts as unknown as AiProviderAlertService,
    ),
  };
}
describe("API-owned provider monitoring timer", () => {
  it("runs once per minute and stops its own timer on module shutdown", async () => {
    jest.useFakeTimers();
    const t = fixture();
    t.runner.onModuleInit();
    await jest.advanceTimersByTimeAsync(59_999);
    expect(t.monitoring.tick).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(t.monitoring.tick).toHaveBeenCalledTimes(1);
    expect(t.alerts.deliver).toHaveBeenCalledTimes(1);
    t.runner.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(t.monitoring.tick).toHaveBeenCalledTimes(1);
  });
  it("does not overlap when a previous tick is still running", async () => {
    const t = fixture();
    let finish: () => void = () => undefined;
    t.monitoring.tick.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const running = t.runner.run();
    await t.runner.run();
    expect(t.monitoring.tick).toHaveBeenCalledTimes(1);
    finish();
    await running;
    expect(t.alerts.deliver).toHaveBeenCalledTimes(1);
  });
  it("still dispatches durable email retries when polling fails", async () => {
    const t = fixture();
    t.monitoring.tick.mockRejectedValue(new Error("test failure"));
    await t.runner.run();
    expect(t.alerts.deliver).toHaveBeenCalledTimes(1);
  });
});
