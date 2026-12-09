import { HttpStatus, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { AUDIT_DECISIONS, AUDIT_EVENT_TYPES } from "@lcsp/contracts/audit";
import {
  LEGAL_DISCOVERY_ERROR_CODES as Errors,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_RUN_COMMAND,
  LEGAL_DISCOVERY_RUN_STATES as RUN,
  LEGAL_DISCOVERY_SOURCES,
  backfillProgressSchema,
  type BackfillBatchProgress,
  type BackfillProgress,
  type JobState,
} from "@lcsp/contracts/legal-discovery";
import { OUTBOX_AGGREGATE_TYPES } from "@lcsp/contracts/outbox";

import type { LegalDiscoveryConfig } from "../../../../config/config.types.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import {
  fromPrismaRunState,
  toPrismaJobKind,
  toPrismaRunState,
  toPrismaSource,
} from "../../infrastructure/discovery-status.mapper.js";

const SOURCE = LEGAL_DISCOVERY_SOURCES.vbpl;
const JOB_KIND = LEGAL_DISCOVERY_JOB_KINDS.backfill;
const JOB_KEY = {
  source_jobKind: {
    source: toPrismaSource(SOURCE),
    jobKind: toPrismaJobKind(JOB_KIND),
  },
} as const;

/** A running backfill with no recorded progress for this long has lost its worker or its command. */
export const BACKFILL_STALL_AFTER_MS = 30 * 60_000;
const MAX_FILE_INDEX = 4;

const EMPTY_PROGRESS: BackfillProgress = {
  scannedUrls: 0,
  gatewayReads: 0,
  candidatesFound: 0,
  skippedDocuments: 0,
  fileIndex: 1,
};

type Actor = { actorId: string; correlationId: string };
type JobRow = Prisma.LegalDiscoveryJobStateGetPayload<object>;

/**
 * Business purpose: Let an administrator start, watch and stop the one-time scan of VBPL's document list, which
 * takes many hours at the polite request rate, without a long-running process that could be lost.
 *
 * Business rules and flow are documented per method. The scan is chained: each recorded batch queues the next.
 */
