import { AI_PROVIDER_EVENTS } from "@lcsp/contracts/shared";
import { isRetiredOutboxEventType } from "./retired-event-policy.js";
import { Injectable } from "@nestjs/common";
import { AssessmentDiscoveryRunStatus, Prisma } from "@prisma/client";
import {
  type OutboxAggregateType,
  OUTBOX_STATUSES,
  type OutboxMessageInput,
  type OutboxStatus,
} from "@lcsp/contracts/outbox";
import { RBAC_OUTBOX_EVENT_TYPES } from "@lcsp/contracts/rbac";
import { NOTIFICATION_OUTBOX_EVENT_TYPES } from "@lcsp/contracts/notifications";

import {
  fromPrismaOutboxAggregateType,
  fromPrismaOutboxStatus,
  toPrismaOutboxAggregateType,
  toPrismaOutboxStatus,
} from "../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../infrastructure/prisma/prisma.service.js";
import { OutboxMessageEntity } from "./outbox-message.entity.js";
import {
  ASSESSMENT_DISCOVERY_COMMAND_TYPES,
  ASSESSMENT_ROOT_COMMAND_TYPES,
  ROOT_CAPACITY_ID,
} from "@lcsp/contracts/assessment-domain";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";

export interface OutboxDlqRow {
  id: string;
  status: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  errorMessage: string | null;
}

interface OutboxRow {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  status: string;
  attempts: number;
  lastAttemptAt: Date | null;
  nextAttemptAt: Date | null;
  publishedAt: Date | null;
  errorMessage: string | null;
  createdAt: Date;
}

/**
 * Encapsulates transactional outbox persistence and delivery-state updates.
 */
@Injectable()
export class OutboxRepository {
  /**
   * Creates the repository with the application Prisma client.
   *
   * @param prisma - Prisma service used for outbox database operations.
   */
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Durably enqueue an idempotent command/event and its Root admission intent.
   * Business rules:
   * - Retired events remain forbidden; duplicate deterministic IDs must not abort the caller's transaction.
   * - Root demand commits in the same transaction as its canonical outbox command, including Continue.
   * Execution flow:
   * 1. Reject retired event types and ensure Root enqueue uses a transaction.
   * 2. Upsert the canonical message and, for a Root request, its durable admission bookkeeping.
   * Failure cases:
   * - Persistence failure rolls back both command and admission intent; duplicate enqueue never reopens consumed work.
   * Side effects:
   * - Persists outbox/admission intent only; broker delivery, Root decisions and paid calls remain separate authorities.
   */
  async enqueue(
    input: OutboxMessageInput,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    // CUTOVER fence: a retired V1 command/event must never be created again, whatever code path asks.
    if (isRetiredOutboxEventType(input.eventType))
      throw new Error(`OUTBOX_EVENT_TYPE_RETIRED: ${input.eventType}`);
    const isRoot =
      input.eventType === ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED;
    if (isRoot && !tx)
      return this.prisma.$transaction((client) => this.enqueue(input, client));
    const client = tx ?? this.prisma;
    const message = OutboxMessageEntity.create(input);

    const persisted = await client.outboxMessage.upsert({
      where: { id: message.id },
      update: {},
      create: {
        id: message.id,
        aggregateType: toPrismaOutboxAggregateType(message.aggregateType),
        aggregateId: message.aggregateId,
        eventType: message.eventType,
        payload: message.payload as Prisma.InputJsonValue,
        status: toPrismaOutboxStatus(message.status),
        attempts: message.attempts,
        createdAt: message.createdAt,
      },
    });
    if (isRoot)
      await client.assessmentRootAdmissionRequest.upsert({
        where: { commandId: message.id },
        update: {},
        create: {
          commandId: message.id,
          assessmentId: message.aggregateId,
          requestedAt: persisted.createdAt,
        },
      });

    return message.id;
  }

