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
