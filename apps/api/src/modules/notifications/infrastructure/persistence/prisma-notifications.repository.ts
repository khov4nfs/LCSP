import {
  AUDIT_ACTOR_TYPES,
  AUDIT_REDACTION_STATUSES,
} from "@lcsp/contracts/audit";
import {
  humanInputEmailOutboxPayloadSchema,
  NOTIFICATION_OUTBOX_EVENT_TYPES,
  NOTIFICATION_RESOLUTION_STATES,
  NOTIFICATION_TYPES,
  notificationListResponseSchema,
  notificationMetadataSchema,
  notificationPreferencesSchema,
  notificationSummarySchema,
  type NotificationListQuery,
  type NotificationListResponse,
  type NotificationMarkAllReadResponse,
  type NotificationMarkReadResponse,
  type NotificationPreferences,
  type NotificationSummary,
  type NotificationUnreadCount,
  type UpdateNotificationPreferencesInput,
} from "@lcsp/contracts/notifications";
import {
  buildOutboxMessageInput,
  OUTBOX_AGGREGATE_TYPES,
} from "@lcsp/contracts/outbox";
import {
  DEFAULT_RESPONSE_LANGUAGE,
  resolveResponseLanguage,
} from "@lcsp/contracts/shared";
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { findBlockingPublishedHumanInputEmail } from "../../../../platform/outbox/human-input-email-dedupe.js";
import {
  fromPrismaNotificationResolutionState,
  fromPrismaNotificationType,
  toPrismaNotificationResolutionState,
  toPrismaNotificationType,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import type {
  NotificationsRepository,
  RecordHumanRequestBatchInput,
  ResolveHumanRequestNotificationsInput,
} from "../../application/ports/persistence/notifications.repository.port.js";

/**
 * Why: Provide durable, owner-scoped persistence for customer HITL notifications and preferences in PostgreSQL.
 * How: Uses deterministic `dedupeKey` rows inside the originating transaction and strictly scopes every query by `recipientUserId`.
 * Invariant: Manual read acknowledgement (`readAt` via Bell/Mark-all) preserves `OPEN` `resolutionState`, while terminal resolution automatically marks still-unread notifications read without overwriting prior `readAt` timestamps; cross-user reads/writes are impossible.
 */
@Injectable()
export class PrismaNotificationsRepository implements NotificationsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxRepository,
  ) {}

  /**
   * Business purpose: Persist one Notification per newly opened HumanRequest and enqueue one consolidated email outbox message atomically.
   *
   * Business rules:
   * - Targets exclusively the Assessment's authenticated `ownerId` (never an ADMIN or organization member).
   * - Uses deterministic `dedupeKey` (`hitl:{assessmentId}:{humanRequestId}`) so replays create zero duplicate notifications.
   * - Enqueues at most one consolidated `human-input-email` outbox row per waiting round (skipping when an email is already queued or already PUBLISHED for an unanswered OPEN notification).
   *
   * Execution flow:
   * 1. Load Assessment owner/name, capture any prior `OPEN` notification timestamp, and check existing `dedupeKey`s inside `tx`.
   * 2. Insert `Notification` rows for genuinely new `humanRequestIds`.
   * 3. Read owner's `NotificationPreference` and enqueue one outbox email message only if enabled and no queued or active-round `PUBLISHED` email already covers the round.
   *
   * Failure cases:
   * - Empty `humanRequestIds` returns zero counts without DB writes; Prisma errors abort the caller's transaction atomically.
   *
   * Side effects:
   * - Inserts `Notification` rows and up to one `OutboxMessage` row inside the caller's transaction.
   */
  async recordHumanRequestBatchInTx(
    tx: Prisma.TransactionClient,
    input: RecordHumanRequestBatchInput,
  ): Promise<{ createdCount: number; emailQueued: boolean }> {
    const uniqueRequestIds = [...new Set(input.humanRequestIds)];
    if (uniqueRequestIds.length === 0) {
      return { createdCount: 0, emailQueued: false };
    }

    const assessment = await tx.assessment.findUniqueOrThrow({
      where: { id: input.assessmentId },
      select: {
        id: true,
        ownerId: true,
        name: true,
      },
    });

    const dedupeKeys = uniqueRequestIds.map((requestId) =>
      buildNotificationDedupeKey(input.assessmentId, requestId),
    );
    // Capture prior OPEN notification timestamp BEFORE inserting this batch's rows so active-round PUBLISHED email detection knows whether an unanswered question already existed.
    const priorOpenNotification =
      typeof tx.notification?.findFirst === "function"
        ? await tx.notification.findFirst({
            where: {
              recipientUserId: assessment.ownerId,
              assessmentId: assessment.id,
              resolutionState: toPrismaNotificationResolutionState(
                NOTIFICATION_RESOLUTION_STATES.open,
              ),
            },
            orderBy: { createdAt: "asc" },
            select: { createdAt: true },
          })
        : null;
    const existingRows = await tx.notification.findMany({
      where: { dedupeKey: { in: dedupeKeys } },
      select: { dedupeKey: true },
    });
    const existingSet = new Set(existingRows.map((row) => row.dedupeKey));

    const newRequestIds = uniqueRequestIds.filter(
      (requestId) =>
        !existingSet.has(
          buildNotificationDedupeKey(input.assessmentId, requestId),
        ),
    );

    if (newRequestIds.length === 0) {
      return { createdCount: 0, emailQueued: false };
    }

    const safeMetadata = notificationMetadataSchema.parse({
      assessmentName: assessment.name.trim() || "Assessment",
      requestCountInBatch: newRequestIds.length,
    });

    await tx.notification.createMany({
      data: newRequestIds.map((requestId) => ({
        recipientUserId: assessment.ownerId,
        type: toPrismaNotificationType(NOTIFICATION_TYPES.humanInputRequired),
        assessmentId: assessment.id,
        humanRequestId: requestId,
        batchKey: input.batchKey,
        resolutionState: toPrismaNotificationResolutionState(
          NOTIFICATION_RESOLUTION_STATES.open,
        ),
        dedupeKey: buildNotificationDedupeKey(assessment.id, requestId),
        metadata: safeMetadata,
      })),
      skipDuplicates: true,
    });

    const preference = await tx.notificationPreference.findUnique({
      where: { userId: assessment.ownerId },
      select: { emailEnabled: true },
    });
    const emailEnabled = preference?.emailEnabled ?? true;

    if (!emailEnabled) {
      return { createdCount: newRequestIds.length, emailQueued: false };
    }

    // Why: Prevent multiple simultaneous HITL emails when concurrent or sequential batches queue requests for the same assessment before delivery runs.
    // How: Check if an undelivered PENDING or retryable FAILED humanInputEmail outbox row already exists for this assessmentId inside `tx`.
    // Invariant: Notification rows were already persisted above; when the already-queued email delivers, it queries live OPEN notifications for the assessment.
    const alreadyQueued =
      typeof this.outbox.hasPendingEventForAggregate === "function"
        ? await this.outbox.hasPendingEventForAggregate(
            tx,
            OUTBOX_AGGREGATE_TYPES.notification,
            assessment.id,
            NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail,
          )
        : false;
    if (alreadyQueued) {
      return { createdCount: newRequestIds.length, emailQueued: false };
    }

    // Why: Prevent duplicate HITL emails when workers re-open or open follow-up batches under a new batchKey after Email #1 already transitioned to PUBLISHED, before the customer has answered.
    // How: If a prior OPEN notification already existed before this batch and a PUBLISHED email covers it with no subsequent HUMAN_ANSWER_RECORDED audit event, suppress enqueuing another email.
    // Invariant: Notification rows were persisted above; once the customer answers (`HUMAN_ANSWER_RECORDED`), subsequent waiting rounds enqueue emails normally.
    if (priorOpenNotification?.createdAt) {
      const blockingPublishedId = await findBlockingPublishedHumanInputEmail(
        tx,
        {
          assessmentId: assessment.id,
          recipientUserId: assessment.ownerId,
          priorOpenCreatedAt: priorOpenNotification.createdAt,
        },
      );
      if (blockingPublishedId) {
        return { createdCount: newRequestIds.length, emailQueued: false };
      }
    }

    const outboxPayload = humanInputEmailOutboxPayloadSchema.parse({
      assessmentId: assessment.id,
      recipientUserId: assessment.ownerId,
      batchKey: input.batchKey,
      humanRequestIds: newRequestIds,
      primaryHumanRequestId: newRequestIds[0],
      questionCount: newRequestIds.length,
      correlationId: input.correlationId,
    });

    await this.outbox.enqueue(
      buildOutboxMessageInput({
        aggregateType: OUTBOX_AGGREGATE_TYPES.notification,
        aggregateId: assessment.id,
        assessmentId: assessment.id,
        eventType: NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail,
        correlationId: input.correlationId,
        causationId: input.batchKey,
        actor: {
          id: input.actorId,
          type: AUDIT_ACTOR_TYPES.service,
        },
        result: NOTIFICATION_TYPES.humanInputRequired,
        redactionStatus: AUDIT_REDACTION_STATUSES.redacted,
        idempotencyKey: `hitl-email:${assessment.id}:${input.batchKey}`,
        payload: outboxPayload,
      }),
      tx,
    );

    return { createdCount: newRequestIds.length, emailQueued: true };
  }

  /**
   * Business purpose: Transition open notifications tied to resolved, superseded, or cancelled HumanRequests.
   *
   * Business rules:
   * - Only transitions notifications currently in `OPEN` state.
   * - Automatically marks still-unread (`readAt === null`) notifications as read (`readAt = resolvedAt`) once the underlying request reaches a terminal state.
   * - Preserves existing `readAt` timestamps on notifications the customer already read manually.
   *
   * Execution flow:
   * 1. Update unread (`readAt: null`) `OPEN` `Notification` rows in `tx` with terminal `resolutionState`, `resolvedAt`, and `readAt = resolvedAt`.
   * 2. Update already-read (`readAt: { not: null }`) `OPEN` `Notification` rows in `tx` with terminal `resolutionState` and `resolvedAt`, leaving original `readAt` intact.
   * 3. Return total updated row count.
   *
   * Failure cases:
   * - Empty `humanRequestIds` returns 0 without querying.
   *
   * Side effects:
   * - Updates `resolutionState`, `resolvedAt`, and previously null `readAt` on matching `Notification` rows inside `tx`.
   */
  async resolveByHumanRequestIdsInTx(
    tx: Prisma.TransactionClient,
    input: ResolveHumanRequestNotificationsInput,
  ): Promise<number> {
    if (input.humanRequestIds.length === 0) {
      return 0;
    }

    const openState = toPrismaNotificationResolutionState(
      NOTIFICATION_RESOLUTION_STATES.open,
    );
    const targetState = toPrismaNotificationResolutionState(
      input.toResolutionState,
    );
    const requestIds = [...input.humanRequestIds];

    // Why: When a customer completes, supersedes, or cancels a HumanRequest directly in the workspace or via an email link,
    //   leaving its notification unread (`readAt = null`) forces an unnecessary click in NotificationBell or "Mark all as read".
    // How: Split the transition into two sequential `tx.notification.updateMany` calls inside the caller's transaction:
    //   set `readAt = input.resolvedAt` for unread rows (`readAt: null`), and preserve existing `readAt` for already-read rows.
    // Invariant: Only `OPEN` notifications transition; prior manual `readAt` timestamps are never overwritten.
    const unreadResolved = await tx.notification.updateMany({
      where: {
        assessmentId: input.assessmentId,
        humanRequestId: { in: requestIds },
        resolutionState: openState,
        readAt: null,
      },
      data: {
        resolutionState: targetState,
        resolvedAt: input.resolvedAt,
        readAt: input.resolvedAt,
      },
    });
    const readResolved = await tx.notification.updateMany({
      where: {
        assessmentId: input.assessmentId,
        humanRequestId: { in: requestIds },
        resolutionState: openState,
        readAt: { not: null },
      },
      data: {
        resolutionState: targetState,
        resolvedAt: input.resolvedAt,
      },
    });

    return unreadResolved.count + readResolved.count;
  }

  /**
   * Business purpose: List paginated notifications strictly owned by the authenticated customer.
   *
   * Business rules:
   * - Filters unconditionally by `recipientUserId = ownerId`.
   * - Returns both `unreadCount` and open `openCount` alongside paginated items ordered newest-first.
   *
   * Execution flow:
   * 1. Build owner-scoped `where` clause with optional `unreadOnly` and `resolutionState` filters.
   * 2. Fetch paginated rows, filtered total, and unread/open counts in parallel.
   * 3. Project and validate response against `notificationListResponseSchema`.
   *
   * Failure cases:
   * - Schema mismatches or DB failures propagate cleanly.
   *
   * Side effects:
   * - Read-only PostgreSQL queries.
   */
  async listForOwner(
    ownerId: string,
    query: NotificationListQuery,
  ): Promise<NotificationListResponse> {
    const where: Prisma.NotificationWhereInput = {
      recipientUserId: ownerId,
      ...(query.unreadOnly ? { readAt: null } : {}),
      ...(query.resolutionState
        ? {
            resolutionState: toPrismaNotificationResolutionState(
              query.resolutionState,
            ),
          }
        : {}),
    };

    const [rows, total, counts] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: query.offset,
        take: query.limit,
        include: {
          assessment: {
            select: { name: true },
          },
        },
      }),
      this.prisma.notification.count({ where }),
      this.getUnreadCountForOwner(ownerId),
    ]);

    return notificationListResponseSchema.parse({
      items: rows.map(toNotificationSummary),
      total,
      unreadCount: counts.unreadCount,
      openCount: counts.openCount,
      hasMore: query.offset + rows.length < total,
    });
  }

  /**
   * Business purpose: Return the authenticated owner's unread and open notification counts.
   *
   * Business rules:
   * - Strictly scoped by `recipientUserId = ownerId`.
   *
   * Execution flow:
   * 1. Count unread (`readAt: null`) and open (`resolutionState: OPEN`) rows in parallel.
   *
   * Failure cases:
   * - Persistence errors propagate cleanly.
   *
   * Side effects:
   * - Read-only PostgreSQL count queries.
   */
  async getUnreadCountForOwner(
    ownerId: string,
  ): Promise<NotificationUnreadCount> {
    const [unreadCount, openCount] = await Promise.all([
      this.prisma.notification.count({
        where: {
          recipientUserId: ownerId,
          readAt: null,
        },
      }),
      this.prisma.notification.count({
        where: {
          recipientUserId: ownerId,
          resolutionState: toPrismaNotificationResolutionState(
            NOTIFICATION_RESOLUTION_STATES.open,
          ),
        },
      }),
    ]);

    return { unreadCount, openCount };
  }

  /**
   * Business purpose: Mark one owner-scoped notification as read without modifying its resolution state.
   *
   * Business rules:
   * - Ownership enforced in SQL (`where: { id, recipientUserId: ownerId }`).
   * - Idempotent: already-read notifications preserve their original `readAt` timestamp.
   *
   * Execution flow:
   * 1. Verify notification ownership in a transaction.
   * 2. Set `readAt` when still null, then return updated notification + refreshed counts.
   *
   * Failure cases:
   * - Missing or foreign-owned notification returns `null` so the caller fails closed with 404.
   *
   * Side effects:
   * - Updates `Notification.readAt` on one owned row.
   */
  async markReadForOwner(input: {
    id: string;
    ownerId: string;
    readAt: Date;
  }): Promise<NotificationMarkReadResponse | null> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.notification.findFirst({
        where: {
          id: input.id,
          recipientUserId: input.ownerId,
        },
        include: {
          assessment: { select: { name: true } },
        },
      });
      if (!existing) {
        return null;
      }

      const updated = existing.readAt
        ? existing
        : await tx.notification.update({
            where: { id: existing.id },
            data: { readAt: input.readAt },
            include: {
              assessment: { select: { name: true } },
            },
          });

      const [unreadCount, openCount] = await Promise.all([
        tx.notification.count({
          where: { recipientUserId: input.ownerId, readAt: null },
        }),
        tx.notification.count({
          where: {
            recipientUserId: input.ownerId,
            resolutionState: toPrismaNotificationResolutionState(
              NOTIFICATION_RESOLUTION_STATES.open,
            ),
          },
        }),
      ]);

      return {
        notification: toNotificationSummary(updated),
        unreadCount,
        openCount,
      };
    });
  }

  /**
   * Business purpose: Mark all unread notifications owned by the authenticated user as read.
   *
   * Business rules:
   * - Strictly scoped by `recipientUserId = ownerId` and `readAt: null`.
   * - Preserves `resolutionState` and `resolvedAt` for all rows.
   *
   * Execution flow:
   * 1. Update all unread notifications for `ownerId` with `readAt`.
   * 2. Query remaining open count and return summary.
   *
   * Failure cases:
   * - Persistence errors propagate cleanly.
   *
   * Side effects:
   * - Updates `Notification.readAt` on unread owned rows.
   */
  async markAllReadForOwner(input: {
    ownerId: string;
    readAt: Date;
  }): Promise<NotificationMarkAllReadResponse> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.notification.updateMany({
        where: {
          recipientUserId: input.ownerId,
          readAt: null,
        },
        data: {
          readAt: input.readAt,
        },
      });

      const [unreadCount, openCount] = await Promise.all([
        tx.notification.count({
          where: { recipientUserId: input.ownerId, readAt: null },
        }),
        tx.notification.count({
          where: {
            recipientUserId: input.ownerId,
            resolutionState: toPrismaNotificationResolutionState(
              NOTIFICATION_RESOLUTION_STATES.open,
            ),
          },
        }),
      ]);

      return {
        updatedCount: updated.count,
        unreadCount,
        openCount,
      };
    });
  }

  /**
   * Business purpose: Load persisted notification preferences for the authenticated user, returning defaults if none are stored yet.
   *
   * Business rules:
   * - Defaults: `inAppEnabled = true`, `emailEnabled = true`, `desktopEnabled = false`, `locale = "vi"`.
   *
   * Execution flow:
   * 1. Query `NotificationPreference` by `userId = ownerId`.
   * 2. Parse and return persisted row or canonical defaults.
   *
   * Failure cases:
   * - Persistence errors propagate cleanly.
   *
   * Side effects:
   * - Read-only PostgreSQL query.
   */
  async getPreferencesForOwner(
    ownerId: string,
  ): Promise<NotificationPreferences> {
    const row = await this.prisma.notificationPreference.findUnique({
      where: { userId: ownerId },
    });

    if (!row) {
      return notificationPreferencesSchema.parse({
        inAppEnabled: true,
        emailEnabled: true,
        desktopEnabled: false,
        locale: DEFAULT_RESPONSE_LANGUAGE,
      });
    }

    return notificationPreferencesSchema.parse({
      inAppEnabled: row.inAppEnabled,
      emailEnabled: row.emailEnabled,
      desktopEnabled: row.desktopEnabled,
      locale: resolveResponseLanguage(row.locale),
    });
  }

  /**
   * Business purpose: Persist partial notification preference updates for the authenticated owner.
   *
   * Business rules:
   * - Scoped strictly by `userId = ownerId`.
   * - Creates the preference row on first write using canonical defaults for unspecified fields.
   *
   * Execution flow:
   * 1. Upsert `NotificationPreference` for `ownerId` with supplied fields.
   * 2. Validate and return updated preferences.
   *
   * Failure cases:
   * - Schema or DB errors propagate cleanly.
   *
   * Side effects:
   * - Upserts one `NotificationPreference` row in PostgreSQL.
   */
  async upsertPreferencesForOwner(
    ownerId: string,
    updates: UpdateNotificationPreferencesInput,
  ): Promise<NotificationPreferences> {
    const row = await this.prisma.notificationPreference.upsert({
      where: { userId: ownerId },
      create: {
        userId: ownerId,
        inAppEnabled: updates.inAppEnabled ?? true,
        emailEnabled: updates.emailEnabled ?? true,
        desktopEnabled: updates.desktopEnabled ?? false,
        locale: updates.locale ?? DEFAULT_RESPONSE_LANGUAGE,
      },
      update: {
        ...(updates.inAppEnabled !== undefined
          ? { inAppEnabled: updates.inAppEnabled }
          : {}),
        ...(updates.emailEnabled !== undefined
          ? { emailEnabled: updates.emailEnabled }
          : {}),
        ...(updates.desktopEnabled !== undefined
          ? { desktopEnabled: updates.desktopEnabled }
          : {}),
        ...(updates.locale !== undefined ? { locale: updates.locale } : {}),
      },
    });

    return notificationPreferencesSchema.parse({
      inAppEnabled: row.inAppEnabled,
      emailEnabled: row.emailEnabled,
      desktopEnabled: row.desktopEnabled,
      locale: resolveResponseLanguage(row.locale),
    });
  }
}

