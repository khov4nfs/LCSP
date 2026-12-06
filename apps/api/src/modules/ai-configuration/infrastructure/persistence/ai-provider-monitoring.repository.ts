import { fromPrismaOutboxStatus } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { OUTBOX_STATUSES } from "@lcsp/contracts/outbox";
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  AI_CONFIGURATION_ID,
  AI_PROVIDER_MONITORING_ID,
  AI_PROVIDER_EVENTS,
} from "@lcsp/contracts/shared";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  applyProviderMonitoringDefaults,
  providerMonitoringStoredSchema,
  newProviderMonitoring,
  type ProviderMonitoringStored,
} from "../schemas/ai-provider-monitoring.schema.js";

@Injectable()
export class AiProviderMonitoringRepository {
  constructor(private readonly prisma: PrismaService) {}
  /**
   * Business purpose: Distinguish queued quota alerts from SMTP-acknowledged, retrying or failed delivery.
   * Business rules:
   * - The outbox event and connection must both match; no payload, recipient or fingerprint is exposed.
   * Execution flow:
   * 1. Read the dedicated event receipt and project bounded delivery metadata.
   * Failure cases:
   * - Missing or unrelated receipts return null rather than a false sent status.
   * Side effects:
   * - Read-only outbox lookup.
   */
  async delivery(connectionId: string, alertId: string) {
    const row = await this.prisma.outboxMessage.findFirst({
      where: {
        id: alertId,
        aggregateId: connectionId,
        eventType: AI_PROVIDER_EVENTS.quotaAlert,
      },
      select: {
        status: true,
        attempts: true,
        publishedAt: true,
        nextAttemptAt: true,
      },
    });
    return row
      ? {
          status: fromPrismaOutboxStatus(row.status),
          attempts: row.attempts,
          sentAt: row.publishedAt?.toISOString() ?? null,
          nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
        }
      : null;
  }
  /**
   * Business purpose: Read a connection's independent monitoring state without changing runtime settings.
   * Business rules:
   * - Only the fixed monitoring prefix is accessed; absent settings default to disabled.
   * Execution flow:
   * 1. Read and validate the dedicated row, or return disabled defaults.
   * Failure cases:
   * - Corrupt state or database failures propagate without inventing quota values.
   * Side effects:
   * - Read-only database access.
   */
  async read(id: string): Promise<ProviderMonitoringStored> {
    const row = await this.prisma.aiConfiguration.findUnique({
      where: { id: `${AI_PROVIDER_MONITORING_ID}:${id}` },
    });
    return row
      ? applyProviderMonitoringDefaults(
          providerMonitoringStoredSchema.parse(row.data),
        )
      : newProviderMonitoring();
  }
  /**
   * Business purpose: Serialize monitoring decisions and optionally enqueue one durable quota alert.
   * Business rules:
   * - Lock runtime authority before monitoring state; optional expected configuration version fences rotation/deletion.
   * - External HTTP and SMTP must run outside this short transaction.
   * Execution flow:
   * 1. Lock saved configuration and create/lock the dedicated state row.
   * 2. Apply the caller's decision and persist state with an optional outbox message atomically.
   * Failure cases:
   * - Changed runtime versions return null; rejected decisions make no changes; storage failures roll back.
   * Side effects:
   * - Updates only monitoring metadata and optionally one OutboxMessage; never changes SYSTEM_AI.
   */
  async change(
    id: string,
    expectedConfigVersion: number | null,
    decide: (
      state: ProviderMonitoringStored,
    ) => ProviderMonitoringStored | null,
    alert?: { id: string; payload: Prisma.InputJsonObject },
  ): Promise<ProviderMonitoringStored | null> {
    return this.prisma.$transaction(async (tx) => {
      // The shared row lock makes key/configuration changes and snapshot acceptance an ordered decision.
      const authority = await tx.$queryRaw<
        { version: number }[]
      >`SELECT version FROM "AiConfiguration" WHERE id=${AI_CONFIGURATION_ID} FOR SHARE`;
      if (
        expectedConfigVersion !== null &&
        authority[0]?.version !== expectedConfigVersion
      )
        return null;
      const rowId = `${AI_PROVIDER_MONITORING_ID}:${id}`;
      const initial = JSON.stringify(newProviderMonitoring());
      await tx.$executeRaw`INSERT INTO "AiConfiguration" (id,version,data,"updatedAt") VALUES (${rowId},1,${initial}::jsonb,clock_timestamp()) ON CONFLICT(id) DO NOTHING`;
      const rows = await tx.$queryRaw<
        { data: unknown }[]
      >`SELECT data FROM "AiConfiguration" WHERE id=${rowId} FOR UPDATE`;
      const next = decide(
        applyProviderMonitoringDefaults(
          providerMonitoringStoredSchema.parse(rows[0]?.data),
        ),
      );
      if (!next) return null;
      const json = JSON.stringify(providerMonitoringStoredSchema.parse(next));
      await tx.$executeRaw`UPDATE "AiConfiguration" SET data=${json}::jsonb,version=version+1,"updatedAt"=clock_timestamp() WHERE id=${rowId}`;
      if (alert && next.alertId === alert.id)
        await tx.outboxMessage.upsert({
          where: { id: alert.id },
          update: {},
          create: {
            id: alert.id,
            aggregateType: "NOTIFICATION",
            aggregateId: id,
            eventType: AI_PROVIDER_EVENTS.quotaAlert,
            payload: alert.payload,
          },
        });
      return next;
    });
  }
  /**
   * Business purpose: Lease a bounded batch of durable provider alerts without holding locks during SMTP.
   * Business rules:
   * - Only this module's local event is claimed; expired claims become eligible after two minutes.
   * Execution flow:
   * 1. Atomically select due rows with skip-locked and reserve their next-attempt timestamp.
   * Failure cases:
   * - Concurrent publishers receive disjoint rows; a crashed sender's lease expires.
   * Side effects:
   * - Updates outbox retry leases only; sends no mail inside the transaction.
   */
  async claimAlerts() {
    return this.prisma.$queryRaw<
      {
        id: string;
        aggregateId: string;
        payload: unknown;
        attempts: number;
        nextAttemptAt: Date;
      }[]
    >`
   WITH due AS (SELECT id FROM "OutboxMessage" WHERE "eventType"=${AI_PROVIDER_EVENTS.quotaAlert}
    AND status IN ('PENDING','FAILED') AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= (clock_timestamp() AT TIME ZONE 'UTC'))
    ORDER BY "createdAt" LIMIT 5 FOR UPDATE SKIP LOCKED)
   UPDATE "OutboxMessage" m SET status='FAILED',"lastAttemptAt"=(clock_timestamp() AT TIME ZONE 'UTC'),
    "nextAttemptAt"=date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC')+interval '2 minutes'
    FROM due WHERE m.id=due.id RETURNING m.id,m."aggregateId",m.payload,m.attempts,m."nextAttemptAt"`;
  }
  /**
   * Business purpose: Record delivery acknowledgement or bounded retry without overwriting another sender's lease.
   * Business rules:
   * - Only the exact claimed timestamp may finish; five SMTP failures enter DLQ, and obsolete alerts are cancelled.
   * Execution flow:
   * 1. Match the lease and persist the terminal or retry outcome.
   * Failure cases:
   * - Lost leases update no rows; SMTP failures store a bounded code rather than provider or recipient details.
   * Side effects:
   * - Updates one outbox receipt; never credits a wallet or invokes SMTP.
   */
  async finishAlert(
    row: { id: string; nextAttemptAt: Date; attempts: number },
    sent: boolean,
    obsolete = false,
  ) {
    const attempts = row.attempts + (sent || obsolete ? 0 : 1);
    const status = obsolete
      ? OUTBOX_STATUSES.cancelled
      : sent
        ? OUTBOX_STATUSES.published
        : attempts >= 5
          ? OUTBOX_STATUSES.dlq
          : OUTBOX_STATUSES.failed;
    const retry = new Date(
      Date.now() + Math.min(30 * 60_000, 60_000 * 2 ** attempts),
    );
    await this.prisma
      .$executeRaw`UPDATE "OutboxMessage" SET status=${status}::"OutboxStatus",attempts=${attempts},
   "publishedAt"=${sent ? new Date() : null},"errorMessage"=${sent || obsolete ? null : "AI_PROVIDER_ALERT_DELIVERY_FAILED"},
   "nextAttemptAt"=${sent || obsolete || attempts >= 5 ? null : retry}
   WHERE id=${row.id} AND "eventType"=${AI_PROVIDER_EVENTS.quotaAlert} AND "nextAttemptAt"=${row.nextAttemptAt}`;
  }
}
