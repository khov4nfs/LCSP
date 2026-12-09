import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { ConfigService } from "@nestjs/config";
import {
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_RUN_COMMAND,
  LEGAL_DISCOVERY_SOURCES,
  runCommandPayloadSchema,
} from "@lcsp/contracts/legal-discovery";
import { OUTBOX_AGGREGATE_TYPES } from "@lcsp/contracts/outbox";

import type { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { LegalDiscoveryScheduler } from "./legal-discovery-scheduler.service.js";

const HOUR = 3_600_000;
type Enqueue = (input: Record<string, unknown>) => Promise<string>;

const job = (enabled: boolean, intervalMs: number) => ({ enabled, intervalMs });
const configWith = (over: {
  enabled?: boolean;
  jobs?: Partial<Record<string, { enabled: boolean; intervalMs: number }>>;
}) => ({
  enabled: over.enabled ?? true,
  jobs: {
    congBaoDiscover: job(true, 6 * HOUR),
    congBaoCheckLibrary: job(false, 24 * HOUR),
    vbplDiscover: job(false, 24 * HOUR),
    vbplCheckLibrary: job(true, 24 * HOUR),
    ...over.jobs,
  },
});

function build(legalDiscovery: ReturnType<typeof configWith>) {
  const enqueue = jest.fn<Enqueue>().mockResolvedValue("outbox-id");
  const scheduler = new LegalDiscoveryScheduler(
    { enqueue } as unknown as OutboxRepository,
    { get: () => legalDiscovery } as unknown as ConfigService,
  );
  return { scheduler, enqueue };
}

describe("LegalDiscoveryScheduler", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("tick enqueues the discovery command with source and job kind", async () => {
    const { scheduler, enqueue } = build(configWith({}));
    await scheduler.tick(
      LEGAL_DISCOVERY_SOURCES.congBao,
      LEGAL_DISCOVERY_JOB_KINDS.discover,
      new Date("2026-12-09T06:00:00Z"),
    );
    expect(enqueue).toHaveBeenCalledTimes(1);
    const message = enqueue.mock.calls[0][0];
    expect(message.eventType).toBe(LEGAL_DISCOVERY_RUN_COMMAND);
    expect(message.aggregateType).toBe(OUTBOX_AGGREGATE_TYPES.legalSource);
    expect(message.aggregateId).toBe("CONG_BAO:DISCOVER");
    expect(runCommandPayloadSchema.parse(message.payload)).toEqual({
      source: "CONG_BAO",
      jobKind: "DISCOVER",
    });
  });

  it("two ticks in the same interval bucket share one idempotency key", async () => {
    const { scheduler, enqueue } = build(configWith({}));
    const source = LEGAL_DISCOVERY_SOURCES.congBao;
    const kind = LEGAL_DISCOVERY_JOB_KINDS.discover;
    await scheduler.tick(source, kind, new Date("2026-12-09T06:00:00Z"));
    await scheduler.tick(source, kind, new Date("2026-12-09T08:59:00Z"));
    await scheduler.tick(source, kind, new Date("2026-12-09T13:00:00Z"));
    const keys = enqueue.mock.calls.map((call) => call[0].idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("a tick that fails does not stop the next tick", async () => {
    const { scheduler, enqueue } = build(configWith({}));
    enqueue.mockRejectedValueOnce(new Error("db down"));
    const when = new Date("2026-12-09T06:00:00Z");
    const source = LEGAL_DISCOVERY_SOURCES.congBao;
    const kind = LEGAL_DISCOVERY_JOB_KINDS.discover;
    await expect(scheduler.tick(source, kind, when)).resolves.toBeUndefined();
    await scheduler.tick(source, kind, new Date(when.getTime() + 6 * HOUR));
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it("onModuleInit starts no timer and enqueues nothing when discovery is disabled", () => {
    const { scheduler, enqueue } = build(configWith({ enabled: false }));
    scheduler.onModuleInit();
    expect(jest.getTimerCount()).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("onModuleInit schedules only the enabled jobs and runs each once immediately", () => {
    const { scheduler, enqueue } = build(configWith({}));
    scheduler.onModuleInit();
    expect(jest.getTimerCount()).toBe(2);
    const sent = enqueue.mock.calls.map((call) => call[0].aggregateId);
    expect(sent.sort()).toEqual(["CONG_BAO:DISCOVER", "VBPL:CHECK_LIBRARY"]);
  });

  it("repeats a job on its own interval", async () => {
    const { scheduler, enqueue } = build(configWith({}));
    scheduler.onModuleInit();
    enqueue.mockClear();
    await jest.advanceTimersByTimeAsync(6 * HOUR);
    const sent = enqueue.mock.calls.map((call) => call[0].aggregateId);
    expect(sent).toEqual(["CONG_BAO:DISCOVER"]);
  });

  it("onModuleDestroy clears every timer", () => {
    const { scheduler } = build(configWith({}));
    scheduler.onModuleInit();
    scheduler.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
  });
});