/**
 * Business purpose: Build a deterministic deduplication key binding a HITL notification to one Assessment and HumanRequest.
 *
 * Business rules:
 * - Same Assessment and HumanRequest always yield the exact same `dedupeKey`.
 *
 * Execution flow:
 * 1. Format `hitl:{assessmentId}:{humanRequestId}`.
 *
 * Failure cases:
 * - None: pure string formatting.
 *
 * Side effects:
 * - None.
 */
function buildNotificationDedupeKey(
  assessmentId: string,
  humanRequestId: string,
): string {
  return `hitl:${assessmentId}:${humanRequestId}`;
}

/**
 * Business purpose: Project a Prisma Notification row and safe metadata into the public contract summary shape.
 *
 * Business rules:
 * - Never expose raw HumanRequest answers, internal reasoning, or repository paths.
 * - Construct canonical deep link `/assessments/{assessmentId}?requestId={humanRequestId}`.
 *
 * Execution flow:
 * 1. Parse safe metadata fallback and resolve assessment name.
 * 2. Map Prisma enums to canonical contract values and return validated `NotificationSummary`.
 *
 * Failure cases:
 * - Invalid enum values fail closed via `prisma-enum-mappers`.
 *
 * Side effects:
 * - Pure projection; no DB or network I/O.
 */
