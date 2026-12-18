import {
  AUDIT_ACTOR_TYPES,
  AUDIT_REDACTION_STATUSES,
} from "@lcsp/contracts/audit";
import {
  COMPLIANCE_CHANGE_EMAIL_TYPES,
  COMPLIANCE_MONITORING_OUTBOX_EVENT_TYPES,
  COMPLIANCE_PAUSE_EMAIL_REASONS,
  compliancePlanSummarySchema,
  complianceChangeEmailOutboxPayloadSchema,
  type ComplianceChangeEmailOutboxPayload,
  type ComplianceChangeEmailState,
  type ComplianceMonitorPauseReason,
  type CompliancePauseEmailReason,
  type CompliancePlanSummaryRepository,
} from "@lcsp/contracts/compliance-monitoring";
import {
  buildOutboxMessageInput,
  OUTBOX_AGGREGATE_TYPES,
} from "@lcsp/contracts/outbox";
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  fromPrismaComplianceChangeEventKind,
  toPrismaComplianceChangeEventState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { COMPLIANCE_MONITORING_SYSTEM_ACTOR } from "../../config/compliance-monitoring.config.js";
import { repositoryChangePayloadSchema } from "../../schemas/repository-change-payload.schema.js";

const PAUSE_EMAIL_REASON_VALUES: readonly ComplianceMonitorPauseReason[] =
  Object.values(COMPLIANCE_PAUSE_EMAIL_REASONS);

/**
 * Business purpose: Tell the owner when an operational pause needs their attention.
 * Business rules:
 * - Only contract-listed pause reasons may produce an email.
 * Execution flow:
 * 1. Check the reason against the supported notification reasons.
 * Failure cases:
 * - An owner-initiated pause or ineligible baseline does not qualify.
 * Side effects:
 * - Pure eligibility check.
 */
export function isPauseEmailReason(
  reason: ComplianceMonitorPauseReason,
): reason is CompliancePauseEmailReason {
  return PAUSE_EMAIL_REASON_VALUES.includes(reason);
}

/**
 * Business purpose: Deduplicate notification retries for a change event.
 * Business rules:
 * - Each owner, event and notified state has one durable email identity.
 * Execution flow:
 * 1. Combine the owner, event and state in the change-email namespace.
 * Failure cases:
 * - None for validated identities and states.
 * Side effects:
 * - Returns a key for the caller to persist in the outbox.
 */
export function changeEmailIdempotencyKey(input: {
  ownerId: string;
  eventId: string;
  state: ComplianceChangeEmailState;
}): string {
  return `compliance-change-email:${input.ownerId}:${input.eventId}:${input.state}`;
}

/**
 * Business purpose: Limit repeat pause notifications while still informing the owner of new incidents.
 * Business rules:
 * - One email per owner, monitor, reason and UTC day.
 * Execution flow:
 * 1. Derive the UTC date from the transition time.
 * 2. Add the date to the pause identity.
 * Failure cases:
 * - An invalid transition time cannot produce a key.
 * Side effects:
 * - Returns a key without enqueueing an email.
 */
export function pauseEmailIdempotencyKey(input: {
  ownerId: string;
  monitorId: string;
  pauseReason: CompliancePauseEmailReason;
  now: Date;
}): string {
  const day = input.now.toISOString().slice(0, 10);
  return `compliance-monitor-paused-email:${input.ownerId}:${input.monitorId}:${input.pauseReason}:${day}`;
}

/**
 * Why: Tell the monitor's owner, durably and without ever delaying a state change, that a change needs their attention
 * or that monitoring stopped.
 * How: Enqueues one outbox row per (owner, event, state) or (owner, monitor, reason, day) inside the caller's
 * transaction, so the row exists exactly when the state change does; the e-mail itself is sent later by the outbox
 * publisher.
 * Invariant: The only recipient is the monitor's owner; rows carry ids, commits and counts only, and a repeated call for
 * the same key never creates a second row.
 */
@Injectable()
export class MonitorEmailEnqueuerService {
  constructor(private readonly outbox: OutboxRepository) {}