@Injectable()
export class LegalDiscoveryBackfillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    private readonly outbox: OutboxRepository,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Business purpose: Tell whether this deployment allows the VBPL backfill, so the page can hide it and the
   * API can refuse it.
   *
   * Business rules:
   * - Off unless a person switched `LEGAL_DISCOVERY_VBPL_BACKFILL_ENABLED` on after reviewing the source's terms.
   *
   * Execution flow:
   * 1. Read the discovery configuration flag.
   *
   * Failure cases:
   * - A missing configuration reads as disabled.
   *
   * Side effects:
   * - Read-only: reads configuration only.
   */
  isEnabled(): boolean {
    return (
      this.configService.get<LegalDiscoveryConfig>("legalDiscovery")
        ?.vbplBackfillEnabled === true
    );
  }

  /**
   * Business purpose: Begin, resume or restart the scan at an administrator's request.
   *
   * Business rules:
   * - Refused with BACKFILL_DISABLED when the deployment has not enabled the backfill.
   * - A run that made progress in the last 30 minutes cannot be started again (BACKFILL_ALREADY_RUNNING); one
   *   that did not is stalled (lost command or dead worker) and is re-queued from its cursor.
   * - A stopped or failed run resumes from its cursor and keeps its totals; a finished run starts over from the
   *   first sitemap file with zeroed totals.
   * - Two administrators starting together queue exactly one command: the run state is claimed with a
   *   conditional write and only the winner queues.
   *
   * Execution flow:
   * 1. Check the switch, then read the job state in one transaction.
   * 2. Claim the run (create the first run, or update the row only if it still has the state that was read).
   * 3. Queue the run command and write the audit event in the same transaction.
   *
   * Failure cases:
   * - BACKFILL_DISABLED and BACKFILL_ALREADY_RUNNING (both 409); losing a concurrent claim is also
   *   BACKFILL_ALREADY_RUNNING.
   *
   * Side effects:
   * - Writes the job state, one outbox command and one audit event with the administrator as actor.
   */
  async start(input: Actor): Promise<JobState> {
    if (!this.isEnabled()) throw this.refused(Errors.BACKFILL_DISABLED, input);
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await tx.legalDiscoveryJobState.findUnique({
        where: JOB_KEY,
      });
      const now = new Date();
      const claimed = await this.claim(tx, current, now, input);
      await this.outbox.enqueue(
        {
          aggregateType: OUTBOX_AGGREGATE_TYPES.legalSource,
          aggregateId: `${SOURCE}:${JOB_KIND}`,
          eventType: LEGAL_DISCOVERY_RUN_COMMAND,
          correlationId: input.correlationId,
          idempotencyKey: runKey(now, claimed.cursor),
          payload: commandPayload(now, claimed.cursor),
        },
        tx,
      );
      await this.audit.writeInTx(
        {
          eventType: AUDIT_EVENT_TYPES.legalDiscoveryBackfillStarted,
          actorId: input.actorId,
          decision: AUDIT_DECISIONS.allow,
          correlationId: input.correlationId,
          payload: { source: SOURCE, resumedFromCursor: claimed.cursor },
        },
        tx,
      );
      return claimed;
    });
    return toBackfillState(row);
  }

  /**
   * Business purpose: Stop the scan at an administrator's request without losing its place.
   *
   * Business rules:
   * - Only a running scan is stopped; stopping anything else changes nothing and reports the current state.
   * - The cursor and totals stay, so Start resumes from where it stopped; a batch already in flight finishes and
   *   is recorded, but no further batch is queued.
   *
   * Execution flow:
   * 1. Move RUNNING to STOPPED with a conditional update.
   * 2. When a run was stopped, write the audit event; return the current state.
   *
   * Failure cases:
   * - Database errors propagate; a scan that is not running is not an error.
   *
   * Side effects:
   * - May write the job state and one audit event with the administrator as actor.
   */
  async stop(input: Actor): Promise<JobState> {
    const changed = await this.prisma.legalDiscoveryJobState.updateMany({
      where: { ...flatKey(), runState: toPrismaRunState(RUN.running) },
      data: { runState: toPrismaRunState(RUN.stopped) },
    });
    if (changed.count > 0) {
      await this.audit.write({
        eventType: AUDIT_EVENT_TYPES.legalDiscoveryBackfillStopped,
        actorId: input.actorId,
        decision: AUDIT_DECISIONS.allow,
        correlationId: input.correlationId,
        payload: { source: SOURCE },
      });
    }
    const row = await this.prisma.legalDiscoveryJobState.findUnique({
      where: JOB_KEY,
    });
    return toBackfillState(row);
  }

  /**
   * Business purpose: Keep the scan going, or end it, once a batch has been saved.
   *
   * Business rules:
   * - Totals always grow by the batch just saved (the work was done and its candidates stored), whatever the run
   *   state; a page whose cursor equals the stored one is a repeat of an already recorded page and adds nothing
   *   and queues nothing.
   * - A finished page ends the run. Otherwise, only a RUNNING run queues the next batch; after a stop nothing
   *   more is queued.
   * - The next command's idempotency key includes the run start and the cursor, so a repeated page cannot queue
   *   a second command.
   *
   * Execution flow:
   * 1. Skip when the page repeats the stored cursor.
   * 2. Add the batch totals (including newly created candidates) and stamp the progress time.
   * 3. Mark the run finished, or queue the next command while it is RUNNING.
   *
   * Failure cases:
   * - Failures propagate to `recordPage`, which rolls back the candidates and the cursor with it.
   *
   * Side effects:
   * - Updates the job state and may queue one outbox command, all inside the caller's transaction.
   */
  async afterPage(
    tx: Prisma.TransactionClient,
    input: {
      previousCursor: string | null;
      nextCursor: string | null;
      finished: boolean;
      progress?: BackfillBatchProgress;
      created: number;
      correlationId: string;
    },
  ): Promise<void> {
    if (input.nextCursor !== null && input.nextCursor === input.previousCursor)
      return;
    const row = await tx.legalDiscoveryJobState.findUnique({ where: JOB_KEY });
    if (!row) return;
    const totals = addProgress(
      parseProgress(row.progress),
      input.progress,
      input.created,
      input.nextCursor,
    );
    const finished = input.finished;
    await tx.legalDiscoveryJobState.update({
      where: JOB_KEY,
      data: {
        progress: totals,
        progressAt: new Date(),
        ...(finished ? { runState: toPrismaRunState(RUN.finished) } : {}),
      },
    });
    // A deployment that switched the backfill off stops the scan here instead of queueing another batch.
    if (
      !finished &&
      !this.isEnabled() &&
      row.runState === toPrismaRunState(RUN.running)
    ) {
      await tx.legalDiscoveryJobState.update({
        where: JOB_KEY,
        data: { runState: toPrismaRunState(RUN.stopped) },
      });
      return;
    }
    if (!finished && row.runState === toPrismaRunState(RUN.running)) {
      await this.outbox.enqueue(
        {
          aggregateType: OUTBOX_AGGREGATE_TYPES.legalSource,
          aggregateId: `${SOURCE}:${JOB_KIND}`,
          eventType: LEGAL_DISCOVERY_RUN_COMMAND,
          correlationId: input.correlationId,
          idempotencyKey: runKey(row.runStartedAt, input.nextCursor),
          payload: commandPayload(row.runStartedAt, input.nextCursor),
        },
        tx,
      );
    }
  }

  /**
   * Business purpose: Stop a scan whose batch failed so it does not retry blindly against a source that is
   * blocking or has changed.
   *
   * Business rules:
   * - Only a RUNNING scan is stopped; the failure code recorded by the caller stays visible and the cursor is
   *   untouched, so an administrator can resume later.
   *
   * Execution flow:
   * 1. Move RUNNING to STOPPED with a conditional update.
   *
   * Failure cases:
   * - Database errors propagate to the caller.
   *
   * Side effects:
   * - May update the job state.
   */
  async haltAfterFailure(): Promise<void> {
    await this.prisma.legalDiscoveryJobState.updateMany({
      where: { ...flatKey(), runState: toPrismaRunState(RUN.running) },
      data: { runState: toPrismaRunState(RUN.stopped) },
    });
  }

  /**
   * Business purpose: Decide what a Start request means for the current state and claim it atomically.
   *
   * Business rules:
   * - See `start`: first run, stalled re-queue, resume and restart are the allowed transitions; a fresh RUNNING
   *   run and a lost claim are BACKFILL_ALREADY_RUNNING.
   *
   * Execution flow:
   * 1. Create the first run, or reject a fresh RUNNING one.
   * 2. Update the row only if its run state and start time are still those read; otherwise someone else won.
   *
   * Failure cases:
   * - BACKFILL_ALREADY_RUNNING (409).
   *
   * Side effects:
   * - Writes the job state inside the caller's transaction.
   */
  private async claim(
    tx: Prisma.TransactionClient,
    current: JobRow | null,
    now: Date,
    input: Actor,
  ): Promise<JobRow> {
    const running = toPrismaRunState(RUN.running);
    if (!current) {
      try {
        return await tx.legalDiscoveryJobState.create({
          data: {
            source: toPrismaSource(SOURCE),
            jobKind: toPrismaJobKind(JOB_KIND),
            runState: running,
            runStartedAt: now,
            progress: EMPTY_PROGRESS,
            progressAt: now,
          },
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
          throw this.refused(Errors.BACKFILL_ALREADY_RUNNING, input);
        throw error;
      }
    }
    const lastSeen = current.progressAt ?? current.runStartedAt;
    if (
      current.runState === running &&
      lastSeen &&
      now.getTime() - lastSeen.getTime() < BACKFILL_STALL_AFTER_MS
    )
      throw this.refused(Errors.BACKFILL_ALREADY_RUNNING, input);
    const restart = current.runState === toPrismaRunState(RUN.finished);
    const won = await tx.legalDiscoveryJobState.updateMany({
      where: {
        id: current.id,
        runState: current.runState,
        runStartedAt: current.runStartedAt,
      },
      data: {
        runState: running,
        runStartedAt: now,
        progressAt: now,
        ...(restart ? { cursor: null, progress: EMPTY_PROGRESS } : {}),
      },
    });
    if (won.count === 0)
      throw this.refused(Errors.BACKFILL_ALREADY_RUNNING, input);
    return tx.legalDiscoveryJobState.findUniqueOrThrow({ where: JOB_KEY });
  }

  /**
   * Business purpose: Build the problem an administrator sees when a Start is not allowed.
   *
   * Business rules:
   * - Both refusals are conflicts (409) with the contract error code.
   *
   * Execution flow:
   * 1. Create the problem exception with the request's correlation id.
   *
   * Failure cases:
   * - None thrown here; the caller throws the returned exception.
   *
   * Side effects:
   * - Pure: no I/O, persistence or network.
   */
  private refused(code: string, input: Actor) {
    return problemException(code, input.correlationId, {
      status: HttpStatus.CONFLICT,
    });
  }
}

/**
 * Business purpose: Give each queued backfill command a key that is unique per run and per cursor, so repeats
 * collapse but a restart or resume is never mistaken for an earlier command.
 *
 * Business rules:
 * - The key combines the run start time and the cursor the command will continue from.
 *
 * Execution flow:
 * 1. Join a fixed prefix, the run start in milliseconds and the cursor (or "start").
 *
 * Failure cases:
 * - None thrown; a missing run start reads as zero.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function runKey(runStartedAt: Date | null, cursor: string | null): string {
  return `legal-discovery:${SOURCE}:${JOB_KIND}:${runStartedAt?.getTime() ?? 0}:${cursor ?? "start"}`;
}

/**
 * Business purpose: Tell the worker which run a queued batch belongs to and which position it continues from, so
 * a command left over from an earlier run or an earlier position can be recognized and dropped.
 *
 * Business rules:
 * - The command carries the run start and the cursor the batch must start from; the worker does nothing when
 *   either no longer matches the job state.
 *
 * Execution flow:
 * 1. Build the payload from the run start time and the cursor.
 *
 * Failure cases:
 * - None thrown; a missing run start reads as the epoch.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function commandPayload(runStartedAt: Date | null, cursor: string | null) {
  return {
    source: SOURCE,
    jobKind: JOB_KIND,
    runStartedAt: (runStartedAt ?? new Date(0)).toISOString(),
    fromCursor: cursor,
  };
}

/**
 * Business purpose: Address the one backfill job row in conditional writes, so a state change happens only if the
 * row is still in the state the caller expects.
 *
 * Business rules:
 * - The backfill job is always source VBPL, kind BACKFILL.
 *
 * Execution flow:
 * 1. Return the source and job kind as a flat filter usable by `updateMany`.
 *
 * Failure cases:
 * - None thrown; the filter simply matches no row when the backfill never ran.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function flatKey() {
  return {
    source: toPrismaSource(SOURCE),
    jobKind: toPrismaJobKind(JOB_KIND),
  };
}

/**
 * Business purpose: Read stored backfill totals back into their contract shape, tolerating an empty or damaged value.
 *
 * Business rules:
 * - Anything that is not valid totals reads as zero totals, so a bad row never blocks the scan.
 *
 * Execution flow:
 * 1. Validate the stored JSON against the progress schema.
 *
 * Failure cases:
 * - None thrown; invalid JSON yields the empty totals.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function parseProgress(value: Prisma.JsonValue | null): BackfillProgress {
  const parsed = backfillProgressSchema.safeParse(value);
  return parsed.success ? parsed.data : { ...EMPTY_PROGRESS };
}

/**
 * Business purpose: Add one batch to the running totals and derive which sitemap file is being read.
 *
 * Business rules:
 * - Counters only grow; the file index comes from the cursor (`<file>:<offset>`), clamped to 1 to 4, and
 *   keeps the previous value when the cursor cannot be read.
 *
 * Execution flow:
 * 1. Sum each counter with the batch's, add the newly created candidates, read the file from the cursor.
 *
 * Failure cases:
 * - None thrown; a cursor that cannot be read keeps the previous file index and missing batch totals add zero.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function addProgress(
  previous: BackfillProgress,
  batch: BackfillBatchProgress | undefined,
  created: number,
  cursor: string | null,
): BackfillProgress {
  const file = Number(/^(\d+):/u.exec(cursor ?? "")?.[1]);
  return {
    scannedUrls: previous.scannedUrls + (batch?.scannedUrls ?? 0),
    gatewayReads: previous.gatewayReads + (batch?.gatewayReads ?? 0),
    skippedDocuments:
      previous.skippedDocuments + (batch?.skippedDocuments ?? 0),
    candidatesFound: previous.candidatesFound + created,
    fileIndex:
      Number.isInteger(file) && file >= 1
        ? Math.min(file, MAX_FILE_INDEX)
        : previous.fileIndex,
  };
}

/**
 * Business purpose: Show a backfill job row to administrators and the worker in the shared job-state shape.
 *
 * Business rules:
 * - A job that never ran reads as an empty state with no run state.
 *
 * Execution flow:
 * 1. Copy cursor, failure, run state, totals and times; convert dates to ISO strings.
 *
 * Failure cases:
 * - None thrown; a missing row yields the empty state and damaged stored totals read as zero totals.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function toBackfillState(row: JobRow | null): JobState {
  return {
    source: SOURCE,
    jobKind: JOB_KIND,
    cursor: row?.cursor ?? null,
    lastSuccessAt: row?.lastSuccessAt?.toISOString() ?? null,
    lastFailureAt: row?.lastFailureAt?.toISOString() ?? null,
    lastFailureCode: row?.lastFailureCode ?? null,
    runState: row?.runState ? fromPrismaRunState(row.runState) : null,
    progress: row?.progress ? parseProgress(row.progress) : null,
    progressAt: row?.progressAt?.toISOString() ?? null,
    runStartedAt: row?.runStartedAt?.toISOString() ?? null,
  };
}
