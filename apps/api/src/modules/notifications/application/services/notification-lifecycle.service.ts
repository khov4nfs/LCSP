import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import {
  NOTIFICATIONS_REPOSITORY,
  type NotificationsRepository,
  type RecordHumanRequestBatchInput,
  type ResolveHumanRequestNotificationsInput,
} from "../ports/persistence/notifications.repository.port.js";

/**
 * Why: Provide Assessment domain command handlers with a single transaction-bound boundary for recording and resolving HITL notifications.
 * How: Delegates directly into `NotificationsRepository` using the caller's Prisma transaction client so persistence and outbox commit/rollback together.
 * Invariant: Never performs external SMTP I/O or alters Assessment lifecycle/answer semantics.
 */
@Injectable()
export class NotificationLifecycleService {
  constructor(
    @Inject(NOTIFICATIONS_REPOSITORY)
    private readonly repository: NotificationsRepository,
  ) {}

  /**
   * Business purpose: Persist HITL notifications and email outbox intent in the same transaction as newly created HumanRequests.
   *
   * Business rules:
   * - Delegates idempotently to `NotificationsRepository.recordHumanRequestBatchInTx`.
   * - Rolls back automatically if the caller's transaction aborts.
   *
   * Execution flow:
   * 1. Forward batch creation details and `tx` to repository.
   *
   * Failure cases:
   * - Repository/Prisma errors propagate so the originating transaction rolls back consistently.
   *
   * Side effects:
   * - Inserts `Notification` and `OutboxMessage` rows inside `tx`.
   */
  async recordHumanRequestBatchInTx(
    tx: Prisma.TransactionClient,
    input: RecordHumanRequestBatchInput,
  ): Promise<{ createdCount: number; emailQueued: boolean }> {
    return this.repository.recordHumanRequestBatchInTx(tx, input);
  }

  /**
   * Business purpose: Resolve, supersede, or cancel open notifications when underlying HumanRequests reach a terminal status.
   *
   * Business rules:
   * - Called only on terminal transitions (`RESOLVED`, `SUPERSEDED`, `CANCELLED`); never on `doesNotKnow` or pending proposals.
   * - Automatically marks still-unread (`readAt === null`) notifications as read (`readAt = resolvedAt`) while preserving existing `readAt` timestamps.
   *
   * Execution flow:
   * 1. Forward target request IDs, terminal state, and `tx` to repository.
   *
   * Failure cases:
   * - Repository/Prisma errors propagate so the caller's transaction stays atomic.
   *
   * Side effects:
   * - Updates `resolutionState`, `resolvedAt`, and previously null `readAt` on matching `Notification` rows inside `tx`.
   */
  async syncHumanRequestResolutionInTx(
    tx: Prisma.TransactionClient,
    input: ResolveHumanRequestNotificationsInput,
  ): Promise<number> {
    return this.repository.resolveByHumanRequestIdsInTx(tx, input);
  }
}
