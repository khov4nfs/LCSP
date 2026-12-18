import { randomUUID } from "node:crypto";

import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  type ComplianceChangeEventState,
  type ComplianceMonitorPauseReason,
  type ComplianceMonitorRepositoryState,
} from "@lcsp/contracts/compliance-monitoring";
import { HttpException, Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  fromPrismaComplianceChangeEventState,
  toPrismaComplianceChangeEventKind,
  toPrismaComplianceChangeEventState,
  toPrismaComplianceMonitorPauseReason,
  toPrismaComplianceMonitorRepositoryState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { RepositoryRevisionResolver } from "../../../github-integration/application/services/repository-revision-resolver.service.js";
import {
  BRANCH_MISSING_CONFIRMATIONS,
  COMPLIANCE_MONITORING_OPTIONS,
  type ComplianceMonitoringOptions,
} from "../../config/compliance-monitoring.config.js";
import { sameCommit } from "../../domain/commit-identity.js";
import {
  COALESCE_ACTIONS,
  coalesce,
  repositoryVersionChangedDedupeKey,
  type CoalesceDecision,
  type RepositoryTargets,
} from "../../domain/event-coalescing.js";
import {
  backoffDelayMs,
  classifyHeadFailure,
  HEAD_FAILURE_KINDS,
} from "../../domain/observation-policy.js";
import { repositoryChangePayloadSchema } from "../../schemas/repository-change-payload.schema.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";

/** A repository row leased by the poll runner, with what the observer needs from its monitor. */
export interface ClaimedRepository {
  monitorId: string;
  ownerId: string;
  baselineAssessmentId: string;
  repositoryKey: string;
  connectionId: string;
  repositoryFullName: string;
  branch: string;
  baselineCommit: string;
}

/** What one observation did, for the runner's log and for tests. */
export const OBSERVATION_OUTCOMES = {
  /** The branch head equals the baseline and no change is open. */
  HEAD_UNCHANGED: "HEAD_UNCHANGED",
  /** A change was opened, extended or replaced. */
  CHANGE_RECORDED: "CHANGE_RECORDED",
  /** The settle window elapsed with a stable head: the event is READY. */
  CHANGE_SETTLED: "CHANGE_SETTLED",
  /** The change disappeared and its event was superseded. */
  CHANGE_CLEARED: "CHANGE_CLEARED",
  /** The head is known and nothing needed to change. */
  NO_CHANGE: "NO_CHANGE",
  /** Repository access was lost: the repository and the monitor are paused. */
  ACCESS_LOST: "ACCESS_LOST",
  /** The branch was not found once; a second observation decides. */
  BRANCH_MISSING: "BRANCH_MISSING",
  /** The branch was not found twice in a row: the repository and the monitor are paused. */
  BRANCH_DELETED: "BRANCH_DELETED",
  /** A transient provider error: the next check was pushed back. */
  BACKED_OFF: "BACKED_OFF",
  /** The monitor or repository changed state while the provider was queried: nothing was recorded. */
  SKIPPED: "SKIPPED",
} as const;
export type ObservationOutcome =
  (typeof OBSERVATION_OUTCOMES)[keyof typeof OBSERVATION_OUTCOMES];

/** Events a repository change is coalesced into, as stored states. */
const OPEN_COALESCING_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
  COMPLIANCE_CHANGE_EVENT_STATES.READY,
  COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
];

/** Events that already settled (or are in flight) for a head, so the same head never opens a second event. */
const HANDLED_EVENT_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.PLANNED,
  COMPLIANCE_CHANGE_EVENT_STATES.EXECUTING,
  COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED,
  COMPLIANCE_CHANGE_EVENT_STATES.DISMISSED,
  COMPLIANCE_CHANGE_EVENT_STATES.FAILED,
];

/**
 * Business purpose: Read the stable problem code out of a refusal raised by the revision resolver, so the observer
 * reacts to the reason (lost access, missing branch) instead of a message.
 * Business rules:
 * - Only problem envelopes carry a code; any other error (network, bug) has none and is treated as transient.
 * Execution flow:
 * 1. Accept only HTTP exceptions whose body holds a `problem.code` string.
 * Failure cases:
 * - Returns undefined for anything else; never throws.
 * Side effects:
 * - Pure; no persistence.
 */
