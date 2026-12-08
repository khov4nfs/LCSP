import { Injectable } from "@nestjs/common";
import {
  DEFAULT_USAGE_ALERT_SETTINGS,
  USAGE_ALERT_SETTINGS_ID,
  usageAlertSettingsSchema,
  BILLING_ERROR_CODES,
  type UsageAlertSettings,
} from "@lcsp/contracts/billing";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { UsageAnalyticsReader } from "./usage-analytics.reader.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
@Injectable()
export class UsageAlertSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: UsageAnalyticsReader,
  ) {}
  /**
   * Business purpose: Load shared dashboard alert thresholds together with system usage for the current UTC day.
   * Business rules:
   * - Missing settings mean alerts disabled; day totals ignore report filters and pagination.
   * Execution flow: 1. Read the isolated settings document and DB clock. 2. Read UTC day usage. 3. Return validated settings and daily summary.
   * Failure cases:
   * - Invalid stored settings or database failure rejects rather than inventing a policy.
   * Side effects:
   * - Read-only settings and analytics queries; no throttling, model change or wallet mutation.
   */
  async overview() {
    // The existing JSON settings store gets a separate record, never overwriting encrypted AI credentials.
    const row = await this.prisma.aiConfiguration.findUnique({
      where: { id: USAGE_ALERT_SETTINGS_ID },
    });
    const settings = row
      ? usageAlertSettingsSchema.parse({
          ...(row.data as object),
          version: row.version,
        })
      : { ...DEFAULT_USAGE_ALERT_SETTINGS };
    const [clock] = await this.prisma.$queryRaw<
      { now: Date }[]
    >`SELECT clock_timestamp() AS now`;
    const now = clock.now;
    const from = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    ).toISOString();
    const report = await this.reader.read({
      from,
      to: now.toISOString(),
      page: 1,
      pageSize: 1,
    });
    return { settings, today: report.summary, from, to: now.toISOString() };
  }
  /**
   * Business purpose: Save Admin-approved dashboard warning thresholds without altering billing execution.
   * Business rules:
   * - Versioned compare-and-set prevents concurrent Admin edits from overwriting each other; only this isolated settings record is writable.
   * Execution flow: 1. Validate policy. 2. Atomically insert or update expected version. 3. Return the saved version.
   * Failure cases:
   * - Stale versions return concurrencyConflict; invalid data is rejected by the shared contract.
   * Side effects:
   * - Writes one settings document only; no wallet changes, notifications or enforcement.
   */
  async save(input: UsageAlertSettings, correlationId: string) {
    const parsed = usageAlertSettingsSchema.parse(input);
    const { version, ...data } = parsed;
    const json = JSON.stringify(data);
    const changed =
      version === 0
        ? await this.prisma
            .$executeRaw`INSERT INTO "AiConfiguration" (id,version,data,"updatedAt") VALUES (${USAGE_ALERT_SETTINGS_ID},1,${json}::jsonb,clock_timestamp()) ON CONFLICT (id) DO NOTHING`
        : await this.prisma
            .$executeRaw`UPDATE "AiConfiguration" SET data=${json}::jsonb,version=version+1,"updatedAt"=clock_timestamp() WHERE id=${USAGE_ALERT_SETTINGS_ID} AND version=${version}`;
    if (changed !== 1)
      throw problemException(
        BILLING_ERROR_CODES.concurrencyConflict,
        correlationId,
        { status: 409 },
      );
    return { ...data, version: version + 1 };
  }
}