  /**
   * Business purpose: Publish durable events through their authorized deployment without losing broker confirmation.
   * Business rules:
   * - Legacy publishers cannot select OWNED_PENDING; isolated Assessment events require their enrolled DB login.
   * - Every retry respects its UTC backoff and row locks remain held until the publication handler finishes.
   * - A published Discovery command without a prior retry has one recovery after five minutes if its run has never been claimed.
   * - Recover the latest published Root command after five seconds, then at one-minute intervals while the assessment is active and the runtime has no delivery or slot receipt.
   * Execution flow:
   * 1. Lock a bounded, oldest-first batch of ordinary, recovery or authorized isolated deliveries with SKIP LOCKED.
   * 2. Rehydrate and handle each event in that transaction, or return null for an empty batch.
   * Failure cases:
   * - A handler/DB failure rolls back publication state; redelivery retains the original idempotency identity.
   * Side effects:
   * - Holds only the selected outbox row locks; the caller confirms broker publication before marking success.
   */
  async withPendingBatch<T>(
    batchSize: number,
    handler: (
      messages: OutboxMessageEntity[],
      tx: Prisma.TransactionClient,
    ) => Promise<T>,
  ): Promise<T | null> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<OutboxRow[]>`
        SELECT * FROM "OutboxMessage"
        WHERE (
          status = ${OUTBOX_STATUSES.pending}
          OR (
            status = ${OUTBOX_STATUSES.failed}
            -- Prisma persists DateTime as UTC in a timestamp-without-zone
            -- column. Compare against a UTC timestamp without zone to avoid
            -- treating future retries as due on servers with a non-UTC TZ.
            AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= (NOW() AT TIME ZONE 'UTC'))
          )
          OR (
            status = ${OUTBOX_STATUSES.ownedPending}
            AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= (NOW() AT TIME ZONE 'UTC'))
            AND EXISTS (
              SELECT 1 FROM "AssessmentExecutionIsolation" isolation
              WHERE isolation."assessmentId" = "OutboxMessage"."aggregateId"
                AND isolation."writerRole" = session_user
            )
          )
          OR (
            -- A broker confirm does not guarantee a Discovery lease or Root slot.
            -- A lost Root delivery stays eligible at a slower cadence until the runtime records receipt.
            status = ${OUTBOX_STATUSES.published}
            AND "publishedAt" <= (NOW() AT TIME ZONE 'UTC') - INTERVAL '5 seconds'
            AND (
              (
                "eventType" = ${ASSESSMENT_DISCOVERY_COMMAND_TYPES.DISCOVERY_REQUESTED}
                AND attempts = 0
                AND "publishedAt" <= (NOW() AT TIME ZONE 'UTC') - INTERVAL '5 minutes'
                AND EXISTS (
                  SELECT 1 FROM "AssessmentDiscoveryRun" discovery
                  WHERE discovery."assessmentId" = "OutboxMessage"."aggregateId"
                    AND discovery."assessmentId" = "OutboxMessage".payload->>'assessmentId'
                    AND discovery."runId"::text = "OutboxMessage".payload->>'runId'
                    AND discovery.status::text = ${AssessmentDiscoveryRunStatus.QUEUED}
                    AND discovery."startedAt" IS NULL
                )
              )
              OR (
                "eventType" = ${ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED}
                AND (
                  attempts = 0
                  OR "publishedAt" <= (NOW() AT TIME ZONE 'UTC') - INTERVAL '1 minute'
                )
                AND EXISTS (
                  SELECT 1 FROM "AssessmentRootAdmissionRequest" admission
                  JOIN "Assessment" assessment ON assessment.id = admission."assessmentId"
                  WHERE admission."commandId" = "OutboxMessage".id
                    AND admission."assessmentId" = "OutboxMessage"."aggregateId"
                    AND assessment."lifecycleState"::text = ${ASSESSMENT_LIFECYCLE_STATES.ACTIVE}
                    AND admission."admittedRunId" IS NULL
                    AND admission."deliveredAt" IS NULL
                    AND admission."completedAt" IS NULL
                    -- Match admission's canonical ordering so a newer command fences old retries.
                    AND NOT EXISTS (
                      SELECT 1 FROM "OutboxMessage" newer
                      WHERE newer."aggregateType" = "OutboxMessage"."aggregateType"
                        AND newer."aggregateId" = admission."assessmentId"
                        AND newer."eventType" = "OutboxMessage"."eventType"
                        AND (newer."createdAt", newer.id) > ("OutboxMessage"."createdAt", "OutboxMessage".id)
                    )
                    AND NOT EXISTS (
                      SELECT 1 FROM "AssessmentRootExecutionSlot" slot
                      WHERE slot."commandId" = admission."commandId"
                    )
                )
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM "AssessmentExecutionIsolation" isolation
              WHERE isolation."assessmentId" = "OutboxMessage"."aggregateId"
            )
          )
        )
          AND "eventType" <> ${RBAC_OUTBOX_EVENT_TYPES.authorizationDecisionAuditFallback}
          AND "eventType" <> ${NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail}
          -- Provider quota emails have their own short DB lease; they must never escape to RabbitMQ.
          AND "eventType" <> ${AI_PROVIDER_EVENTS.quotaAlert}
        ORDER BY "createdAt" ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `;

