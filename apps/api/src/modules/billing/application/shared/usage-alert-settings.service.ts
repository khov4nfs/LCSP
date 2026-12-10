import { Injectable, Logger, Optional } from "@nestjs/common";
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
import {
  evaluateUsageAlertNotifications,
  type UsageAlertDaySnapshot,
  type UsageAlertNotifiedSteps,
} from "./usage-alert-notifier.js";
@Injectable()
export class UsageAlertSettingsService {
  private readonly logger = new Logger(UsageAlertSettingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: UsageAnalyticsReader,
    @Optional()
    private readonly mail?: {
      sendMail: (input: {
        to: string;
        subject: string;
        text: string;
      }) => Promise<unknown>;
    },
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
    const recipient = process.env.USAGE_ALERT_RECIPIENT_EMAIL?.trim();
    if (recipient) {
      await this.dispatchPendingAlerts(
        settings,
        report.summary,
        recipient,
        now,
      ).catch((error: unknown) => {
        this.logger.warn(
          `Failed to dispatch usage alert email: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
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

  /**
   * Business purpose: Send recurring +5% threshold alert emails without duplicating notifications for the same UTC day step.
   * Business rules:
   * - Evaluates token, cost, and errorRate thresholds; only dispatches when alerts are enabled and a new +5% step is reached.
   * - Persists last notified step per metric in an isolated daily UTC state record.
   * Execution flow: 1. Read today's notified steps. 2. Evaluate pending +5% alerts. 3. Send email and upsert updated steps.
   * Failure cases:
   * - Missing mail transport or recipient exits cleanly without mutating state.
   * Side effects:
   * - Sends alert email via MailService and upserts daily notification state in AiConfiguration.
   */
  async dispatchPendingAlerts(
    settings: UsageAlertSettings,
    today: UsageAlertDaySnapshot,
    recipientEmail: string,
    now: Date = new Date(),
  ) {
    if (!this.mail || !recipientEmail) return [];
    const utcDay = now.toISOString().slice(0, 10);
    const stateId = `${USAGE_ALERT_SETTINGS_ID}:notified:${utcDay}`;
    /**
     * Business purpose: Execute the daily alert check and persistence inside the lock scope.
     * Business rules:
     * - Reads current UTC day notified steps, dispatches only advanced +5% steps, and persists sent steps even on partial failure.
     * Execution flow: 1. Query stateId. 2. Evaluate pending alerts. 3. Send emails and persist nextSteps in finally.
     * Failure cases:
     * - Rethrows SMTP errors after persisting any already-dispatched steps.
     * Side effects:
     * - Sends alert emails and upserts daily notification state in AiConfiguration.
     */
    const runLocked = async (
      db: Pick<PrismaService, "$queryRaw" | "$executeRaw">,
    ) => {
      const rows = await db.$queryRaw<
        Array<{ data: UsageAlertNotifiedSteps }>
      >`SELECT data FROM "AiConfiguration" WHERE id=${stateId}`;
      const currentSteps: UsageAlertNotifiedSteps = rows[0]?.data ?? {};
      const pending = evaluateUsageAlertNotifications(
        settings,
        today,
        currentSteps,
      );
      if (!pending.length) return [];

      // Why: Persist the highest notified step per alert kind in finally so partial SMTP failures never cause duplicate resends.
      const nextSteps: UsageAlertNotifiedSteps = { ...currentSteps };
      let sentAny = false;
      try {
        for (const item of pending) {
          await this.mail!.sendMail({
            to: recipientEmail,
            subject: `[LCSP Usage Alert] ${item.kind} reached ${item.currentPercent.toFixed(1)}%`,
            text: `Usage alert "${item.kind}" reached ${item.currentPercent.toFixed(1)}% (threshold ${item.thresholdPercent}%, step ${item.step}).`,
          });
          nextSteps[item.kind] = item.step;
          sentAny = true;
        }
      } finally {
        if (sentAny) {
          const json = JSON.stringify(nextSteps);
          await db.$executeRaw`
            INSERT INTO "AiConfiguration" (id,version,data,"updatedAt")
            VALUES (${stateId},1,${json}::jsonb,clock_timestamp())
            ON CONFLICT (id) DO UPDATE SET data=${json}::jsonb,version="AiConfiguration".version+1,"updatedAt"=clock_timestamp()
          `;
        }
      }
      return pending;
    };

    // Why: Serialize concurrent alert checks for the same UTC day using a PostgreSQL transaction-scoped advisory lock.
    if (typeof this.prisma.$transaction === "function") {
      return this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${stateId}))`;
        return runLocked(tx);
      });
    }
    return runLocked(this.prisma);
  }
}
