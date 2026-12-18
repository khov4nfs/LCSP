import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
} from "@lcsp/contracts/compliance-monitoring";

import {
  toPrismaComplianceChangeEventKind,
  toPrismaComplianceChangeEventState,
  toPrismaComplianceMonitorRepositoryState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { LegalChangeSweeperService } from "../../application/services/legal-change-sweeper.service.js";
import { MonitorReconcilerService } from "../../application/services/monitor-reconciler.service.js";
import { ChangeEventPlannerService } from "../../application/services/change-event-planner.service.js";
import {
  RepositoryHeadObserverService,
  type ClaimedRepository,
} from "../../application/services/repository-head-observer.service.js";
import {
  COMPLIANCE_MONITORING_OPTIONS,
  MONITOR_POLL_TICK_MS,
  type ComplianceMonitoringOptions,
} from "../../config/compliance-monitoring.config.js";

export interface MonitorPollSummary {
  claimed: number;
  observed: number;
  failed: number;
  promoted: number;
  /** READY events handed to the change-event planner (planning outcomes are recorded on the events). */
  planned: number;
}

@Injectable()
export class MonitorPollRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MonitorPollRunner.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly observer: RepositoryHeadObserverService,
    @Inject(COMPLIANCE_MONITORING_OPTIONS)
    private readonly options: ComplianceMonitoringOptions,
    private readonly planner: ChangeEventPlannerService,
    private readonly reconciler: MonitorReconcilerService,
    private readonly legal: LegalChangeSweeperService,
  ) {}

  /**
   * Business purpose: Start the background poll that keeps monitored branches under observation, only where an
   * operator switched continuous monitoring on.
   * Business rules:
   * - Nothing runs unless `complianceMonitoring.enabled` is true.
   * - The timer never keeps the process alive.
   * Execution flow:
   * 1. Return when monitoring is disabled.
   * 2. Start an interval that runs one poll cycle per tick.
   * Failure cases:
   * - None at startup; cycle failures are logged and never crash the process.
   * Side effects:
   * - Registers an unref'd interval timer.
   */
  onModuleInit(): void {
    if (!this.options.enabled) {
      this.logger.log("Compliance monitor poll is disabled by configuration");
      return;
    }
    const tickMs = Math.min(MONITOR_POLL_TICK_MS, this.options.pollIntervalMs);
    this.timer = setInterval(() => {
      void this.runOnce();
    }, tickMs);
    this.timer.unref();
    this.logger.log(
      `Compliance monitor poll started (tick ${tickMs}ms, interval ${this.options.pollIntervalMs}ms)`,
    );
  }

  /**
   * Business purpose: Stop the background poll on shutdown.
   * Business rules:
   * - The timer must not outlive the application.
   * Execution flow:
   * 1. Clear the interval if one is active.
   * Failure cases:
   * - None; a no-op when never started.
   * Side effects:
   * - Clears the interval timer.
   */
  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Business purpose: Run one poll cycle: look at every repository that is due, let changes that stayed quiet for
   * the settle window become ready for planning, and plan the ready changes.
   * Business rules:
   * - Only one cycle runs at a time in this process; a tick that finds the previous cycle running does nothing.
   * - Observing and promoting never start a reassessment. Planning hands each READY event to the change-event planner,
   *   which applies the monitor's execution policy: it only starts a reassessment for an opted-in AUTO_REASSESS monitor
   *   within its budget.
   * - One failing repository or event never stops the others.
   * Execution flow:
   * 1. Promote change events whose settle window elapsed.
   * 2. Claim a batch of due repositories under a lease.
   * 3. Observe each claimed repository in turn.
   * 4. Reconcile finished reassessments so pending plans use the latest successful baseline.
   * 5. Sweep due legal monitors for verified changes.
   * 6. Plan a batch of READY events of enabled monitors.
   * Failure cases:
   * - Errors are logged; the cycle returns null when it could not run and the lease keeps failed repositories from
   *   being retried before their next check time.
   * Side effects:
   * - Updates events, leases repository rows and, through the observer and planner, monitors, their events and (under
   *   AUTO_REASSESS policy only) reassessments.
   */
  async runOnce(now: Date = new Date()): Promise<MonitorPollSummary | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const promoted = await this.promoteSettledEvents(now);
      const claims = await this.claimDue(now);
      let observed = 0;
      let failed = 0;
      for (const claim of claims) {
        try {
          await this.observer.observe(claim, now);
          observed += 1;
        } catch (error: unknown) {
          failed += 1;
          this.logger.error(
            `Observation failed for monitor ${claim.monitorId} repository ${claim.repositoryKey}`,
            error,
          );
        }
      }
      // Observe with the existing baseline first, then reconcile before deriving new plans.
      // A reconciliation outage must not prevent the cycle from processing ready events.
      try {
        await this.reconciler.reconcile(now);
      } catch (error: unknown) {
        this.logger.error(
          "Compliance monitor reconciliation sweep failed",
          error,
        );
      }
      // Broker delivery is only a schedule hint. The sweep also detects date-driven changes.
      try {
        await this.legal.sweep(now);
      } catch (error: unknown) {
        this.logger.error("Compliance monitor legal sweep failed", error);
      }
      const planned = await this.planReadyEvents(now);
      return { claimed: claims.length, observed, failed, promoted, planned };
    } catch (error: unknown) {
      this.logger.error("Compliance monitor poll cycle failed", error);
      return null;
    } finally {
      this.running = false;
    }
  }

  /**
   * Business purpose: Hand each due repository to exactly one poller, even when several API instances run, so a
   * branch is looked up once per interval and never twice at the same time.
   * Business rules:
   * - Only ACTIVE repositories whose next check is due, of monitors that are enabled, watching git changes and not
   *   paused, are claimed; the oldest due rows go first, up to the batch size.
   * - Locked rows are skipped, not waited for, and the next check moves one poll interval ahead in the same statement
   *   that claims the row, so a crashed poller's rows come back after one interval.
   * Execution flow:
   * 1. Select due rows with `FOR UPDATE SKIP LOCKED` ordered by next check time.
   * 2. Push their next check forward and return them with the owning monitor's identity in their original due order.
   * Failure cases:
   * - Database errors propagate to the cycle, which logs them.
   * Side effects:
   * - Updates `nextCheckAt` of the claimed repository rows in a short committed transaction.
   */
  async claimDue(now: Date): Promise<ClaimedRepository[]> {
    const nowIso = now.toISOString();
    const active = toPrismaComplianceMonitorRepositoryState(
      COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
    );
    return this.prisma.$transaction(
      (tx) =>
        tx.$queryRaw<ClaimedRepository[]>`
        WITH due AS (
          SELECT r."monitorId", r."repositoryKey", r."nextCheckAt" AS "dueAt"
          FROM "ComplianceMonitorRepository" r
          JOIN "ComplianceMonitor" m ON m."id" = r."monitorId"
          WHERE r."state" = CAST(${active} AS "ComplianceMonitorRepositoryState")
            AND r."nextCheckAt" <= CAST(${nowIso} AS timestamptz)
            AND m."enabled" = true
            AND m."monitorGitChanges" = true
            AND m."pausedReason" IS NULL
          ORDER BY r."nextCheckAt", r."monitorId", r."repositoryKey"
          LIMIT ${this.options.batchSize}
          FOR UPDATE OF r SKIP LOCKED
        ), claimed AS (
        UPDATE "ComplianceMonitorRepository" AS r
        SET "nextCheckAt" = CAST(${nowIso} AS timestamptz)
          + CAST(${this.options.pollIntervalMs} AS double precision) * INTERVAL '1 millisecond'
        FROM due, "ComplianceMonitor" AS m
        WHERE r."monitorId" = due."monitorId"
          AND r."repositoryKey" = due."repositoryKey"
          AND m."id" = r."monitorId"
        RETURNING
          r."monitorId" AS "monitorId",
          m."ownerId" AS "ownerId",
          m."baselineAssessmentId" AS "baselineAssessmentId",
          r."repositoryKey" AS "repositoryKey",
          r."connectionId" AS "connectionId",
          r."repositoryFullName" AS "repositoryFullName",
          r."branch" AS "branch",
          r."baselineCommit" AS "baselineCommit",
          due."dueAt" AS "dueAt"
        )
        -- PostgreSQL does not preserve the due CTE order in UPDATE RETURNING.
        SELECT "monitorId", "ownerId", "baselineAssessmentId", "repositoryKey",
          "connectionId", "repositoryFullName", "branch", "baselineCommit"
        FROM claimed ORDER BY "dueAt", "monitorId", "repositoryKey"
      `,
    );
  }

  /**
   * Business purpose: Turn a burst of pushes into one ready change once it has been quiet for the settle window, even
   * when no further poll of that repository happens to run.
   * Business rules:
   * - Only COALESCING repository-change events whose settle time passed are promoted, and only for monitors that are
   *   enabled and still watching git changes.
   * - Promotion only marks the event READY for planning; no plan or reassessment is started here.
   * Execution flow:
   * 1. Update every qualifying event to READY in one statement.
   * Failure cases:
   * - Database errors propagate to the cycle, which logs them.
   * Side effects:
   * - Updates `state` and `updatedAt` of qualifying change events.
   */
  async promoteSettledEvents(now: Date): Promise<number> {
    const nowIso = now.toISOString();
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "ComplianceChangeEvent" AS e
      SET "state" = CAST(${toPrismaComplianceChangeEventState(COMPLIANCE_CHANGE_EVENT_STATES.READY)} AS "ComplianceChangeEventState"),
          "updatedAt" = CAST(${nowIso} AS timestamptz)
      FROM "ComplianceMonitor" AS m
      WHERE m."id" = e."monitorId"
        AND m."ownerId" = e."ownerId"
        AND m."enabled" = true
        AND m."monitorGitChanges" = true
        AND e."kind" = CAST(${toPrismaComplianceChangeEventKind(COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED)} AS "ComplianceChangeEventKind")
        AND e."state" = CAST(${toPrismaComplianceChangeEventState(COMPLIANCE_CHANGE_EVENT_STATES.COALESCING)} AS "ComplianceChangeEventState")
        AND e."settleAt" <= CAST(${nowIso} AS timestamptz)
      RETURNING e."id" AS "id"
    `;
    return rows.length;
  }

  /**
   * Business purpose: Turn settled changes into plans the owner can act on (or, for an opted-in monitor, into a
   * reassessment within budget), without letting one bad event block the others.
   * Business rules:
   * - Only READY events of enabled, unpaused monitors are planned, oldest first, up to the batch size.
   * - Planning one event never throws into the cycle: failures are logged and that event is left for the planner's own
   *   recorded outcome or the next cycle.
   * Execution flow:
   * 1. Read the READY events of eligible monitors.
   * 2. Plan each in turn.
   * Failure cases:
   * - Database errors reading the events propagate to the cycle; planning errors are logged per event.
   * Side effects:
   * - Whatever the planner does: summaries, event states, monitor pauses and automatic reassessments.
   */
  async planReadyEvents(now: Date): Promise<number> {
    const ready = await this.prisma.complianceChangeEvent.findMany({
      where: {
        state: toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.READY,
        ),
        monitor: { enabled: true, pausedReason: null },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: this.options.batchSize,
      select: { id: true },
    });
    let planned = 0;
    for (const event of ready) {
      try {
        await this.planner.plan(event.id, now);
        planned += 1;
      } catch (error: unknown) {
        this.logger.error(
          `Planning failed for change event ${event.id}`,
          error,
        );
      }
    }
    return planned;
  }
}