function toNotificationSummary(row: {
  id: string;
  recipientUserId: string;
  type: Parameters<typeof fromPrismaNotificationType>[0];
  assessmentId: string;
  humanRequestId: string;
  batchKey: string;
  resolutionState: Parameters<typeof fromPrismaNotificationResolutionState>[0];
  metadata: unknown;
  createdAt: Date;
  readAt: Date | null;
  resolvedAt: Date | null;
  assessment?: { name: string } | null;
}): NotificationSummary {
  const parsedMeta = notificationMetadataSchema.safeParse(row.metadata);
  const assessmentName =
    row.assessment?.name?.trim() ||
    (parsedMeta.success ? parsedMeta.data.assessmentName : "Assessment");
  const questionCountInBatch = parsedMeta.success
    ? parsedMeta.data.requestCountInBatch
    : 1;

  return notificationSummarySchema.parse({
    id: row.id,
    recipientUserId: row.recipientUserId,
    type: fromPrismaNotificationType(row.type),
    assessmentId: row.assessmentId,
    assessmentName,
    humanRequestId: row.humanRequestId,
    batchKey: row.batchKey,
    resolutionState: fromPrismaNotificationResolutionState(row.resolutionState),
    questionCountInBatch,
    deepLinkPath: `/assessments/${encodeURIComponent(row.assessmentId)}?requestId=${encodeURIComponent(row.humanRequestId)}`,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  });
}