function problemCodeOf(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body: unknown = error.getResponse();
  if (typeof body !== "object" || body === null || !("problem" in body)) {
    return undefined;
  }
  const problem = (body as { problem?: { code?: unknown } }).problem;
  return typeof problem?.code === "string" ? problem.code : undefined;
}

/** The repository row as re-read under the monitor lock, with the monitor's failure counter. */
type LockedRepository = Prisma.ComplianceMonitorRepositoryGetPayload<object> & {
  consecutiveFailures: number;
};

@Injectable()
export class RepositoryHeadObserverService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly revisions: RepositoryRevisionResolver,
    private readonly freshness: FreshnessProjectorService,
    @Inject(COMPLIANCE_MONITORING_OPTIONS)
    private readonly options: ComplianceMonitoringOptions,
  ) {}

  /**
   * Business purpose: Learn where one monitored branch points now and turn what changed into the monitor's single
   * pending change, so owners hear about new code once per stable burst of pushes and never about untracked branches.
   * Business rules:
   * - Only the branch the monitor subscribed to is looked up, with the owner's own connection and never the default
   *   branch; a push to any other branch is never seen, so it creates no event.
   * - A head equal to the baseline commit only refreshes the observation time; nothing else changes.
   * - A different head is coalesced into the monitor's one open repository-change event (see `coalesce`).
   * - Lost access pauses the repository and the monitor; a branch must be missing in two consecutive observations
   *   before it counts as deleted; transient provider errors only back the next check off.
   * - The observer never starts a reassessment and never touches the baseline assessment.
   * - The provider is queried outside any transaction; if the monitor was paused or edited meanwhile, the result is
   *   discarded.
   * Execution flow:
   * 1. Resolve the branch head through the owner's connection.
   * 2. Under a lock on the monitor, re-check that it is still enabled and the repository still active.
   * 3. Record the head, the lost access, the missing branch or the transient failure in one transaction and re-project
   *   the monitor's freshness in that same transaction.
   * Failure cases:
   * - Provider failures are classified, never thrown; database failures roll the transaction back and propagate so the
   *   runner can log them (the lease already pushed the next check back).
   * Side effects:
   * - Calls the provider; updates the repository, the monitor and its repository-change event, and the monitor's stored
   *   freshness, in one transaction. No notification or reassessment is started here.
   */
  async observe(
    claim: ClaimedRepository,
    now: Date = new Date(),
  ): Promise<ObservationOutcome> {
    const correlationId = `compliance-monitor-poll:${randomUUID()}`;
    let head: string | null = null;
    let failureCode: string | undefined;
    try {
      const resolved = await this.revisions.resolveForReassessment({
        actorId: claim.ownerId,
        assessmentId: claim.baselineAssessmentId,
        connectionId: claim.connectionId,
        selector: { branch: claim.branch },
        correlationId,
      });
      head = resolved.commitSha;
    } catch (error: unknown) {
      failureCode = problemCodeOf(error);
    }
    const failure = head === null ? classifyHeadFailure(failureCode) : null;

    return this.prisma.$transaction(async (tx) => {
      const repository = await this.lockCurrent(tx, claim);
      if (!repository) return OBSERVATION_OUTCOMES.SKIPPED;
      let outcome: ObservationOutcome;
      if (head !== null) {
        outcome = await this.recordHead(tx, claim, repository, head, now);
      } else if (failure === HEAD_FAILURE_KINDS.ACCESS_LOST) {
        outcome = await this.pauseForLostRepository(
          tx,
          claim,
          COMPLIANCE_MONITOR_REPOSITORY_STATES.ACCESS_LOST,
          COMPLIANCE_MONITOR_PAUSE_REASONS.REPOSITORY_ACCESS_LOST,
          OBSERVATION_OUTCOMES.ACCESS_LOST,
        );
      } else if (failure === HEAD_FAILURE_KINDS.BRANCH_NOT_FOUND) {
        outcome = await this.recordMissingBranch(tx, claim, repository);
      } else {
        outcome = await this.recordTransientFailure(tx, claim, repository, now);
      }
      await this.freshness.project(tx, {
        ownerId: claim.ownerId,
        monitorId: claim.monitorId,
        now,
      });
      return outcome;
    });
  }

  /**
   * Business purpose: Make sure an observation is only recorded for a repository that is still being monitored, and
   * serialise all repositories of one monitor so they share its single open change.
   * Business rules:
   * - Only the owner's monitor is locked; a monitor that is disabled, paused, no longer watching git or whose repository
   *   is no longer active (or points at another branch or baseline) discards the observation.
   * Execution flow:
   * 1. Lock the monitor row for the owner.
   * 2. Re-read the monitor and the repository and compare with what was claimed.
   * Failure cases:
   * - Returns null when the observation is stale; database errors propagate.
   * Side effects:
   * - Holds a row lock on the monitor until the surrounding transaction ends; writes nothing.
   */
  private async lockCurrent(
    tx: Prisma.TransactionClient,
    claim: ClaimedRepository,
  ): Promise<LockedRepository | null> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "ComplianceMonitor"
      WHERE "id" = CAST(${claim.monitorId} AS uuid) AND "ownerId" = ${claim.ownerId}
      FOR UPDATE
    `;
    if (locked.length === 0) return null;
    const monitor = await tx.complianceMonitor.findFirst({
      where: { id: claim.monitorId, ownerId: claim.ownerId },
      select: {
        enabled: true,
        monitorGitChanges: true,
        pausedReason: true,
        consecutiveFailures: true,
      },
    });
    const repository = await tx.complianceMonitorRepository.findFirst({
      where: {
        monitorId: claim.monitorId,
        repositoryKey: claim.repositoryKey,
      },
    });
    if (
      !monitor ||
      !monitor.enabled ||
      !monitor.monitorGitChanges ||
      monitor.pausedReason !== null ||
      !repository ||
      repository.state !==
        toPrismaComplianceMonitorRepositoryState(
          COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
        ) ||
      repository.branch !== claim.branch ||
      repository.baselineCommit !== claim.baselineCommit
    ) {
      return null;
    }
    return { ...repository, consecutiveFailures: monitor.consecutiveFailures };
  }

  /**
   * Business purpose: Record the branch head the provider reported and fold a change into the monitor's open
   * repository-change event.
   * Business rules:
   * - Any successful lookup clears the missing-branch counter and the monitor's failure counter.
   * - A head equal to the baseline never opens an event; one that already belongs to a settled event never opens a
   *   second one (dedupe key `REPOSITORY_VERSION_CHANGED:{monitor}:{repository}:{head}`).
   * - One open event per monitor holds every repository's commit pair; a push inside the settle window extends the
   *   window, and the event only becomes READY once the window elapsed with the head unchanged.
   * - An event awaiting approval for a stale commit pair is superseded and replaced, never edited in place.
   * Execution flow:
   * 1. Update the observation time and commit; reset the counters.
   * 2. Load the open event and whether this head was already handled, then ask `coalesce` what to do.
   * 3. Create, update, promote, supersede or replace the event accordingly.
   * Failure cases:
   * - Database errors propagate and roll back the whole observation.
   * Side effects:
   * - Writes the repository row, optionally the monitor's failure counter, and at most one change event (two when
   *   replacing) in the caller's transaction.
   */
  private async recordHead(
    tx: Prisma.TransactionClient,
    claim: ClaimedRepository,
    repository: LockedRepository,
    head: string,
    now: Date,
  ): Promise<ObservationOutcome> {
    const { monitorId, ownerId, repositoryKey } = claim;
    await tx.complianceMonitorRepository.updateMany({
      where: { monitorId, repositoryKey },
      data: {
        lastObservedCommit: head,
        lastObservedAt: now,
        branchMissCount: 0,
      },
    });
    if (repository.consecutiveFailures > 0) {
      await tx.complianceMonitor.updateMany({
        where: { id: monitorId, ownerId },
        data: { consecutiveFailures: 0 },
      });
    }

    const open = await tx.complianceChangeEvent.findFirst({
      where: {
        monitorId,
        ownerId,
        kind: toPrismaComplianceChangeEventKind(
          COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
        ),
        state: {
          in: OPEN_COALESCING_STATES.map(toPrismaComplianceChangeEventState),
        },
      },
    });
    const dedupeKey = repositoryVersionChangedDedupeKey(
      monitorId,
      repositoryKey,
      head,
    );
    const handled =
      (await tx.complianceChangeEvent.findFirst({
        where: {
          monitorId,
          ownerId,
          dedupeKey,
          state: {
            in: HANDLED_EVENT_STATES.map(toPrismaComplianceChangeEventState),
          },
        },
        select: { id: true },
      })) !== null;

    const parsed = open
      ? repositoryChangePayloadSchema.safeParse(open.payload)
      : null;
    const decision = coalesce(
      open
        ? {
            state: fromPrismaComplianceChangeEventState(open.state),
            settleAt: open.settleAt,
            targets: parsed?.success ? parsed.data.repositories : {},
          }
        : null,
      {
        repositoryKey,
        baselineCommit: repository.baselineCommit,
        head,
        handled,
      },
      now,
      this.options.settleMs,
    );
    return this.applyDecision(tx, claim, open, decision, head, dedupeKey);
  }

  /**
   * Business purpose: Persist what the coalescing decision says about the monitor's open repository-change event.
   * Business rules:
   * - There is never more than one open repository-change event per monitor.
   * - A superseded event gives up its dedupe key so the same head can open a fresh event if it comes back.
   * - The dedupe key follows the head that created or last moved the event.
   * Execution flow:
   * 1. For NONE return; for CREATE insert a COALESCING event; for UPDATE rewrite targets and settle time.
   * 2. For PROMOTE mark the event READY; for SUPERSEDE mark it SUPERSEDED; for REPLACE do the latter then CREATE.
   * Failure cases:
   * - Database errors propagate and roll back the observation.
   * Side effects:
   * - Inserts or updates change-event rows in the caller's transaction.
   */
  private async applyDecision(
    tx: Prisma.TransactionClient,
    claim: ClaimedRepository,
    open: { id: string; dedupeKey: string } | null,
    decision: CoalesceDecision,
    head: string,
    dedupeKey: string,
  ): Promise<ObservationOutcome> {
    const { monitorId, ownerId, repositoryKey } = claim;
    const scope = { monitorId, ownerId };

    switch (decision.action) {
      case COALESCE_ACTIONS.NONE:
        return open === null && sameCommit(head, claim.baselineCommit)
          ? OBSERVATION_OUTCOMES.HEAD_UNCHANGED
          : OBSERVATION_OUTCOMES.NO_CHANGE;
      case COALESCE_ACTIONS.CREATE:
        await this.createEvent(tx, claim, dedupeKey, decision);
        return OBSERVATION_OUTCOMES.CHANGE_RECORDED;
      case COALESCE_ACTIONS.UPDATE:
        if (!open) return OBSERVATION_OUTCOMES.NO_CHANGE;
        await tx.complianceChangeEvent.updateMany({
          where: { id: open.id, ...scope },
          data: {
            state: toPrismaComplianceChangeEventState(
              COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
            ),
            payload: { repositories: decision.targets },
            settleAt: decision.settleAt,
            ...(decision.targets[repositoryKey]?.targetCommit === head
              ? { dedupeKey }
              : {}),
          },
        });
        return OBSERVATION_OUTCOMES.CHANGE_RECORDED;
      case COALESCE_ACTIONS.PROMOTE:
        if (!open) return OBSERVATION_OUTCOMES.NO_CHANGE;
        await tx.complianceChangeEvent.updateMany({
          where: { id: open.id, ...scope },
          data: {
            state: toPrismaComplianceChangeEventState(
              COMPLIANCE_CHANGE_EVENT_STATES.READY,
            ),
          },
        });
        return OBSERVATION_OUTCOMES.CHANGE_SETTLED;
      case COALESCE_ACTIONS.SUPERSEDE:
        if (!open) return OBSERVATION_OUTCOMES.NO_CHANGE;
        await this.supersedeEvent(tx, claim, open);
        return OBSERVATION_OUTCOMES.CHANGE_CLEARED;
      case COALESCE_ACTIONS.REPLACE:
        if (!open) return OBSERVATION_OUTCOMES.NO_CHANGE;
        await this.supersedeEvent(tx, claim, open);
        await this.createEvent(tx, claim, dedupeKey, decision);
        return OBSERVATION_OUTCOMES.CHANGE_RECORDED;
    }
  }

  /**
   * Business purpose: Open the monitor's repository-change event for a newly observed change.
   * Business rules:
   * - The event starts COALESCING with the settle time chosen by the coalescing decision and carries every observed
   *   repository's commit pair; its dedupe key is the head that opened it.
   * - The database allows only one open repository-change event per monitor, so a racing duplicate fails loudly.
   * Execution flow:
   * 1. Insert the event for the monitor and its owner.
   * Failure cases:
   * - A unique violation or database error propagates and rolls the observation back.
   * Side effects:
   * - Inserts one change-event row in the caller's transaction.
   */
  private async createEvent(
    tx: Prisma.TransactionClient,
    claim: ClaimedRepository,
    dedupeKey: string,
    decision: { targets: RepositoryTargets; settleAt: Date },
  ): Promise<void> {
    await tx.complianceChangeEvent.create({
      data: {
        monitorId: claim.monitorId,
        ownerId: claim.ownerId,
        kind: toPrismaComplianceChangeEventKind(
          COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
        ),
        state: toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
        ),
        dedupeKey,
        payload: { repositories: decision.targets },
        settleAt: decision.settleAt,
      },
    });
  }

  /**
   * Business purpose: Retire an open repository-change event that no longer describes reality (the change was
   * reverted, or its approval would be for a stale commit pair).
   * Business rules:
   * - Only the monitor owner's event is changed.
   * - The event gives up its dedupe key, so the same head can open a fresh event if it comes back.
   * Execution flow:
   * 1. Mark the event SUPERSEDED and suffix its dedupe key with the event id.
   * Failure cases:
   * - Database errors propagate and roll the observation back.
   * Side effects:
   * - Updates one change-event row in the caller's transaction.
   */
  private async supersedeEvent(
    tx: Prisma.TransactionClient,
    claim: ClaimedRepository,
    event: { id: string; dedupeKey: string },
  ): Promise<void> {
    await tx.complianceChangeEvent.updateMany({
      where: {
        id: event.id,
        monitorId: claim.monitorId,
        ownerId: claim.ownerId,
      },
      data: {
        state: toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.SUPERSEDED,
        ),
        dedupeKey: `${event.dedupeKey}#superseded:${event.id}`,
      },
    });
  }

  /**
   * Business purpose: Stop monitoring a repository the owner can no longer reach, or whose branch is gone, and say so
   * instead of silently reporting "current".
   * Business rules:
   * - The repository takes the given lost state, every other active repository of the monitor is paused, and the
   *   monitor is paused with the given reason (the owner resumes it after fixing the cause).
   * - Open change events stay as history; nothing is deleted.
   * Execution flow:
   * 1. Mark the repository lost and reset its missing-branch counter.
   * 2. Pause the monitor's remaining active repositories.
   * 3. Disable the monitor with the pause reason.
   * Failure cases:
   * - Database errors propagate and roll back the observation.
   * Side effects:
   * - Updates the repository rows and the monitor in the caller's transaction; the caller re-projects freshness.
   */
  private async pauseForLostRepository(
    tx: Prisma.TransactionClient,
    claim: ClaimedRepository,
    repositoryState: ComplianceMonitorRepositoryState,
    pauseReason: ComplianceMonitorPauseReason,
    outcome: ObservationOutcome,
  ): Promise<ObservationOutcome> {
    const { monitorId, ownerId, repositoryKey } = claim;
    await tx.complianceMonitorRepository.updateMany({
      where: { monitorId, repositoryKey },
      data: {
        state: toPrismaComplianceMonitorRepositoryState(repositoryState),
        branchMissCount: 0,
      },
    });
    await tx.complianceMonitorRepository.updateMany({
      where: {
        monitorId,
        state: toPrismaComplianceMonitorRepositoryState(
          COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
        ),
      },
      data: {
        state: toPrismaComplianceMonitorRepositoryState(
          COMPLIANCE_MONITOR_REPOSITORY_STATES.PAUSED,
        ),
      },
    });
    await tx.complianceMonitor.updateMany({
      where: { id: monitorId, ownerId },
      data: {
        enabled: false,
        pausedReason: toPrismaComplianceMonitorPauseReason(pauseReason),
      },
    });
    return outcome;
  }

  /**
   * Business purpose: Treat a missing branch carefully: one "not found" can be a provider glitch, two in a row mean the
   * branch was deleted and the subscription needs a policy update.
   * Business rules:
   * - The first miss only counts; the next check confirms.
   * - The confirming miss marks the repository BRANCH_DELETED and pauses the monitor with BRANCH_DELETED, which
   *   projects as REVIEW_REQUIRED.
   * Execution flow:
   * 1. Increment the repository's missing-branch counter.
   * 2. At the confirmation threshold pause the repository and the monitor as deleted.
   * Failure cases:
   * - Database errors propagate and roll back the observation.
   * Side effects:
   * - Updates the repository (and the monitor on confirmation) in the caller's transaction.
   */
  private async recordMissingBranch(
    tx: Prisma.TransactionClient,
    claim: ClaimedRepository,
    repository: LockedRepository,
  ): Promise<ObservationOutcome> {
    const misses = repository.branchMissCount + 1;
    if (misses >= BRANCH_MISSING_CONFIRMATIONS) {
      return this.pauseForLostRepository(
        tx,
        claim,
        COMPLIANCE_MONITOR_REPOSITORY_STATES.BRANCH_DELETED,
        COMPLIANCE_MONITOR_PAUSE_REASONS.BRANCH_DELETED,
        OBSERVATION_OUTCOMES.BRANCH_DELETED,
      );
    }
    await tx.complianceMonitorRepository.updateMany({
      where: {
        monitorId: claim.monitorId,
        repositoryKey: claim.repositoryKey,
      },
      data: { branchMissCount: misses },
    });
    return OBSERVATION_OUTCOMES.BRANCH_MISSING;
  }

  /**
   * Business purpose: Survive provider trouble (rate limits, timeouts) without crying wolf: keep everything as it is,
   * wait longer, and count the failure so the circuit breaker can open when trouble persists.
   * Business rules:
   * - No event is created and no state changes; only the next check moves back, exponentially up to a cap.
   * - The monitor's consecutive-failure counter rises by one.
   * Execution flow:
   * 1. Compute the back-off from the new failure count.
   * 2. Push the repository's next check back and increment the counter.
   * Failure cases:
   * - Database errors propagate and roll back the observation.
   * Side effects:
   * - Updates the repository's next check time and the monitor's failure counter in the caller's transaction.
   */
  private async recordTransientFailure(
    tx: Prisma.TransactionClient,
    claim: ClaimedRepository,
    repository: LockedRepository,
    now: Date,
  ): Promise<ObservationOutcome> {
    const failures = repository.consecutiveFailures + 1;
    await tx.complianceMonitorRepository.updateMany({
      where: {
        monitorId: claim.monitorId,
        repositoryKey: claim.repositoryKey,
      },
      data: {
        nextCheckAt: new Date(
          now.getTime() + backoffDelayMs(failures, this.options.pollIntervalMs),
        ),
      },
    });
    await tx.complianceMonitor.updateMany({
      where: { id: claim.monitorId, ownerId: claim.ownerId },
      data: { consecutiveFailures: { increment: 1 } },
    });
    return OBSERVATION_OUTCOMES.BACKED_OFF;
  }
}