      if (rows.length === 0) {
        return null;
      }

      const messages = rows.map((row) =>
        OutboxMessageEntity.fromPersistence({
          ...row,
          aggregateType: row.aggregateType as OutboxAggregateType,
          payload: row.payload as Record<string, unknown>,
          status: row.status as OutboxStatus,
        }),
      );

      return handler(messages, tx);
    });
  }

  /**
   * Business purpose: Recover one bounded batch of local-only events independently from broker delivery backlog.
   * Business rules:
   * - Only the requested event type is locked; retry eligibility and SKIP LOCKED semantics match ordinary delivery.
   * Execution flow:
   * 1. Select eligible rows for the exact local event type under oldest-first row locks.
   * 2. Rehydrate the rows and invoke the handler in the same transaction.
   * Failure cases:
   * - Handler or persistence failure rolls back the local batch without affecting broker-bound messages.
   * Side effects:
   * - Holds and updates only the selected local-event outbox rows in one database transaction.
   */
  async withPendingBatchByEventType<T>(
    eventType: string,
    batchSize: number,
    handler: (
      messages: OutboxMessageEntity[],
      tx: Prisma.TransactionClient,
    ) => Promise<T>,
  ): Promise<T | null> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<OutboxRow[]>`
        SELECT * FROM "OutboxMessage"
        WHERE "eventType" = ${eventType}
          AND (
            status = ${OUTBOX_STATUSES.pending}
            OR (
              status = ${OUTBOX_STATUSES.failed}
              AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= (NOW() AT TIME ZONE 'UTC'))
            )
          )
        ORDER BY "createdAt" ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `;
      if (rows.length === 0) return null;
      const messages = rows.map((row) =>
        OutboxMessageEntity.fromPersistence({
          ...row,
          aggregateType: row.aggregateType as OutboxAggregateType,
          payload: row.payload as Record<string, unknown>,
          status: row.status as OutboxStatus,
        }),
      );
      return handler(messages, tx);
    });
  }

  /**
   * Business purpose: Claim due outbox messages for a single event type with a short DB transaction lease so slow external I/O (e.g., SMTP) runs outside any open Prisma interactive transaction.
   *
   * Business rules:
   * - Selects `PENDING` rows or retryable `FAILED` rows whose `nextAttemptAt` is due, ordered FIFO by `createdAt`.
   * - Transitions claimed rows to `FAILED` with a future lease `nextAttemptAt` without incrementing `attempts` so concurrent pollers skip them while in flight and worker crashes recover cleanly when the lease expires.
   * - Preserves ascending `createdAt` order on returned entities so downstream coalescing selects the latest payload deterministically.
   *
   * Execution flow:
   * 1. Compute positive bounded lease duration in whole seconds.
   * 2. Run a short `$transaction` executing `SELECT ... FOR UPDATE SKIP LOCKED` + `UPDATE ... RETURNING m.*`.
   * 3. Sort returned rows by `createdAt` ascending and map them into `OutboxMessageEntity` instances.
   *
   * Failure cases:
   * - Returns `[]` when no due rows match; Postgres errors abort only the short claim transaction before any external side effect occurs.
   *
   * Side effects:
   * - Updates claimed `OutboxMessage` rows (`status`, `lastAttemptAt`, `nextAttemptAt`) inside a short committed transaction.
   */
  async claimPendingBatchByEventType(
    eventType: string,
    batchSize: number,
    leaseMs: number,
  ): Promise<OutboxMessageEntity[]> {
    const leaseSeconds = Math.max(1, Math.ceil(leaseMs / 1000));
    const failedStatus = toPrismaOutboxStatus(OUTBOX_STATUSES.failed);
    const pendingStatus = toPrismaOutboxStatus(OUTBOX_STATUSES.pending);

    // Why: Running SMTP/network I/O inside Prisma's 5s interactive `$transaction` risks `P2028` transaction timeouts after email delivery already succeeded, rolling `status` back to `PENDING` and sending duplicate emails.
    // How: Claim eligible rows under `FOR UPDATE SKIP LOCKED` in a <5ms commit with a temporary `nextAttemptAt` lease while leaving `attempts` unchanged, then deliver outside any DB lock.
    // Invariant: Lease expiration restores eligibility automatically on crash without burning retry attempts or holding locks across external I/O.
    const rows = await this.prisma.$transaction(async (tx) => {
      return tx.$queryRaw<OutboxRow[]>`
        WITH due AS (
          SELECT id
          FROM "OutboxMessage"
          WHERE "eventType" = ${eventType}
            AND (
              status = CAST(${pendingStatus} AS "OutboxStatus")
              OR (
                status = CAST(${failedStatus} AS "OutboxStatus")
                AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= (NOW() AT TIME ZONE 'UTC'))
              )
            )
          ORDER BY "createdAt" ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE "OutboxMessage" AS m
        SET
          status = CAST(${failedStatus} AS "OutboxStatus"),
          "lastAttemptAt" = (NOW() AT TIME ZONE 'UTC'),
          "nextAttemptAt" = (NOW() AT TIME ZONE 'UTC') + (${leaseSeconds} * INTERVAL '1 second')
        FROM due
        WHERE m.id = due.id
        RETURNING m.*
      `;
    });

    const sortedRows = [...rows].sort(
      (left, right) =>
        new Date(left.createdAt).getTime() -
        new Date(right.createdAt).getTime(),
    );

    return sortedRows.map((row) =>
      OutboxMessageEntity.fromPersistence({
        ...row,
        aggregateType: row.aggregateType as OutboxAggregateType,
        payload: row.payload as Record<string, unknown>,
        status: row.status as OutboxStatus,
      }),
    );
  }

  /**
   * Returns a read-capable Prisma client for out-of-transaction delivery checks.
   */
  getReadClient(): Prisma.TransactionClient {
    return this.prisma;
  }

  /**
   * Runs a short standalone interactive transaction for finalizing leased outbox outcomes.
   */
  async inTransaction<T>(
    handler: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(handler);
  }

  /**
   * Business purpose: Timestamp broker confirmation so unclaimed Assessment commands respect their recovery cadence.
   * Business rules:
   * - Only an already published Discovery or Root command selected for recovery consumes an extra attempt on confirmation.
   * Execution flow:
   * 1. Update the locked message's publication status and confirmation timestamp (clearing lease columns when requested).
   * 2. For a recovery delivery, persist the attempt in the same update.
   * Failure cases:
   * - A persistence failure rolls back the confirmation and preserves the same idempotent command identity.
   * Side effects:
   * - Updates the outbox only. The worker still claims the Discovery lease or Root slot through the existing API.
   */
  async markPublished(
    tx: Prisma.TransactionClient,
    id: string,
    publishedAt: Date,
    recovery = false,
    clearLease = false,
  ): Promise<void> {
    await tx.outboxMessage.update({
      where: { id },
      data: {
        status: toPrismaOutboxStatus(OUTBOX_STATUSES.published),
        publishedAt,
        // Mark a confirmed recovery durable while holding the same outbox lock.
        ...(recovery
          ? { attempts: { increment: 1 }, lastAttemptAt: publishedAt }
          : {}),
        // Clear lease state when finalizing out-of-transaction claimed deliveries.
        ...(clearLease ? { nextAttemptAt: null, errorMessage: null } : {}),
      },
    });
  }

  /**
   * Records a failed publication attempt and transitions the message to retryable failure or DLQ state.
   *
   * @param tx - Prisma transaction holding the outbox row lock.
   * @param id - Outbox message identifier.
   * @param attempts - Updated number of attempts after the failure.
   * @param maxAttempts - Maximum attempts allowed before entering the DLQ.
   * @param errorMessage - Delivery error message stored in bounded form.
   * @param now - Timestamp of the failed attempt.
   * @param nextAttemptAt - Scheduled retry time, or null for a terminal DLQ failure.
   * @returns A promise that resolves after failure state is persisted.
   */
  async markFailure(
    tx: Prisma.TransactionClient,
    id: string,
    attempts: number,
    maxAttempts: number,
    errorMessage: string,
    now: Date,
    nextAttemptAt: Date | null,
  ): Promise<void> {
    const status: OutboxStatus =
      attempts >= maxAttempts ? OUTBOX_STATUSES.dlq : OUTBOX_STATUSES.failed;

    await tx.outboxMessage.update({
      where: { id },
      data: {
        status: toPrismaOutboxStatus(status),
        attempts,
        lastAttemptAt: now,
        nextAttemptAt,
        errorMessage: errorMessage.slice(0, 500),
      },
    });
  }

  /**
   * Lists outbox messages currently in the dead-letter queue, newest first.
   *
   * @returns Rehydrated DLQ message entities.
   */
  async findDlqMessages(): Promise<OutboxMessageEntity[]> {
    const rows = await this.prisma.outboxMessage.findMany({
      where: { status: toPrismaOutboxStatus(OUTBOX_STATUSES.dlq) },
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row) =>
      OutboxMessageEntity.fromPersistence({
        ...row,
        aggregateType: fromPrismaOutboxAggregateType(row.aggregateType),
        payload: row.payload as Record<string, unknown>,
        status: fromPrismaOutboxStatus(row.status),
      }),
    );
  }

  /**
   * Finds a single outbox message by its identifier.
   *
   * @param id - Outbox message identifier to look up.
   * @returns Rehydrated message entity, or null when no row exists.
   */
  async findMessageById(id: string): Promise<OutboxMessageEntity | null> {
    const row = await this.prisma.outboxMessage.findUnique({
      where: { id },
    });
    if (!row) return null;
    return OutboxMessageEntity.fromPersistence({
      ...row,
      aggregateType: fromPrismaOutboxAggregateType(row.aggregateType),
      payload: row.payload as Record<string, unknown>,
      status: fromPrismaOutboxStatus(row.status),
    });
  }

  /**
   * Business purpose: Replay an operator-approved failed delivery through its existing durable publisher.
   * Business rules:
   * - The DLQ service retains authorization and lifecycle guards; replay cannot release physical Root occupancy.
   * - Only a quiescent Root command may reopen its operational admission intent; accepted domain work is unchanged.
   * - Explicit replay receives a new database-clock request time so an older completed turn cannot consume the new intent.
   * - Replay is strictly conditional on current DLQ status; non-DLQ messages reject.
   * Execution flow:
   * 1. Lock the global capacity row and target outbox message FOR UPDATE.
   * 2. Verify current status is DLQ (fail closed if not).
   * 3. For Root commands, reset admission bookkeeping; fail closed if a physical slot is held or intent missing.
   * 4. Conditionally transition outbox message from DLQ to PENDING.
   * Failure cases:
   * - Missing message, non-DLQ status, live slot or persistence errors roll back atomically.
   * Side effects:
   * - Updates outbox and admission bookkeeping; caller preserves operator audit.
   */
  async resetMessageForReplay(
    id: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const run = async (client: Prisma.TransactionClient) => {
      // Serialize replay with admission whenever physical authority has been initialized.
      await client.$executeRaw`
        INSERT INTO "AssessmentRootCapacity" ("id", "desired", "effective", "policy", "reason", "updatedAt")
        VALUES (${ROOT_CAPACITY_ID}, 1, 0, '{}'::jsonb, 'INITIAL', clock_timestamp())
        ON CONFLICT ("id") DO NOTHING
      `;
      await client.$queryRaw`SELECT "id" FROM "AssessmentRootCapacity" WHERE "id" = ${ROOT_CAPACITY_ID} FOR UPDATE`;
      const [msg] = await client.$queryRaw<OutboxRow[]>`
        SELECT * FROM "OutboxMessage" WHERE "id" = ${id} FOR UPDATE
      `;
      if (!msg || msg.status !== OUTBOX_STATUSES.dlq) {
        throw new Error(`OUTBOX_MESSAGE_NOT_DLQ: ${id}`);
      }
      const isRoot =
        msg.eventType === ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED;
      if (isRoot) {
        const updated = await client.$executeRaw`
          UPDATE "AssessmentRootAdmissionRequest" r SET "completedAt" = NULL,
            "admittedRunId" = NULL, "deliveredAt" = NULL,
            "requestedAt" = clock_timestamp()
          WHERE r."commandId" = ${id} AND NOT EXISTS (
            SELECT 1 FROM "AssessmentRootExecutionSlot" s
            WHERE s."assessmentId" = r."assessmentId" AND s."releasedAt" IS NULL)`;
        if (updated === 0) {
          throw new Error(`ROOT_ADMISSION_RESET_FAILED: ${id}`);
        }
      }
      const transitioned = await client.$executeRaw`
        UPDATE "OutboxMessage" SET
          "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.pending)}::"OutboxStatus",
          "attempts" = 0,
          "nextAttemptAt" = NULL,
          "errorMessage" = NULL
        WHERE "id" = ${id} AND "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.dlq)}::"OutboxStatus"
      `;
      if (transitioned === 0) {
        throw new Error(`OUTBOX_MESSAGE_NOT_DLQ: ${id}`);
      }
    };
    if (tx) {
      await run(tx);
    } else {
      await this.prisma.$transaction(run);
    }
  }

  /**
   * Business purpose: Discard an operator-selected DLQ delivery while retaining physical Root authority and audit links.
   * Business rules:
   * - Root commands referenced by admission history become cancelled tombstones; their slots and history cannot cascade away.
   * - Discard strictly rejects if physical execution slots are held or runtime is active/leased.
   * - Unreferenced transport messages keep the existing physical deletion behavior.
   * - Discard is strictly conditional on current DLQ status; non-DLQ messages reject.
   * Execution flow:
   * 1. Lock the global capacity row and target outbox message FOR UPDATE.
   * 2. Verify current status is DLQ (fail closed if not).
   * 3. Find admission bookkeeping and verify physical slots and runtime are completely quiescent.
   * 4. Cancel its transport record, or delete an unreferenced message.
   * Failure cases:
   * - Missing message, non-DLQ status, active execution, or database failure rejects atomically; discard never cancels a living native Root.
   * Side effects:
   * - Removes the message from DLQ visibility while preserving Root history; caller records discard audit.
   */
  async deleteMessage(
    id: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const run = async (client: Prisma.TransactionClient) => {
      await client.$executeRaw`
        INSERT INTO "AssessmentRootCapacity" ("id", "desired", "effective", "policy", "reason", "updatedAt")
        VALUES (${ROOT_CAPACITY_ID}, 1, 0, '{}'::jsonb, 'INITIAL', clock_timestamp())
        ON CONFLICT ("id") DO NOTHING
      `;
      await client.$queryRaw`SELECT "id" FROM "AssessmentRootCapacity" WHERE "id" = ${ROOT_CAPACITY_ID} FOR UPDATE`;
      const [msg] = await client.$queryRaw<OutboxRow[]>`
        SELECT * FROM "OutboxMessage" WHERE "id" = ${id} FOR UPDATE
      `;
      if (!msg || msg.status !== OUTBOX_STATUSES.dlq) {
        throw new Error(`OUTBOX_MESSAGE_NOT_DLQ: ${id}`);
      }
      const intent = await client.assessmentRootAdmissionRequest.findUnique({
        where: { commandId: id },
        select: { commandId: true, assessmentId: true },
      });
      if (intent) {
        const heldSlots = await client.assessmentRootExecutionSlot.count({
          where: {
            assessmentId: intent.assessmentId,
            releasedAt: null,
          },
        });
        const assessment = await client.assessment.findUnique({
          where: { id: intent.assessmentId },
          select: {
            runtime: {
              select: {
                executionState: true,
                leaseToken: true,
              },
            },
          },
        });
        if (
          heldSlots > 0 ||
          assessment?.runtime?.executionState ===
            AGENT_EXECUTION_STATES.RUNNING ||
          assessment?.runtime?.leaseToken != null
        ) {
          throw new Error("ROOT_EXECUTION_ACTIVE_CANNOT_DISCARD");
        }
        const updated = await client.$executeRaw`
          UPDATE "OutboxMessage" SET "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.cancelled)}::"OutboxStatus"
          WHERE "id" = ${id} AND "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.dlq)}::"OutboxStatus"
        `;
        if (updated === 0) {
          throw new Error(`OUTBOX_MESSAGE_NOT_DLQ: ${id}`);
        }
      } else {
        const deleted = await client.$executeRaw`
          DELETE FROM "OutboxMessage" WHERE "id" = ${id} AND "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.dlq)}::"OutboxStatus"
        `;
        if (deleted === 0) {
          throw new Error(`OUTBOX_MESSAGE_NOT_DLQ: ${id}`);
        }
      }
    };
    if (tx) {
      await run(tx);
    } else {
      await this.prisma.$transaction(run);
    }
  }

  /**
   * Business purpose: Acquire global root capacity singleton lock to serialize admission, replay, and discard.
   * Business rules:
   * - Serializes concurrent access to Root demand capacity.
   * - Must execute within the provided transaction context.
   * Execution flow:
   * 1. Upsert singleton AssessmentRootCapacity row with ON CONFLICT DO NOTHING.
   * 2. Select the capacity row FOR UPDATE to lock the capacity singleton until transaction completion.
   * Failure cases:
   * - Database connection or transaction failure aborts locking.
   * Side effects:
   * - Holds row-level exclusive lock on AssessmentRootCapacity until transaction completes.
   */
  async acquireRootCapacityLock(tx: Prisma.TransactionClient): Promise<void> {
    // Rationale (Why):
    // Centralizes capacity singleton row locking inside the persistence repository.
    // Mechanism (How):
    // Upserts singleton row then locks it FOR UPDATE to prevent race conditions.
    // Invariants (What):
    // Lock is tied strictly to the active transaction boundary.
    await tx.$executeRaw`
      INSERT INTO "AssessmentRootCapacity" ("id", "desired", "effective", "policy", "reason", "updatedAt")
      VALUES (${ROOT_CAPACITY_ID}, 1, 0, '{}'::jsonb, 'INITIAL', clock_timestamp())
      ON CONFLICT ("id") DO NOTHING
    `;
    await tx.$queryRaw`
      SELECT "id" FROM "AssessmentRootCapacity" WHERE "id" = ${ROOT_CAPACITY_ID} FOR UPDATE
    `;
  }

  /**
   * Business purpose: Lock and fetch a specific outbox message by ID with an exclusive row lock.
   * Business rules:
   * - Locks the target outbox row FOR UPDATE to prevent race conditions during DLQ review/replay/discard.
   * - Returns all metadata fields needed for safety evaluation.
   * Execution flow:
   * 1. Query OutboxMessage by ID with FOR UPDATE row lock.
   * 2. Return the locked row if found, or null if no row matches.
   * Failure cases:
   * - Database connection failure or query timeout aborts transaction.
   * Side effects:
   * - Holds row-level exclusive lock on the OutboxMessage row within the active transaction.
   */
  async lockAndGetDlqMessage(
    id: string,
    tx: Prisma.TransactionClient,
  ): Promise<OutboxDlqRow | null> {
    // Rationale (Why):
    // Isolates raw SQL message locking from application services.
    // Mechanism (How):
    // Executes SELECT FOR UPDATE on OutboxMessage within the caller's transaction.
    // Invariants (What):
    // Guarantees atomic row-level isolation while checking DLQ status.
    const rows = await tx.$queryRaw<OutboxDlqRow[]>`
      SELECT "id", "status"::text AS "status", "eventType", "aggregateType"::text AS "aggregateType",
             "aggregateId", "errorMessage"
      FROM "OutboxMessage" WHERE "id" = ${id} FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  /**
   * Business purpose: Reset durable Root admission intent bookkeeping when replaying an assessment command.
   * Business rules:
   * - Only resets admission request if no unreleased physical execution slot is held.
   * - Clears completion, delivery, and admission timestamps while refreshing requestedAt to current DB clock.
   * Execution flow:
   * 1. Update AssessmentRootAdmissionRequest matching commandId and assessmentId.
   * 2. Assert NOT EXISTS unreleased AssessmentRootExecutionSlot for the assessment.
   * 3. Return true if exactly one row was updated, false otherwise.
   * Failure cases:
   * - Database constraint violation or active slot holding aborts update.
   * Side effects:
   * - Resets admission intent state in database.
   */
  async resetRootAdmissionIntent(
    commandId: string,
    assessmentId: string,
    tx: Prisma.TransactionClient,
  ): Promise<boolean> {
    // Rationale (Why):
    // Encapsulates complex conditional update of admission intent in the repository layer.
    // Mechanism (How):
    // Runs an atomic UPDATE checking NOT EXISTS active unreleased slots.
    // Invariants (What):
    // Ensures replay never resets admission for an assessment actively occupying physical slots.
    const updatedCount = await tx.$executeRaw`
      UPDATE "AssessmentRootAdmissionRequest" SET
        "completedAt" = NULL,
        "admittedRunId" = NULL,
        "deliveredAt" = NULL,
        "requestedAt" = clock_timestamp()
      WHERE "commandId" = ${commandId}
        AND "assessmentId" = ${assessmentId}
        AND NOT EXISTS (
          SELECT 1 FROM "AssessmentRootExecutionSlot" s
          WHERE s."assessmentId" = ${assessmentId} AND s."releasedAt" IS NULL
        )
    `;
    return updatedCount > 0;
  }

  /**
   * Business purpose: Atomically transition an outbox message from DLQ state to PENDING state for redelivery.
   * Business rules:
   * - Transition succeeds only if current status is strictly DLQ.
   * - Resets attempts counter to 0, clears error message and nextAttemptAt.
   * Execution flow:
   * 1. Execute conditional update setting status to PENDING where id and status match.
   * 2. Return true if a row was updated, false if message was not in DLQ state.
   * Failure cases:
   * - Concurrently modified status yields 0 updated rows and returns false.
   * Side effects:
   * - Moves message to pending queue for immediate processing by publisher daemon.
   */
  async transitionDlqToPending(
    id: string,
    tx: Prisma.TransactionClient,
  ): Promise<boolean> {
    // Rationale (Why):
    // Decouples SQL-level state transition from service orchestration.
    // Mechanism (How):
    // Conditionally updates status from DLQ to PENDING with attempts reset.
    // Invariants (What):
    // Fails safely if the row was concurrently modified or is not in DLQ state.
    const updatedCount = await tx.$executeRaw`
      UPDATE "OutboxMessage" SET
        "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.pending)}::"OutboxStatus",
        "attempts" = 0,
        "nextAttemptAt" = NULL,
        "errorMessage" = NULL
      WHERE "id" = ${id}
        AND "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.dlq)}::"OutboxStatus"
    `;
    return updatedCount > 0;
  }

  /**
   * Business purpose: Mark an outbox message as CANCELLED tombstone when discarding a message with durable history.
   * Business rules:
   * - Message must currently be in DLQ status.
   * - Sets status to CANCELLED without physically deleting the row to preserve auditability.
   * Execution flow:
   * 1. Execute conditional update setting status to CANCELLED.
   * 2. Return true if updated, false if not in DLQ state.
   * Failure cases:
   * - Message missing or not in DLQ returns false.
   * Side effects:
   * - Marks message cancelled in database.
   */
  async cancelDlqMessage(
    id: string,
    tx: Prisma.TransactionClient,
  ): Promise<boolean> {
    // Rationale (Why):
    // Preserves cancelled outbox message tombstones in repository.
    // Mechanism (How):
    // Executes UPDATE setting status to CANCELLED if currently in DLQ.
    // Invariants (What):
    // Non-DLQ messages reject update and return false.
    const updatedCount = await tx.$executeRaw`
      UPDATE "OutboxMessage" SET
        "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.cancelled)}::"OutboxStatus"
      WHERE "id" = ${id}
        AND "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.dlq)}::"OutboxStatus"
    `;
    return updatedCount > 0;
  }

  /**
   * Business purpose: Physically delete an unreferenced dead-letter outbox message.
   * Business rules:
   * - Message must currently be in DLQ status.
   * - Used only when no admission request or domain history references the message.
   * Execution flow:
   * 1. Execute conditional delete where id and status match.
   * 2. Return true if deleted, false if message was not in DLQ state.
   * Failure cases:
   * - Message missing or not in DLQ returns false.
   * Side effects:
   * - Removes row from OutboxMessage table.
   */
  async deleteDlqMessage(
    id: string,
    tx: Prisma.TransactionClient,
  ): Promise<boolean> {
    // Rationale (Why):
    // Isolates raw SQL delete operations from business service layers.
    // Mechanism (How):
    // Deletes row only when status matches DLQ.
    // Invariants (What):
    // Does not delete active or non-DLQ messages.
    const deletedCount = await tx.$executeRaw`
      DELETE FROM "OutboxMessage"
      WHERE "id" = ${id}
        AND "status" = ${toPrismaOutboxStatus(OUTBOX_STATUSES.dlq)}::"OutboxStatus"
    `;
    return deletedCount > 0;
  }

  /**
   * Business purpose: Check whether an undelivered outbox message already exists for an aggregate and event type.
   * Business rules:
   * - Considers `PENDING` and `FAILED` rows as still queued for delivery; `PUBLISHED`, `DLQ`, and `CANCELLED` rows do not suppress new notifications.
   * Execution flow:
   * 1. Query `tx.outboxMessage.findFirst` filtered by aggregate identity, event type, and active delivery statuses.
   * 2. Return true when at least one undelivered row exists.
   * Failure cases:
   * - Database errors propagate to abort the enclosing transaction cleanly.
   * Side effects:
   * - Read-only query inside the caller's transaction.
   */
  async hasPendingEventForAggregate(
    tx: Prisma.TransactionClient,
    aggregateType: OutboxAggregateType,
    aggregateId: string,
    eventType: string,
  ): Promise<boolean> {
    // Rationale (Why): Prevents duplicate notification emails when multiple HITL tool calls enqueue within the same assessment before the outbox worker drains the existing message.
    // Mechanism (How): Checks for an existing PENDING or retryable FAILED outbox row for the same aggregate and eventType inside `tx`.
    // Invariants (What): Only active undelivered rows match; once delivered (PUBLISHED), future HITL rounds can enqueue cleanly.
    const existing = await tx.outboxMessage.findFirst({
      where: {
        aggregateType: toPrismaOutboxAggregateType(aggregateType),
        aggregateId,
        eventType,
        status: {
          in: [
            toPrismaOutboxStatus(OUTBOX_STATUSES.pending),
            toPrismaOutboxStatus(OUTBOX_STATUSES.failed),
          ],
        },
      },
      select: { id: true },
    });
    return Boolean(existing);
  }
}