  /**
   * Business purpose: Tell the owner a repository or legal change was planned (notify only) or now waits for their
   * approval, so they can open the reassessment plan and decide.
   * Business rules:
   * - Only events of this owner's monitor that currently sit in the notified state produce a row; a concurrently
   *   dismissed or executed event is not announced.
   * - The row carries the plan summary (exact commits, candidate counts, legal changes); when the plan could not be built
   *   it carries the commits of the event and the failure code instead of misleading zero counts.
   * - The key is owner + event + state, so a replay, a retry or a second planner pass never sends a second e-mail for
   *   the same transition, while a later move from PLANNED to AWAITING_APPROVAL is announced again.
   * - Whether the owner wants e-mail (preference), the language and SMTP are decided at delivery time, not here.
   * Execution flow:
   * 1. Read the owner's events in the given state and the monitor's repositories.
   * 2. Build and validate one payload per event.
   * 3. Enqueue one outbox row per event under its idempotency key.
   * Failure cases:
   * - Database errors propagate and roll the caller's state change back, so a change is never recorded without its
   *   notification.
   * Side effects:
   * - Writes outbox rows in the caller's transaction; sends nothing.
   */
  async enqueueChangeEmails(
    tx: Prisma.TransactionClient,
    input: {
      ownerId: string;
      monitorId: string;
      eventIds: readonly string[];
      state: ComplianceChangeEmailState;
    },
  ): Promise<number> {
    if (input.eventIds.length === 0) return 0;
    const events = await tx.complianceChangeEvent.findMany({
      where: {
        id: { in: [...input.eventIds] },
        ownerId: input.ownerId,
        monitorId: input.monitorId,
        state: toPrismaComplianceChangeEventState(input.state),
      },
    });
    if (events.length === 0) return 0;
    const monitored = await tx.complianceMonitorRepository.findMany({
      where: { monitorId: input.monitorId },
    });
    for (const event of events) {
      const summary = compliancePlanSummarySchema.safeParse(event.planSummary);
      const planned = summary.success ? summary.data : null;
      const repositories: CompliancePlanSummaryRepository[] =
        planned && planned.repositories.length > 0
          ? planned.repositories
          : repositoriesOfPayload(event.payload, monitored);
      const payload = complianceChangeEmailOutboxPayloadSchema.parse({
        emailType: COMPLIANCE_CHANGE_EMAIL_TYPES.CHANGE_DETECTED,
        ownerId: input.ownerId,
        monitorId: input.monitorId,
        eventId: event.id,
        eventKind: fromPrismaComplianceChangeEventKind(event.kind),
        state: input.state,
        correlationId: `compliance-monitor-email:${event.id}`,
        repositories,
        counts: {
          potentiallyAffected: planned?.potentiallyAffected ?? 0,
          unchangedCandidates: planned?.unchangedCandidates ?? 0,
        },
        ...(planned?.legal && planned.legal.length > 0
          ? { legal: planned.legal }
          : {}),
        ...(planned?.failureCode
          ? { planFailureCode: planned.failureCode }
          : {}),
      });
      await this.enqueue(tx, {
        monitorId: input.monitorId,
        payload,
        idempotencyKey: changeEmailIdempotencyKey({
          ownerId: input.ownerId,
          eventId: event.id,
          state: input.state,
        }),
        result: "CHANGE_DETECTED",
      });
    }
    return events.length;
  }

