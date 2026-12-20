import { randomUUID } from "node:crypto";
import { describe, expect, it, jest } from "@jest/globals";
import { ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES } from "@lcsp/contracts/assessment-domain";
import {
  NOTIFICATION_OUTBOX_EVENT_TYPES,
  NOTIFICATION_RESOLUTION_STATES,
  NOTIFICATION_TYPES,
} from "@lcsp/contracts/notifications";
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_STATUSES,
} from "@lcsp/contracts/outbox";
import { HttpStatus } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { MarkNotificationReadCommand } from "../../application/commands/mark-notification-read/mark-notification-read.command.js";
import { MarkNotificationReadHandler } from "../../application/commands/mark-notification-read/mark-notification-read.handler.js";
import { PrismaNotificationsRepository } from "./prisma-notifications.repository.js";

describe("PrismaNotificationsRepository & MarkNotificationReadHandler", () => {
  const ownerA = "owner-user-a";
  const ownerB = "owner-user-b";
  const assessmentId = "assessment-1";
  const requestId1 = "11111111-1111-4111-8111-111111111111";
  const requestId2 = "22222222-2222-4222-8222-222222222222";

  function buildFixture(options?: {
    emailEnabled?: boolean;
    initialNotifications?: Array<Record<string, unknown>>;
    outboxMessages?: Array<Record<string, unknown>>;
    auditEvents?: Array<Record<string, unknown>>;
  }) {
    const notifications: Array<Record<string, unknown>> =
      options?.initialNotifications ? [...options.initialNotifications] : [];
    const outboxMessages: Array<Record<string, unknown>> =
      options?.outboxMessages ? [...options.outboxMessages] : [];
    const auditEvents: Array<Record<string, unknown>> = options?.auditEvents
      ? [...options.auditEvents]
      : [];
    let preference: Record<string, unknown> | null =
      options?.emailEnabled === undefined
        ? null
        : {
            userId: ownerA,
            inAppEnabled: true,
            emailEnabled: options.emailEnabled,
            desktopEnabled: false,
            locale: "vi",
          };

    const enqueue = jest.fn<(...args: unknown[]) => Promise<string>>(() =>
      Promise.resolve("outbox-msg-1"),
    );

    const tx = {
      assessment: {
        findUniqueOrThrow: jest.fn(() =>
          Promise.resolve({
            id: assessmentId,
            ownerId: ownerA,
            name: "Core AI Assessment",
          }),
        ),
      },
      notification: {
        findMany: jest.fn(({ where }: { where: Record<string, unknown> }) => {
          const dedupeIn = (where.dedupeKey as { in?: string[] } | undefined)
            ?.in;
          if (dedupeIn) {
            return Promise.resolve(
              notifications
                .filter((row) => dedupeIn.includes(row.dedupeKey as string))
                .map((row) => ({ dedupeKey: row.dedupeKey })),
            );
          }
          return Promise.resolve(
            notifications.filter(
              (row) => row.recipientUserId === where.recipientUserId,
            ),
          );
        }),
        createMany: jest.fn(
          ({ data }: { data: Array<Record<string, unknown>> }) => {
            for (const entry of data) {
              if (
                !notifications.some(
                  (existing) => existing.dedupeKey === entry.dedupeKey,
                )
              ) {
                notifications.push({
                  id: randomUUID(),
                  ...entry,
                  createdAt: new Date("2026-12-04T10:00:00.000Z"),
                  readAt: null,
                  resolvedAt: null,
                  assessment: { name: "Core AI Assessment" },
                });
              }
            }
            return Promise.resolve({ count: data.length });
          },
        ),
        updateMany: jest.fn(
          ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
          }) => {
            let count = 0;
            for (const row of notifications) {
              const matchesRecipient =
                where.recipientUserId === undefined ||
                row.recipientUserId === where.recipientUserId;
              const matchesAssessment =
                where.assessmentId === undefined ||
                row.assessmentId === where.assessmentId;
              const requestIn = (
                where.humanRequestId as { in?: string[] } | undefined
              )?.in;
              const matchesRequest =
                !requestIn || requestIn.includes(row.humanRequestId as string);
              const matchesState =
                where.resolutionState === undefined ||
                row.resolutionState === where.resolutionState;
              const matchesReadFilter =
                where.readAt === undefined ||
                (where.readAt === null && row.readAt === null) ||
                (typeof where.readAt === "object" &&
                  where.readAt !== null &&
                  "not" in where.readAt &&
                  where.readAt.not === null &&
                  row.readAt !== null);

              if (
                matchesRecipient &&
                matchesAssessment &&
                matchesRequest &&
                matchesState &&
                matchesReadFilter
              ) {
                Object.assign(row, data);
                count += 1;
              }
            }
            return Promise.resolve({ count });
          },
        ),
        findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) => {
          if (typeof where.id === "string") {
            return Promise.resolve(
              notifications.find(
                (row) =>
                  row.id === where.id &&
                  row.recipientUserId === where.recipientUserId,
              ) ?? null,
            );
          }
          const matching = notifications
            .filter((row) => {
              if (
                where.recipientUserId &&
                row.recipientUserId !== where.recipientUserId
              ) {
                return false;
              }
              if (
                where.assessmentId &&
                row.assessmentId !== where.assessmentId
              ) {
                return false;
              }
              if (
                where.resolutionState &&
                row.resolutionState !== where.resolutionState
              ) {
                return false;
              }
              return true;
            })
            .sort(
              (a, b) =>
                (a.createdAt as Date).getTime() -
                (b.createdAt as Date).getTime(),
            );
          return Promise.resolve(matching[0] ?? null);
        }),
        update: jest.fn(
          ({
            where,
            data,
          }: {
            where: { id: string };
            data: Record<string, unknown>;
          }) => {
            const row = notifications.find((item) => item.id === where.id)!;
            Object.assign(row, data);
            return Promise.resolve(row);
          },
        ),
        count: jest.fn(({ where }: { where: Record<string, unknown> }) =>
          Promise.resolve(
            notifications.filter((row) => {
              if (
                where.recipientUserId &&
                row.recipientUserId !== where.recipientUserId
              ) {
                return false;
              }
              if (where.readAt === null && row.readAt !== null) {
                return false;
              }
              if (
                where.resolutionState &&
                row.resolutionState !== where.resolutionState
              ) {
                return false;
              }
              return true;
            }).length,
          ),
        ),
      },
      notificationPreference: {
        findUnique: jest.fn(() => Promise.resolve(preference)),
        upsert: jest.fn(
          ({
            create,
            update,
          }: {
            create: Record<string, unknown>;
            update: Record<string, unknown>;
          }) => {
            preference = preference ? { ...preference, ...update } : create;
            return Promise.resolve(preference);
          },
        ),
      },
      outboxMessage: {
        findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) => {
          const matching = outboxMessages
            .filter(
              (row) =>
                row.aggregateType === where.aggregateType &&
                row.aggregateId === where.aggregateId &&
                row.eventType === where.eventType &&
                row.status === where.status &&
                row.publishedAt instanceof Date,
            )
            .sort(
              (a, b) =>
                (b.publishedAt as Date).getTime() -
                (a.publishedAt as Date).getTime(),
            );
          return Promise.resolve(matching[0] ?? null);
        }),
      },
      auditEvent: {
        findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) => {
          const gtDate = (where.createdAt as { gt?: Date } | undefined)?.gt;
          const match = auditEvents.find(
            (row) =>
              row.resourceType === where.resourceType &&
              row.resourceId === where.resourceId &&
              row.eventType === where.eventType &&
              (!gtDate || (row.createdAt as Date).getTime() > gtDate.getTime()),
          );
          return Promise.resolve(match ?? null);
        }),
      },
    };

    const prisma = {
      ...tx,
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaService;

    const outbox = { enqueue } as unknown as OutboxRepository;
    const repository = new PrismaNotificationsRepository(prisma, outbox);

    return {
      repository,
      tx: tx as unknown as Prisma.TransactionClient,
      notifications,
      enqueue,
    };
  }

  it("creates one notification per batch request for the Assessment owner, enqueues one consolidated email, and deduplicates replays", async () => {
    const f = buildFixture();

    const first = await f.repository.recordHumanRequestBatchInTx(f.tx, {
      assessmentId,
      batchKey: "exec-1:key-1",
      humanRequestIds: [requestId1, requestId2],
      correlationId: "corr-batch-1",
      actorId: "system",
    });

    expect(first).toEqual({ createdCount: 2, emailQueued: true });
    expect(f.notifications).toHaveLength(2);
    expect(f.notifications[0]?.recipientUserId).toBe(ownerA);
    expect(f.notifications[0]?.type).toBe(
      NOTIFICATION_TYPES.humanInputRequired,
    );
    expect(f.notifications[0]?.resolutionState).toBe(
      NOTIFICATION_RESOLUTION_STATES.open,
    );
    expect(f.enqueue).toHaveBeenCalledTimes(1);
    expect(f.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregateType: OUTBOX_AGGREGATE_TYPES.notification,
        aggregateId: assessmentId,
        eventType: NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail,
        idempotencyKey: `hitl-email:${assessmentId}:exec-1:key-1`,
      }),
      f.tx,
    );

    // Idempotent replay creates zero additional notifications or outbox emails.
    const replay = await f.repository.recordHumanRequestBatchInTx(f.tx, {
      assessmentId,
      batchKey: "exec-1:key-1",
      humanRequestIds: [requestId1, requestId2],
      correlationId: "corr-batch-1",
      actorId: "system",
    });
    expect(replay).toEqual({ createdCount: 0, emailQueued: false });
    expect(f.notifications).toHaveLength(2);
    expect(f.enqueue).toHaveBeenCalledTimes(1);
  });

  it("skips enqueueing email outbox job when owner disabled emailEnabled preference", async () => {
    const f = buildFixture({ emailEnabled: false });

    const res = await f.repository.recordHumanRequestBatchInTx(f.tx, {
      assessmentId,
      batchKey: "exec-2:key-1",
      humanRequestIds: [requestId1],
      correlationId: "corr-2",
      actorId: "system",
    });

    expect(res).toEqual({ createdCount: 1, emailQueued: false });
    expect(f.notifications).toHaveLength(1);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("marks unread notifications read upon resolution while preserving prior readAt and manual read independence", async () => {
    const f = buildFixture();
    await f.repository.recordHumanRequestBatchInTx(f.tx, {
      assessmentId,
      batchKey: "exec-3:key-1",
      humanRequestIds: [requestId1, requestId2],
      correlationId: "corr-3",
      actorId: "system",
    });

    // Resolve request 1 while it is still unread -> readAt is automatically populated with resolvedAt.
    const resolvedAt = new Date("2026-12-04T11:00:00.000Z");
    const updated = await f.repository.resolveByHumanRequestIdsInTx(f.tx, {
      assessmentId,
      humanRequestIds: [requestId1],
      toResolutionState: NOTIFICATION_RESOLUTION_STATES.resolved,
      resolvedAt,
    });
    expect(updated).toBe(1);
    expect(f.notifications[0]?.resolutionState).toBe(
      NOTIFICATION_RESOLUTION_STATES.resolved,
    );
    expect(f.notifications[0]?.resolvedAt).toEqual(resolvedAt);
    expect(f.notifications[0]?.readAt).toEqual(resolvedAt);

    // Mark notification 2 read manually while still OPEN -> resolutionState remains OPEN.
    const manualReadAt = new Date("2026-12-04T11:05:00.000Z");
    await f.repository.markReadForOwner({
      id: f.notifications[1]?.id as string,
      ownerId: ownerA,
      readAt: manualReadAt,
    });
    expect(f.notifications[1]?.readAt).toEqual(manualReadAt);
    expect(f.notifications[1]?.resolutionState).toBe(
      NOTIFICATION_RESOLUTION_STATES.open,
    );

    // Cancel remaining open request 2 -> resolutionState transitions to CANCELLED, earlier readAt preserved.
    const cancelledAt = new Date("2026-12-04T11:10:00.000Z");
    const cancelledCount = await f.repository.resolveByHumanRequestIdsInTx(
      f.tx,
      {
        assessmentId,
        humanRequestIds: [requestId2],
        toResolutionState: NOTIFICATION_RESOLUTION_STATES.cancelled,
        resolvedAt: cancelledAt,
      },
    );
    expect(cancelledCount).toBe(1);
    expect(f.notifications[1]?.resolutionState).toBe(
      NOTIFICATION_RESOLUTION_STATES.cancelled,
    );
    expect(f.notifications[1]?.resolvedAt).toEqual(cancelledAt);
    expect(f.notifications[1]?.readAt).toEqual(manualReadAt);

    const counts = await f.repository.getUnreadCountForOwner(ownerA);
    expect(counts).toEqual({ unreadCount: 0, openCount: 0 });
  });

  it("rejects cross-owner markRead attempts with 404 NOTIFICATION_NOT_FOUND", async () => {
    const f = buildFixture();
    await f.repository.recordHumanRequestBatchInTx(f.tx, {
      assessmentId,
      batchKey: "exec-4:key-1",
      humanRequestIds: [requestId1],
      correlationId: "corr-4",
      actorId: "system",
    });

    const handler = new MarkNotificationReadHandler(f.repository);
    const notifId = f.notifications[0]?.id as string;

    await expect(
      handler.execute(
        new MarkNotificationReadCommand(ownerB, notifId, "corr-bola"),
      ),
    ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });
  });

  it("skips enqueueing a duplicate email when an undelivered HITL email outbox row already exists for the assessment", async () => {
    const f = buildFixture();
    const outboxWithPending = {
      enqueue: f.enqueue,
      hasPendingEventForAggregate: jest
        .fn<() => Promise<boolean>>()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
    };
    const repo = new PrismaNotificationsRepository(
      {
        assessmentNotification: { findMany: jest.fn(), count: jest.fn() },
      } as unknown as PrismaService,
      outboxWithPending as unknown as OutboxRepository,
    );

    const first = await repo.recordHumanRequestBatchInTx(f.tx, {
      assessmentId,
      batchKey: "execution:exec-shared",
      humanRequestIds: [requestId1],
      correlationId: "corr-shared-1",
      actorId: "system",
    });
    const second = await repo.recordHumanRequestBatchInTx(f.tx, {
      assessmentId,
      batchKey: "execution:exec-shared",
      humanRequestIds: [requestId2],
      correlationId: "corr-shared-2",
      actorId: "system",
    });

    expect(first).toEqual({ createdCount: 1, emailQueued: true });
    expect(second).toEqual({ createdCount: 1, emailQueued: false });
    expect(f.notifications).toHaveLength(2);
    expect(f.enqueue).toHaveBeenCalledTimes(1);
  });

  it("suppresses duplicate email enqueue with a new batchKey when an OPEN notification already had a PUBLISHED email and the user has not answered yet", async () => {
    const f = buildFixture({
      initialNotifications: [
        {
          id: "notif-existing-open-1",
          recipientUserId: ownerA,
          type: NOTIFICATION_TYPES.humanInputRequired,
          assessmentId,
          humanRequestId: requestId1,
          batchKey: "execution:exec-1",
          resolutionState: NOTIFICATION_RESOLUTION_STATES.open,
          dedupeKey: `${assessmentId}:${requestId1}`,
          createdAt: new Date("2026-12-04T10:00:00.000Z"),
          readAt: null,
          resolvedAt: null,
        },
      ],
      outboxMessages: [
        {
          id: "outbox-published-1",
          aggregateType: OUTBOX_AGGREGATE_TYPES.notification,
          aggregateId: assessmentId,
          eventType: NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail,
          status: OUTBOX_STATUSES.published,
          publishedAt: new Date("2026-12-04T10:00:01.000Z"),
        },
      ],
      auditEvents: [],
    });

    const result = await f.repository.recordHumanRequestBatchInTx(f.tx, {
      assessmentId,
      batchKey: "execution:exec-reclaim-2",
      humanRequestIds: [requestId2],
      correlationId: "corr-reclaim-2",
      actorId: "system",
    });

    expect(result).toEqual({ createdCount: 1, emailQueued: false });
    expect(f.notifications).toHaveLength(2);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("allows enqueueing a fresh email when the user recorded HUMAN_ANSWER_RECORDED after the previously PUBLISHED email", async () => {
    const f = buildFixture({
      initialNotifications: [
        {
          id: "notif-existing-open-1",
          recipientUserId: ownerA,
          type: NOTIFICATION_TYPES.humanInputRequired,
          assessmentId,
          humanRequestId: requestId1,
          batchKey: "execution:exec-1",
          resolutionState: NOTIFICATION_RESOLUTION_STATES.open,
          dedupeKey: `${assessmentId}:${requestId1}`,
          createdAt: new Date("2026-12-04T10:00:00.000Z"),
          readAt: null,
          resolvedAt: null,
        },
      ],
      outboxMessages: [
        {
          id: "outbox-published-1",
          aggregateType: OUTBOX_AGGREGATE_TYPES.notification,
          aggregateId: assessmentId,
          eventType: NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail,
          status: OUTBOX_STATUSES.published,
          publishedAt: new Date("2026-12-04T10:00:01.000Z"),
        },
      ],
      auditEvents: [
        {
          id: "audit-answer-1",
          resourceType: "ASSESSMENT",
          resourceId: assessmentId,
          eventType: ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.HUMAN_ANSWER_RECORDED,
          createdAt: new Date("2026-12-04T10:05:00.000Z"),
        },
      ],
    });

    const result = await f.repository.recordHumanRequestBatchInTx(f.tx, {
      assessmentId,
      batchKey: "execution:exec-round-2",
      humanRequestIds: [requestId2],
      correlationId: "corr-round-2",
      actorId: "system",
    });

    expect(result).toEqual({ createdCount: 1, emailQueued: true });
    expect(f.enqueue).toHaveBeenCalledTimes(1);
  });
});
