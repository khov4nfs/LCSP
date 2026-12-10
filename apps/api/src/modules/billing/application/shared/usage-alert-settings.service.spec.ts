import { describe, it, expect, jest } from "@jest/globals";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  DEFAULT_USAGE_ALERT_SETTINGS,
  USAGE_ALERT_SETTINGS_ID,
} from "@lcsp/contracts/billing";
import { UsageAlertSettingsService } from "./usage-alert-settings.service.js";
import { AdminUsageController } from "../../presentation/http/admin-usage.controller.js";
import { RBAC_METADATA_KEY } from "../../../../platform/rbac/decorators/rbac-metadata.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { UsageAnalyticsReader } from "./usage-analytics.reader.js";
describe("Dashboard warning policy", () => {
  it("keeps policy endpoints protected by Admin RBAC", () => {
    expect(
      (
        Reflect.getMetadata(RBAC_METADATA_KEY, AdminUsageController) as {
          roles: string[];
        }
      ).roles,
    ).toEqual([AUTH_USER_ROLES.admin]);
  });
  it("reads daily totals using database UTC clock and disabled defaults", async () => {
    const db = {
      aiConfiguration: {
        findUnique: jest.fn<() => Promise<null>>().mockResolvedValue(null),
      },
      $queryRaw: jest
        .fn<() => Promise<unknown[]>>()
        .mockResolvedValue([{ now: new Date("2026-12-04T10:00:00Z") }]),
    };
    const reader = {
      read: jest
        .fn<(input: unknown) => Promise<unknown>>()
        .mockResolvedValue({ summary: { calls: 0 } }),
    };
    const result = await new UsageAlertSettingsService(
      db as unknown as PrismaService,
      reader as unknown as UsageAnalyticsReader,
    ).overview();
    expect(result.settings.enabled).toBe(false);
    expect(result.from).toBe("2026-12-04T00:00:00.000Z");
    expect(reader.read).toHaveBeenCalledWith(
      expect.objectContaining({
        pageSize: 1,
        from: result.from,
        to: result.to,
      }),
    );
  });
  it.each([0, 1])(
    "uses isolated settings key and rejects stale version when write count=%s",
    async (count) => {
      const write = jest.fn<() => Promise<number>>().mockResolvedValue(count);
      const service = new UsageAlertSettingsService(
        { $executeRaw: write } as unknown as PrismaService,
        {} as UsageAnalyticsReader,
      );
      if (count)
        expect(
          await service.save(
            { ...DEFAULT_USAGE_ALERT_SETTINGS, version: 2 },
            "test-policy",
          ),
        ).toMatchObject({ version: 3, enabled: false });
      else
        await expect(
          service.save(
            { ...DEFAULT_USAGE_ALERT_SETTINGS, version: 2 },
            "test-policy",
          ),
        ).rejects.toMatchObject({ status: 409 });
      expect(write.mock.calls.length).toBe(1);
      expect(JSON.stringify(write.mock.calls)).toContain(
        USAGE_ALERT_SETTINGS_ID,
      );
    },
  );
});

import {
  computeAlertNotificationStep,
  evaluateUsageAlertNotifications,
} from "./usage-alert-notifier.js";

