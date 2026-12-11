import { ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES } from "@lcsp/contracts/assessment-domain";
import { AUDIT_RESOURCE_TYPES } from "@lcsp/contracts/audit";
import {
  NOTIFICATION_OUTBOX_EVENT_TYPES,
  NOTIFICATION_RESOLUTION_STATES,
} from "@lcsp/contracts/notifications";
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_STATUSES,
} from "@lcsp/contracts/outbox";
import type { Prisma } from "@prisma/client";

import {
  toPrismaAuditResourceType,
  toPrismaNotificationResolutionState,
  toPrismaOutboxAggregateType,
  toPrismaOutboxStatus,
} from "../../infrastructure/prisma/prisma-enum-mappers.js";

/**
 * Inputs for checking whether a PUBLISHED HITL notification email already covers
 * the customer's current unanswered open waiting round on an Assessment.
 */
export interface FindBlockingPublishedHumanInputEmailInput {
  assessmentId: string;
  recipientUserId: string;
  /** Outbox row ID currently being delivered (excluded when checking siblings). */
  excludeOutboxMessageId?: string;
  /** Queue timestamp of the current outbox message when checking at delivery time. */
  queuedAt?: Date;
  /** Earliest already-OPEN notification timestamp captured BEFORE inserting a new batch. */
  priorOpenCreatedAt?: Date;
}

/**
 * Business purpose: Determine whether the Assessment owner has already been notified via a PUBLISHED email for an active, unanswered HITL waiting round so duplicate emails are not queued or sent.
 *
 * Business rules:
 * - Only `PUBLISHED` `humanInputEmail` outbox messages with a non-null `publishedAt` can suppress another email for the same round.
 * - Any `ASSESSMENT_HUMAN_ANSWER_RECORDED` audit event created strictly after `latestPublished.publishedAt` ends the prior round and allows a fresh notification email.
 * - At enqueue time, suppression applies only when a still-`OPEN` notification existed at or before `latestPublished.publishedAt` and no customer answer intervened.
 * - At delivery time, suppression applies when a sibling email was already published at/after this message's queue timestamp or while an earlier `OPEN` notification still awaits response without an intervening answer.
 *
 * Execution flow:
 * 1. Guard for minimal mock transactions lacking required Prisma delegates (`outboxMessage` / `notification`).
 * 2. Load the most recent `PUBLISHED` `humanInputEmail` outbox message for the assessment (excluding `excludeOutboxMessageId`).
 * 3. Check `AuditEvent` for `ASSESSMENT_HUMAN_ANSWER_RECORDED` after `latestPublished.publishedAt`; return `null` if answered.
 * 4. Confirm the waiting round overlap via `priorOpenCreatedAt`, `queuedAt <= publishedAt`, or an existing `OPEN` notification created at or before `publishedAt`.
 *
 * Failure cases:
 * - Missing delegates degrade safely to `null`; transient query failures bubble to the caller's transaction/retry handler.
 *
 * Side effects:
 * - Pure read-only Prisma query (`OutboxMessage`, `AuditEvent`, `Notification`); writes no state.
 */
export async function findBlockingPublishedHumanInputEmail(
  tx: Prisma.TransactionClient,
  input: FindBlockingPublishedHumanInputEmailInput,
): Promise<string | null> {
  // Why: Some unit tests construct minimal transaction doubles without unrelated Prisma delegates.
  // How: Bail cleanly when outbox or notification delegates are unavailable on the passed client.
  // Invariant: Real Prisma transactions and PrismaService always expose these delegates.
  if (
    typeof tx.outboxMessage?.findFirst !== "function" ||
    typeof tx.notification?.findFirst !== "function"
  ) {
    return null;
  }

  const latestPublished = await tx.outboxMessage.findFirst({
    where: {
      aggregateType: toPrismaOutboxAggregateType(
        OUTBOX_AGGREGATE_TYPES.notification,
      ),
      aggregateId: input.assessmentId,
      eventType: NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail,
      status: toPrismaOutboxStatus(OUTBOX_STATUSES.published),
      publishedAt: { not: null },
      ...(input.excludeOutboxMessageId
        ? { id: { not: input.excludeOutboxMessageId } }
        : {}),
    },
    orderBy: { publishedAt: "desc" },
    select: { id: true, publishedAt: true },
  });

  if (!latestPublished?.publishedAt) {
    return null;
  }

  // Why: Once the owner submits any answer (`HUMAN_ANSWER_RECORDED`), subsequent HITL prompts represent a fresh turn and warrant a new email.
  // How: Query the immutable AuditEvent index on `(resourceId, eventType, createdAt)` for answers recorded strictly after `publishedAt`.
  // Invariant: Never checks Assessment state alone, preserving multi-question partial-answer rounds cleanly.
  if (typeof tx.auditEvent?.findFirst === "function") {
    const answerAfterEmail = await tx.auditEvent.findFirst({
      where: {
        resourceType: toPrismaAuditResourceType(
          AUDIT_RESOURCE_TYPES.assessment,
        ),
        resourceId: input.assessmentId,
        eventType: ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.HUMAN_ANSWER_RECORDED,
        createdAt: { gt: latestPublished.publishedAt },
      },
      select: { id: true },
    });
    if (answerAfterEmail) {
      return null;
    }
  }

  // Enqueue-time branch: caller already checked for prior OPEN notifications before inserting new rows.
  if (input.priorOpenCreatedAt) {
    return input.priorOpenCreatedAt.getTime() <=
      latestPublished.publishedAt.getTime()
      ? latestPublished.id
      : null;
  }

  // Delivery-time branch: if another outbox row for this assessment was published at/after our enqueue time without an intervening answer, skip duplicate delivery.
  if (
    input.queuedAt &&
    latestPublished.publishedAt.getTime() >= input.queuedAt.getTime()
  ) {
    return latestPublished.id;
  }

  // Delivery-time fallback: if an unanswered OPEN notification predates or coincides with `latestPublished.publishedAt`, the owner was already notified for this waiting round.
  const openBeforePublished = await tx.notification.findFirst({
    where: {
      recipientUserId: input.recipientUserId,
      assessmentId: input.assessmentId,
      resolutionState: toPrismaNotificationResolutionState(
        NOTIFICATION_RESOLUTION_STATES.open,
      ),
      createdAt: { lte: latestPublished.publishedAt },
    },
    select: { id: true },
  });

  return openBeforePublished ? latestPublished.id : null;
}