  /**
   * Business purpose: Tell the owner monitoring stopped for a reason they must act on (lost repository access, deleted
   * branch, exhausted budget, open circuit), because a silent monitor would let freshness go stale unnoticed.
   * Business rules:
   * - Only the four system reasons are announced; a pause the owner asked for, or an ineligible baseline, is not.
   * - Only the owner of an existing monitor is addressed; a foreign or missing monitor produces nothing.
   * - At most one e-mail per owner, monitor, reason and UTC day, so a flapping condition cannot flood the owner.
   * Execution flow:
   * 1. Skip reasons that are not announced and monitors the owner does not have.
   * 2. Read the monitor's repositories and build the payload.
   * 3. Enqueue one outbox row under the daily idempotency key.
   * Failure cases:
   * - Database errors propagate and roll the caller's pause back, so a pause is never recorded without its notification.
   * Side effects:
   * - Writes one outbox row in the caller's transaction; sends nothing.
   */
  async enqueuePauseEmail(
    tx: Prisma.TransactionClient,
    input: {
      ownerId: string;
      monitorId: string;
      reason: ComplianceMonitorPauseReason;
      now: Date;
    },
  ): Promise<boolean> {
    if (!isPauseEmailReason(input.reason)) return false;
    const monitor = await tx.complianceMonitor.findFirst({
      where: { id: input.monitorId, ownerId: input.ownerId },
      select: { id: true },
    });
    if (!monitor) return false;
    const monitored = await tx.complianceMonitorRepository.findMany({
      where: { monitorId: input.monitorId },
    });
    const payload = complianceChangeEmailOutboxPayloadSchema.parse({
      emailType: COMPLIANCE_CHANGE_EMAIL_TYPES.MONITOR_PAUSED,
      ownerId: input.ownerId,
      monitorId: input.monitorId,
      pauseReason: input.reason,
      correlationId: `compliance-monitor-paused:${input.monitorId}`,
      repositories: monitored.map((row) => ({
        repositoryKey: row.repositoryKey,
        repositoryFullName: row.repositoryFullName ?? row.repositoryKey,
        previousCommit: row.baselineCommit,
        targetCommit: row.lastObservedCommit ?? row.baselineCommit,
      })),
      counts: { potentiallyAffected: 0, unchangedCandidates: 0 },
    });
    await this.enqueue(tx, {
      monitorId: input.monitorId,
      payload,
      idempotencyKey: pauseEmailIdempotencyKey({
        ownerId: input.ownerId,
        monitorId: input.monitorId,
        pauseReason: input.reason,
        now: input.now,
      }),
      result: "MONITOR_PAUSED",
    });
    return true;
  }

  /**
   * Business purpose: Write one monitoring e-mail into the transactional outbox.
   * Business rules:
   * - The row is addressed to the monitor aggregate, signed by the monitoring service actor and stores the already
   *   validated payload; the idempotency key makes the write a no-op when the row exists.
   * Execution flow:
   * 1. Build the canonical outbox message input.
   * 2. Enqueue it in the caller's transaction.
   * Failure cases:
   * - Persistence failures propagate to the caller's transaction.
   * Side effects:
   * - Inserts (or finds) one outbox row.
   */
  private async enqueue(
    tx: Prisma.TransactionClient,
    input: {
      monitorId: string;
      payload: ComplianceChangeEmailOutboxPayload;
      idempotencyKey: string;
      result: string;
    },
  ): Promise<void> {
    await this.outbox.enqueue(
      buildOutboxMessageInput({
        aggregateType: OUTBOX_AGGREGATE_TYPES.complianceMonitor,
        aggregateId: input.monitorId,
        eventType: COMPLIANCE_MONITORING_OUTBOX_EVENT_TYPES.changeEmail,
        correlationId: input.payload.correlationId,
        causationId: input.payload.correlationId,
        actor: {
          id: COMPLIANCE_MONITORING_SYSTEM_ACTOR,
          type: AUDIT_ACTOR_TYPES.service,
        },
        result: input.result,
        redactionStatus: AUDIT_REDACTION_STATUSES.redacted,
        idempotencyKey: input.idempotencyKey,
        payload: input.payload,
      }),
      tx,
    );
  }
}

/**
 * Business purpose: Show the owner which repositories and commits caused a change notification.
 * Business rules:
 * - Use only validated commit pairs and the same monitor's repository names.
 * Execution flow:
 * 1. Parse the stored change payload.
 * 2. Resolve each tracked repository label, falling back to its key if the label is missing.
 * Failure cases:
 * - Invalid or unrelated payloads contribute no repository entries.
 * Side effects:
 * - Builds the email data in memory.
 */
function repositoriesOfPayload(
  payload: unknown,
  monitored: ReadonlyArray<{
    repositoryKey: string;
    repositoryFullName?: string;
  }>,
): CompliancePlanSummaryRepository[] {
  const parsed = repositoryChangePayloadSchema.safeParse(payload);
  if (!parsed.success) return [];
  return Object.entries(parsed.data.repositories).map(([key, commits]) => ({
    repositoryKey: key,
    repositoryFullName:
      monitored.find((row) => row.repositoryKey === key)?.repositoryFullName ??
      key,
    previousCommit: commits.baseCommit,
    targetCommit: commits.targetCommit,
  }));
}