describe("Usage alert recurring +5% email notifications", () => {
  it("triggers at threshold (step 0) and repeats every +5% without duplicating same step", () => {
    expect(computeAlertNotificationStep(99.9, 100)).toBeNull();
    expect(computeAlertNotificationStep(100, 100)).toBe(0);
    expect(computeAlertNotificationStep(104.9, 100)).toBe(0);
    expect(computeAlertNotificationStep(105, 100)).toBe(1);
    expect(computeAlertNotificationStep(110, 100)).toBe(2);

    // Error rate: threshold 10% -> 10% is step 0, 15% is step 1
    expect(computeAlertNotificationStep(9.9, 10)).toBeNull();
    expect(computeAlertNotificationStep(10, 10)).toBe(0);
    expect(computeAlertNotificationStep(15, 10)).toBe(1);
  });

  it("evaluates pending notifications only when step advances", () => {
    const settings = {
      ...DEFAULT_USAGE_ALERT_SETTINGS,
      enabled: true,
      dailyTokenLimit: "1000",
      dailyCreditLimit: "100",
      errorRateLimit: 10,
    };
    const today = {
      calls: 100,
      failedAttempts: 15, // 15% -> step 1 (threshold 10% + 5%)
      tokens: { totalTokens: { known: "1050", unknownInvocations: 0 } }, // 105% -> step 1
      debitedMicrocredits: "100000000", // 100 credits -> 100% -> step 0
    };
    const pending = evaluateUsageAlertNotifications(settings, today, {
      token: 0, // already notified at 100%, now at 105% -> should notify step 1
      cost: 0, // already notified at 100%, still at 100% -> skip
    });
    expect(pending.map((item) => [item.kind, item.step])).toEqual([
      ["token", 1],
      ["errorRate", 1],
    ]);
  });

  it("dispatches email once per +5% step and persists UTC daily notified state", async () => {
    const sendMail = jest
      .fn<() => Promise<void>>()
      .mockResolvedValue(undefined);
    const queryRaw = jest
      .fn<() => Promise<Array<{ data: Record<string, number> }>>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ data: { token: 0 } }]);
    const executeRaw = jest.fn<() => Promise<number>>().mockResolvedValue(1);
    const service = new UsageAlertSettingsService(
      {
        $queryRaw: queryRaw,
        $executeRaw: executeRaw,
      } as unknown as PrismaService,
      {} as UsageAnalyticsReader,
      { sendMail },
    );

    const settings = {
      ...DEFAULT_USAGE_ALERT_SETTINGS,
      enabled: true,
      dailyTokenLimit: "1000",
    };
    const baseToday = {
      calls: 10,
      failedAttempts: 0,
      tokens: { totalTokens: { known: "1000", unknownInvocations: 0 } },
      debitedMicrocredits: "0",
    };

    // First call at 100% -> sends email for step 0
    await service.dispatchPendingAlerts(
      settings,
      baseToday,
      "admin@lcsp.local",
      new Date("2026-12-11T00:00:00Z"),
    );
    expect(sendMail).toHaveBeenCalledTimes(1);

    // Second call still at 100% (step 0 already persisted) -> does not resend
    await service.dispatchPendingAlerts(
      settings,
      baseToday,
      "admin@lcsp.local",
      new Date("2026-12-11T00:05:00Z"),
    );
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("returns null for non-finite inputs or non-positive stepPercent and ignores malformed debitedMicrocredits", () => {
    expect(computeAlertNotificationStep(Number.NaN, 100)).toBeNull();
    expect(
      computeAlertNotificationStep(Number.POSITIVE_INFINITY, 100),
    ).toBeNull();
    expect(computeAlertNotificationStep(105, 100, 0)).toBeNull();
    expect(computeAlertNotificationStep(105, 100, -5)).toBeNull();

    const settings = {
      ...DEFAULT_USAGE_ALERT_SETTINGS,
      enabled: true,
      dailyTokenLimit: "1000",
      dailyCreditLimit: "100",
    };
    const pending = evaluateUsageAlertNotifications(
      settings,
      {
        calls: 10,
        failedAttempts: 0,
        tokens: { totalTokens: { known: "1000", unknownInvocations: 0 } },
        debitedMicrocredits: "not-a-number",
      },
      {},
    );
    expect(pending.map((item) => item.kind)).toEqual(["token"]);
  });

  it("persists already-sent alert steps even if a subsequent sendMail fails", async () => {
    const sendMail = jest
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("SMTP down"));
    const queryRaw = jest
      .fn<() => Promise<Array<{ data: Record<string, number> }>>>()
      .mockResolvedValue([]);
    const executeRaw = jest.fn<() => Promise<number>>().mockResolvedValue(1);
    const service = new UsageAlertSettingsService(
      {
        $queryRaw: queryRaw,
        $executeRaw: executeRaw,
      } as unknown as PrismaService,
      {} as UsageAnalyticsReader,
      { sendMail },
    );

    const settings = {
      ...DEFAULT_USAGE_ALERT_SETTINGS,
      enabled: true,
      dailyTokenLimit: "1000",
      errorRateLimit: 10,
    };
    await expect(
      service.dispatchPendingAlerts(
        settings,
        {
          calls: 10,
          failedAttempts: 2, // 20% -> errorRate step 2
          tokens: { totalTokens: { known: "1000", unknownInvocations: 0 } }, // 100% -> token step 0
          debitedMicrocredits: "0",
        },
        "admin@lcsp.local",
        new Date("2026-12-11T00:00:00Z"),
      ),
    ).rejects.toThrow("SMTP down");

    // Token step 0 must still be persisted even though errorRate sendMail failed.
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(executeRaw.mock.calls[0]).toContain('{"token":0}');
  });
});
