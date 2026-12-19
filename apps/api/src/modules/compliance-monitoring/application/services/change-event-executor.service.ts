import { BILLING_ERROR_CODES } from "@lcsp/contracts/billing";
import {
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_RUN_STATUSES,
  COMPLIANCE_MONITORING_ERROR_CODES,
  compliancePlanSummarySchema,
  type CompliancePlanSummary,
  type ComplianceChangeEventState,
} from "@lcsp/contracts/compliance-monitoring";
import {
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_RUN_TIMINGS,
  REASSESSMENT_STATUSES,
  type ReassessmentPreviewResponse,
} from "@lcsp/contracts/assessment-domain";
import { HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  fromPrismaComplianceChangeEventKind,
  fromPrismaComplianceChangeEventState,
  toPrismaComplianceChangeEventState,
  toPrismaComplianceMonitorRunStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { deterministicUuid } from "../../../assessment/domain/domain-ids.js";
import { ReassessmentConfirmService } from "../../../assessment/application/services/reassessment-confirm.service.js";
import { ReassessmentPlanService } from "../../../assessment/application/services/reassessment-plan.service.js";
import {
  COMPLIANCE_MONITORING_OPTIONS,
  type ComplianceMonitoringOptions,
} from "../../config/compliance-monitoring.config.js";
import { recordFailure } from "../../domain/circuit-breaker.js";
import { decide, EXECUTION_DECISIONS } from "../../domain/execution-policy.js";
import { MonitorPlanSummaryService } from "./monitor-plan-summary.service.js";
import {
  buildReassessmentPreviewRequest,
  isPlannableKind,
  scopeOfEvents,
} from "../../domain/reassessment-request.js";
import { loadBaselinePins } from "../shared/baseline-pins.js";
import {
  applyPlanDecision,
  PENDING_EVENT_STATES,
} from "../shared/event-transitions.js";
import { monitoringProblem } from "../shared/monitor-problems.js";
import { lockMonitor, pauseMonitor } from "../shared/monitor-transitions.js";
import { problemCodeOf } from "../shared/problem-code.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";
import {
  MonitorBudgetGuardService,
  type GuardedMonitor,
} from "./monitor-budget-guard.service.js";
import { MonitorEmailEnqueuerService } from "./monitor-email-enqueuer.service.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { ReassessmentCostEstimatorService } from "./reassessment-cost-estimator.service.js";

/** Who asks for the reassessment: the monitor itself under its policy, or the owner by hand. */
export const EXECUTION_ACTOR_KINDS = {
  SYSTEM: "SYSTEM",
  CUSTOMER: "CUSTOMER",
} as const;
export type ExecutionActorKind =
  (typeof EXECUTION_ACTOR_KINDS)[keyof typeof EXECUTION_ACTOR_KINDS];

export interface ExecutionActor {
  kind: ExecutionActorKind;
  ownerId: string;
  correlationId: string;
  /** Only ever supplied by the customer; the system never acknowledges anything on anyone's behalf. */
  acknowledgedUnmappedRuleIds?: readonly string[];
  acknowledgedReviewRuleIds?: readonly string[];
  /** Optional caller-chosen reassessment idempotency key; defaults to one derived from the primary event id. */
  idempotencyKey?: string;
}

/** What one execution attempt ended up doing. */
export const EXECUTION_OUTCOMES = {
  /** A reassessment was started and the events are EXECUTING. */
  STARTED: "STARTED",
  /** The events were already executing or completed: the earlier reassessment is returned. */
  REPLAYED: "REPLAYED",
  /** The system was not allowed to run it unattended: the owner must approve. */
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  /** The monthly cap would be exceeded: the monitor was paused. */
  PAUSED: "PAUSED",
  /** The start failed; events are FAILED and the failure counted. */
  START_FAILED: "START_FAILED",
  /** Nothing to do: the events or the monitor are no longer eligible. */
  SKIPPED: "SKIPPED",
} as const;
export type ExecutionOutcome =
  (typeof EXECUTION_OUTCOMES)[keyof typeof EXECUTION_OUTCOMES];

export interface ExecutionResult {
  outcome: ExecutionOutcome;
  reassessmentId: string | null;
  targetAssessmentId: string | null;
  /** Every event folded into the one reassessment, the requested ones first. */
  mergedEventIds: string[];
  failureCode?: string;
}

/** Problems the owner can fix (acknowledge rules, top up the wallet); they are never a monitor failure. */
const CUSTOMER_CORRECTABLE_CODES: readonly string[] = [
  REASSESSMENT_ERROR_CODES.UNMAPPED_RULES_NOT_ACKNOWLEDGED,
  REASSESSMENT_ERROR_CODES.REVIEW_RULES_NOT_ACKNOWLEDGED,
  BILLING_ERROR_CODES.paymentRequired,
];

const REPLAY_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.EXECUTING,
  COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED,
];
const CUSTOMER_EXECUTABLE_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
  COMPLIANCE_CHANGE_EVENT_STATES.PLANNED,
];
const SYSTEM_EXECUTABLE_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.READY,
];
/** Other events a customer-approved run may absorb: only ones the customer has already been told about. */
const CUSTOMER_MERGEABLE_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
  COMPLIANCE_CHANGE_EVENT_STATES.PLANNED,
];

type EventRow = Prisma.ComplianceChangeEventGetPayload<object>;

/** Everything one execution attempt shares between its steps. */
interface Attempt {
  actor: ExecutionActor;
  monitor: GuardedMonitor;
  /** The events the caller asked to run. */
  requested: EventRow[];
  /** Requested events plus the different-kind events folded into the same reassessment. */
  merged: EventRow[];
  now: Date;
  idempotencyKey: string;
}

@Injectable()
export class ChangeEventExecutorService {
  private readonly logger = new Logger(ChangeEventExecutorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: ReassessmentPlanService,
    private readonly confirms: ReassessmentConfirmService,
    private readonly estimator: ReassessmentCostEstimatorService,
    private readonly guard: MonitorBudgetGuardService,
    private readonly projector: FreshnessProjectorService,
    private readonly notifier: MonitorEmailEnqueuerService,
    private readonly summaries: MonitorPlanSummaryService,
    @Inject(COMPLIANCE_MONITORING_OPTIONS)
    private readonly options: ComplianceMonitoringOptions,
  ) {}

  /**
   * Business purpose: Start one reassessment for the commits and rule set a monitor observed, either because the owner
   * approved it or because an opted-in monitor may run it unattended, and bill the owner exactly once even when a Git
   * change and a legal change arrived together.
   * Business rules:
   * - Tenant isolation: only events of `actor.ownerId` are read or changed; a foreign event looks missing.
   * - The run re-previews (persisting the plan) with the exact commits stored on the events, never a newer branch head,
   *   and confirms with the idempotency key `monitor:{primary event id}` (as a deterministic UUID). Events of different
   *   kinds that are open on the same monitor are merged into that single preview, so the customer is billed once.
   * - Acknowledgements of unmapped and review rules come only from the customer; the system never supplies them, so an
   *   unattended run can never start a plan that holds rules a human must settle.
   * - An unattended run re-checks the execution policy against the fresh plan and budget before confirming; anything but
   *   AUTO_EXECUTE diverts the events to approval (or pauses the monitor when the monthly cap would be exceeded).
   * - Executing again for events already EXECUTING or COMPLETED returns the earlier reassessment (idempotent), and an
   *   already recorded reassessment under the same key is adopted instead of confirmed twice.
   * - A rejection the owner can fix (acknowledge rules, top up the wallet) is not a monitor failure: the owner gets the
   *   problem back and the events keep their state; the system parks the events for approval. Any other start failure
   *   marks the events FAILED, counts a consecutive failure and opens the circuit breaker at the threshold. There is no
   *   retry loop: a failed event is terminal.
   * Execution flow:
   * 1. Load and validate the requested events, the monitor and (for the system) its eligibility; return the earlier
   *    reassessment when the events already run.
   * 2. Merge other open events of different kinds, adopt a reassessment already recorded under the key, or build the
   *    request from the exact stored commits.
   * 3. Preview with persistence, estimate the cost and (unattended only) re-run the execution policy.
   * 4. Confirm the plan with the key and the customer's acknowledgements.
   * 5. In one transaction record the run ledger entry, set every merged event EXECUTING with the reassessment id and
   *    re-project freshness (REASSESSMENT_RUNNING).
   * Failure cases:
   * - EVENT_NOT_FOUND / MONITOR_NOT_FOUND (404) and EVENT_NOT_APPROVABLE (409) for a customer; preview and confirm
   *   problems (for example REASSESSMENT_REPOSITORY_ACCESS_LOST, PAYMENT_REQUIRED) are rethrown to the customer; the
   *   system never throws for these and returns an outcome instead.
   * Side effects:
   * - Calls the repository provider and the billing admission through preview and confirm; creates a reassessment and
   *   its target assessment; writes a run ledger row, event states, the monitor's failure counter or pause and its
   *   freshness.
   */
  async execute(
    eventIds: readonly string[],
    actor: ExecutionActor,
    now: Date = new Date(),
  ): Promise<ExecutionResult> {
    const ids = [...new Set(eventIds)];
    const requested =
      ids.length === 0
        ? []
        : await this.prisma.complianceChangeEvent.findMany({
            where: { id: { in: ids }, ownerId: actor.ownerId },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          });
    const monitorId = requested[0]?.monitorId;
    if (
      !monitorId ||
      requested.length !== ids.length ||
      requested.some((event) => event.monitorId !== monitorId)
    ) {
      return this.unavailable(
        actor,
        COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_FOUND,
      );
    }

    const replay = await this.replayOf(actor, requested);
    if (replay) return replay;

    const states = requested.map((event) =>
      fromPrismaComplianceChangeEventState(event.state),
    );
    const executable =
      actor.kind === EXECUTION_ACTOR_KINDS.CUSTOMER
        ? CUSTOMER_EXECUTABLE_STATES
        : SYSTEM_EXECUTABLE_STATES;
    if (states.some((state) => !executable.includes(state))) {
      return this.unavailable(
        actor,
        COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE,
      );
    }

    const monitor = await this.guard.loadMonitor(this.prisma, {
      ownerId: actor.ownerId,
      monitorId,
    });
    if (!monitor) {
      return this.unavailable(
        actor,
        COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
      );
    }
    if (
      actor.kind === EXECUTION_ACTOR_KINDS.SYSTEM &&
      (!monitor.enabled || monitor.pausedReason !== null)
    ) {
      return this.skipped(requested);
    }

    const attempt: Attempt = {
      actor,
      monitor,
      requested,
      merged: await this.withMergeableEvents(actor, monitor, requested),
      now,
      idempotencyKey:
        actor.idempotencyKey ?? deterministicUuid(`monitor:${ids[0]}`),
    };
    return this.start(attempt);
  }

  /**
   * Business purpose: Carry one validated attempt through preview, policy, confirm and bookkeeping.
   * Business rules:
   * - See `execute`; this method is its second half and holds the ordering guarantees: nothing is confirmed before the
   *   fresh plan and budget allow it, and nothing is marked EXECUTING before a reassessment exists.
   * Execution flow:
   * 1. Adopt a reassessment already recorded under the idempotency key.
   * 2. Preview with persistence from the exact stored commits.
   * 3. For an unattended run re-evaluate the policy; confirm; record the start.
   * Failure cases:
   * - See `execute`.
   * Side effects:
   * - See `execute`.
   */
  private async start(attempt: Attempt): Promise<ExecutionResult> {
    const { actor, monitor, requested, merged } = attempt;
    const adopted = await this.prisma.assessmentReassessment.findFirst({
      where: {
        baseAssessmentId: monitor.baselineAssessmentId,
        idempotencyKey: attempt.idempotencyKey,
        baseAssessment: { ownerId: actor.ownerId },
      },
      select: { id: true, targetAssessmentId: true, status: true },
    });
    if (adopted && adopted.status !== REASSESSMENT_STATUSES.FAILED) {
      return this.recordStarted(attempt, {
        reassessmentId: adopted.id,
        targetAssessmentId: adopted.targetAssessmentId,
        estimatedCredits: storedEstimate(requested),
      });
    }

    const pins = await loadBaselinePins(this.prisma, {
      ownerId: actor.ownerId,
      baselineAssessmentId: monitor.baselineAssessmentId,
    });
    if (pins.length === 0) {
      return this.rejectedPlan(
        attempt,
        monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.BASELINE_NOT_ELIGIBLE,
          actor.correlationId,
        ),
      );
    }
    const request = buildReassessmentPreviewRequest(
      pins,
      scopeOfEvents(
        merged.map((event) => ({
          kind: fromPrismaComplianceChangeEventKind(event.kind),
          payload: event.payload,
        })),
      ),
    );

    let preview: ReassessmentPreviewResponse;
    try {
      preview = await this.plans.preview({
        baseAssessmentId: monitor.baselineAssessmentId,
        ownerId: actor.ownerId,
        correlationId: actor.correlationId,
        request,
        now: attempt.now,
        persist: true,
        monitored: true,
      });
    } catch (error: unknown) {
      return this.rejectedPlan(attempt, error);
    }

    const estimate = await this.estimator.estimate({
      ownerId: actor.ownerId,
      baseAssessmentId: monitor.baselineAssessmentId,
      rulesToExecute: preview.estimatedRulesToExecute,
    });
    // Keep the legal metadata consistent if this refreshed preview diverts back to owner approval.
    const summary = await this.summaries.summarize(preview, estimate);

    if (actor.kind === EXECUTION_ACTOR_KINDS.SYSTEM) {
      const diverted = await this.divertUnlessAllowed(attempt, summary);
      if (diverted) return diverted;
    }

    let outcome: Awaited<ReturnType<ReassessmentConfirmService["confirm"]>>;
    try {
      outcome = await this.confirms.confirm({
        baseAssessmentId: monitor.baselineAssessmentId,
        ownerId: actor.ownerId,
        correlationId: actor.correlationId,
        now: attempt.now,
        request: {
          planId: preview.planId,
          planDigest: preview.planDigest,
          idempotencyKey: attempt.idempotencyKey,
          // Automated/monitored reassessments always run immediately rather than waiting for manual trigger.
          runTiming: REASSESSMENT_RUN_TIMINGS.IMMEDIATE,
          acknowledgedUnmappedRuleIds: [
            ...(actor.acknowledgedUnmappedRuleIds ?? []),
          ],
          acknowledgedReviewRuleIds: [
            ...(actor.acknowledgedReviewRuleIds ?? []),
          ],
        },
      });
    } catch (error: unknown) {
      return this.rejectedStart(attempt, error);
    }
    if (outcome.status === REASSESSMENT_STATUSES.FAILED) {
      const failureCode =
        outcome.failureCode ?? REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE;
      const failedResult = await this.failed(attempt, failureCode);
      if (actor.kind === EXECUTION_ACTOR_KINDS.CUSTOMER) {
        throw problemException(failureCode, actor.correlationId, {
          status: HttpStatus.CONFLICT,
        });
      }
      return failedResult;
    }
    return this.recordStarted(attempt, {
      reassessmentId: outcome.reassessmentId,
      targetAssessmentId: outcome.targetAssessmentId,
      estimatedCredits: estimate ?? 0,
    });
  }

  /**
   * Business purpose: Make a repeated approval (double click, retry after a lost response) return the reassessment that
   * already started instead of starting or billing another one.
   * Business rules:
   * - Only when every requested event already runs or completed under a reassessment id.
   * - The result lists every event that shares that reassessment, so the caller sees the whole merge.
   * Execution flow:
   * 1. Check the states and the reassessment id.
   * 2. Read the sibling events and the target assessment of that reassessment for the owner.
   * Failure cases:
   * - Returns null when the events do not all run yet; database errors propagate.
   * Side effects:
   * - Read-only: reads the owner's change events and one reassessment row; nothing is written or billed.
   */
  private async replayOf(
    actor: ExecutionActor,
    requested: EventRow[],
  ): Promise<ExecutionResult | null> {
    const reassessmentId = requested[0]?.reassessmentId;
    if (
      !reassessmentId ||
      !requested.every(
        (event) =>
          REPLAY_STATES.includes(
            fromPrismaComplianceChangeEventState(event.state),
          ) && event.reassessmentId === reassessmentId,
      )
    ) {
      return null;
    }
    const [siblings, reassessment] = await Promise.all([
      this.prisma.complianceChangeEvent.findMany({
        where: { ownerId: actor.ownerId, reassessmentId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      }),
      this.prisma.assessmentReassessment.findFirst({
        where: {
          id: reassessmentId,
          baseAssessment: { ownerId: actor.ownerId },
        },
        select: { targetAssessmentId: true },
      }),
    ]);
    return {
      outcome: EXECUTION_OUTCOMES.REPLAYED,
      reassessmentId,
      targetAssessmentId: reassessment?.targetAssessmentId ?? null,
      mergedEventIds: orderedIds(
        requested.map((event) => event.id),
        siblings.map((event) => event.id),
      ),
    };
  }

  /**
   * Business purpose: Fold the monitor's other open change of a different kind into the same reassessment, so a push
   * and a rule-set activation that land together are assessed and billed once.
   * Business rules:
   * - Only plannable events of the same owner's monitor in a pending state, and only kinds not already requested.
   * - A customer-approved run absorbs only events the customer has already been told about (planned or awaiting
   *   approval); an unattended run may also absorb ready events.
   * Execution flow:
   * 1. Read the monitor's other pending events.
   * 2. Keep those of a different, plannable kind and order everything oldest first.
   * Failure cases:
   * - Database errors propagate.
   * Side effects:
   * - Read-only: reads the owner's pending change events; nothing is written.
   */
  private async withMergeableEvents(
    actor: ExecutionActor,
    monitor: GuardedMonitor,
    requested: EventRow[],
  ): Promise<EventRow[]> {
    const mergeable =
      actor.kind === EXECUTION_ACTOR_KINDS.CUSTOMER
        ? CUSTOMER_MERGEABLE_STATES
        : PENDING_EVENT_STATES;
    const others = await this.prisma.complianceChangeEvent.findMany({
      where: {
        monitorId: monitor.id,
        ownerId: actor.ownerId,
        id: { notIn: requested.map((event) => event.id) },
        state: { in: mergeable.map(toPrismaComplianceChangeEventState) },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const requestedKinds = new Set(requested.map((event) => event.kind));
    const absorbed = others.filter(
      (event) =>
        !requestedKinds.has(event.kind) &&
        isPlannableKind(fromPrismaComplianceChangeEventKind(event.kind)),
    );
    return [...requested, ...absorbed].sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  }

  /**
   * Business purpose: Before an unattended run spends anything, check the execution policy again against the fresh plan
   * and the current budget, because the plan and the month's spend may have changed since the event was planned.
   * Business rules:
   * - Runs under the monitor row lock with the monitor re-read, so concurrent runs see each other's ledger entries.
   * - Anything but AUTO_EXECUTE parks the requested events (approval, notification or budget pause) and starts nothing.
   * Execution flow:
   * 1. Lock and re-read the monitor; skip if it is no longer eligible.
   * 2. Gather the budget state and decide.
   * 3. Record a non-execute decision on the requested events.
   * Failure cases:
   * - Database errors propagate.
   * Side effects:
   * - May update the requested events, pause the monitor and re-project freshness.
   */
  private async divertUnlessAllowed(
    attempt: Attempt,
    summary: CompliancePlanSummary,
  ): Promise<ExecutionResult | null> {
    const { actor, requested } = attempt;
    return this.prisma.$transaction(async (tx) => {
      if (
        !(await lockMonitor(tx, {
          ownerId: actor.ownerId,
          monitorId: attempt.monitor.id,
        }))
      ) {
        return this.skipped(requested);
      }
      const monitor = await this.guard.loadMonitor(tx, {
        ownerId: actor.ownerId,
        monitorId: attempt.monitor.id,
      });
      if (!monitor || !monitor.enabled || monitor.pausedReason !== null) {
        return this.skipped(requested);
      }
      const budget = await this.guard.budgetState(tx, {
        ownerId: actor.ownerId,
        monitorId: monitor.id,
        consecutiveFailures: monitor.consecutiveFailures,
        correlationId: actor.correlationId,
        now: attempt.now,
      });
      const decision = decide(
        monitor,
        { kind: fromPrismaComplianceChangeEventKind(requested[0].kind) },
        {
          estimatedCredits: summary.estimatedCredits,
          hasReviewOrUnmappedRules: summary.hasReviewOrUnmappedRules,
        },
        budget,
      );
      if (decision === EXECUTION_DECISIONS.AUTO_EXECUTE) return null;
      await applyPlanDecision(tx, this.projector, {
        ownerId: actor.ownerId,
        monitorId: monitor.id,
        eventIds: requested.map((event) => event.id),
        fromStates: PENDING_EVENT_STATES,
        decision,
        planSummary: summary,
        now: attempt.now,
        notifier: this.notifier,
      });
      return {
        outcome:
          decision === EXECUTION_DECISIONS.PAUSE
            ? EXECUTION_OUTCOMES.PAUSED
            : EXECUTION_OUTCOMES.AWAITING_APPROVAL,
        reassessmentId: null,
        targetAssessmentId: null,
        mergedEventIds: requested.map((event) => event.id),
      };
    });
  }

  /**
   * Business purpose: Record that a reassessment exists for these events: bill-tracking ledger entry, EXECUTING events
   * and a freshness that says a reassessment is running.
   * Business rules:
   * - One run ledger row per reassessment, linked to the primary requested event, carrying the estimate (zero when the
   *   base has no cost history) so the monthly budget and concurrency count it.
   * - Every merged event becomes EXECUTING with the same reassessment id; events that left their pending state
   *   meanwhile (dismissed, superseded) are not resurrected.
   * - The monitor row is locked so budget checks of concurrent runs see this entry.
   * Execution flow:
   * 1. Lock the monitor.
   * 2. Insert the RUNNING ledger row.
   * 3. Move the pending merged events to EXECUTING and re-project freshness.
   * Failure cases:
   * - Database errors propagate and roll the bookkeeping back (the reassessment itself already exists; a later
   *   execution adopts it through its idempotency key).
   * Side effects:
   * - Inserts one run, updates change events and the monitor's stored freshness.
   */
  private async recordStarted(
    attempt: Attempt,
    started: {
      reassessmentId: string;
      targetAssessmentId: string | null;
      estimatedCredits: number;
    },
  ): Promise<ExecutionResult> {
    const { actor, monitor, requested, merged } = attempt;
    await this.prisma.$transaction(async (tx) => {
      await lockMonitor(tx, { ownerId: actor.ownerId, monitorId: monitor.id });
      await tx.complianceMonitorRun.create({
        data: {
          monitorId: monitor.id,
          changeEventId: requested[0].id,
          reassessmentId: started.reassessmentId,
          estimatedCredits: started.estimatedCredits,
          status: toPrismaComplianceMonitorRunStatus(
            COMPLIANCE_MONITOR_RUN_STATUSES.RUNNING,
          ),
          startedAt: attempt.now,
        },
      });
      await tx.complianceChangeEvent.updateMany({
        where: {
          id: { in: merged.map((event) => event.id) },
          ownerId: actor.ownerId,
          monitorId: monitor.id,
          state: {
            in: PENDING_EVENT_STATES.map(toPrismaComplianceChangeEventState),
          },
        },
        data: {
          state: toPrismaComplianceChangeEventState(
            COMPLIANCE_CHANGE_EVENT_STATES.EXECUTING,
          ),
          reassessmentId: started.reassessmentId,
        },
      });
      await this.projector.project(tx, {
        ownerId: actor.ownerId,
        monitorId: monitor.id,
        now: attempt.now,
      });
    });
    return {
      outcome: EXECUTION_OUTCOMES.STARTED,
      reassessmentId: started.reassessmentId,
      targetAssessmentId: started.targetAssessmentId,
      mergedEventIds: merged.map((event) => event.id),
    };
  }

  /**
   * Business purpose: React to a preview that could not be built (lost repository access, unresolvable commit, rule set
   * not admitted), without retrying silently.
   * Business rules:
   * - The customer gets the problem back and nothing changes, so they can fix it and approve again.
   * - The system never retries: a refusal with a problem code parks the events for approval with the code recorded on
   *   the summary; an unexpected error is a monitor failure (FAILED events, failure counter, circuit breaker).
   * Execution flow:
   * 1. Rethrow for the customer.
   * 2. For the system, record the failure code or the monitor failure.
   * Failure cases:
   * - Rethrows the original error for the customer.
   * Side effects:
   * - The system path updates events, the failure counter and freshness.
   */
  private async rejectedPlan(
    attempt: Attempt,
    error: unknown,
  ): Promise<ExecutionResult> {
    if (attempt.actor.kind === EXECUTION_ACTOR_KINDS.CUSTOMER) throw error;
    const code = problemCodeOf(error);
    if (code === undefined) {
      this.logger.error(
        `Unattended reassessment preview failed for monitor ${attempt.monitor.id}`,
        error,
      );
      return this.failed(attempt, null);
    }
    return this.parkWithFailureCode(attempt, code);
  }

  /**
   * Business purpose: React to a confirm that did not start the reassessment.
   * Business rules:
   * - Problems the owner can fix (unacknowledged rules, empty wallet) are not monitor failures: the customer gets the
   *   problem back with events unchanged; the system parks the events for approval.
   * - Every other failure marks the events FAILED, counts one consecutive failure and may open the circuit breaker;
   *   it is not retried.
   * Execution flow:
   * 1. Classify the problem code.
   * 2. Rethrow, park or fail accordingly.
   * Failure cases:
   * - Rethrows the original error to the customer (after recording a real failure).
   * Side effects:
   * - May update events, the failure counter, a circuit-breaker pause and freshness.
   */
  private async rejectedStart(
    attempt: Attempt,
    error: unknown,
  ): Promise<ExecutionResult> {
    const code = problemCodeOf(error);
    if (code !== undefined && CUSTOMER_CORRECTABLE_CODES.includes(code)) {
      if (attempt.actor.kind === EXECUTION_ACTOR_KINDS.CUSTOMER) throw error;
      return this.parkWithFailureCode(attempt, code);
    }
    const result = await this.failed(attempt, code ?? null);
    if (attempt.actor.kind === EXECUTION_ACTOR_KINDS.CUSTOMER) throw error;
    return result;
  }

  /**
   * Business purpose: Hand an unattended run back to the owner when it cannot proceed without a person, and say why.
   * Business rules:
   * - The requested events become AWAITING_APPROVAL and the stored summary carries the failure code and a review flag,
   *   so the owner sees "review required" instead of silence.
   * Execution flow:
   * 1. Update the requested events and re-project freshness in one transaction.
   * Failure cases:
   * - Database errors propagate.
   * Side effects:
   * - Updates change events and the monitor's stored freshness.
   */
  private async parkWithFailureCode(
    attempt: Attempt,
    failureCode: string,
  ): Promise<ExecutionResult> {
    const { actor, requested } = attempt;
    const summary = compliancePlanSummarySchema.parse({
      ...(isSummary(requested[0]?.planSummary)
        ? requested[0].planSummary
        : emptySummary()),
      hasReviewOrUnmappedRules: true,
      failureCode,
    });
    await this.prisma.$transaction(async (tx) => {
      await lockMonitor(tx, {
        ownerId: actor.ownerId,
        monitorId: attempt.monitor.id,
      });
      await applyPlanDecision(tx, this.projector, {
        ownerId: actor.ownerId,
        monitorId: attempt.monitor.id,
        eventIds: requested.map((event) => event.id),
        fromStates: PENDING_EVENT_STATES,
        decision: EXECUTION_DECISIONS.AWAIT_APPROVAL,
        planSummary: summary,
        now: attempt.now,
        notifier: this.notifier,
      });
    });
    return {
      outcome: EXECUTION_OUTCOMES.AWAITING_APPROVAL,
      reassessmentId: null,
      targetAssessmentId: null,
      mergedEventIds: requested.map((event) => event.id),
      failureCode,
    };
  }

  /**
   * Business purpose: Account for a reassessment that could not be started: the events end FAILED, the failure is
   * counted and a persistent run of failures stops the monitor, so a broken provider or wallet cannot be retried
   * forever.
   * Business rules:
   * - Every merged event still pending becomes FAILED (one attempt, one failure); FAILED is terminal, nothing retries.
   * - The monitor's consecutive-failure counter rises by one; reaching the configured threshold pauses the monitor with
   *   CIRCUIT_OPEN until the owner resumes it, and the owner is e-mailed about the pause in the same transaction.
   * Execution flow:
   * 1. Lock the monitor and read its failure counter.
   * 2. Mark the events FAILED and store the new counter.
   * 3. Open the circuit when the threshold is reached, then re-project freshness.
   * Failure cases:
   * - Database errors propagate; the caller decides whether the customer also receives the original problem.
   * Side effects:
   * - Updates events, the failure counter, possibly the monitor's pause state and its freshness.
   */
  private async failed(
    attempt: Attempt,
    failureCode: string | null,
  ): Promise<ExecutionResult> {
    const { actor, merged } = attempt;
    await this.prisma.$transaction(async (tx) => {
      await lockMonitor(tx, {
        ownerId: actor.ownerId,
        monitorId: attempt.monitor.id,
      });
      const current = await this.guard.loadMonitor(tx, {
        ownerId: actor.ownerId,
        monitorId: attempt.monitor.id,
      });
      await tx.complianceChangeEvent.updateMany({
        where: {
          id: { in: merged.map((event) => event.id) },
          ownerId: actor.ownerId,
          monitorId: attempt.monitor.id,
          state: {
            in: PENDING_EVENT_STATES.map(toPrismaComplianceChangeEventState),
          },
        },
        data: {
          state: toPrismaComplianceChangeEventState(
            COMPLIANCE_CHANGE_EVENT_STATES.FAILED,
          ),
        },
      });
      const next = recordFailure(
        current?.consecutiveFailures ?? 0,
        this.options.failureThreshold,
      );
      await tx.complianceMonitor.updateMany({
        where: { id: attempt.monitor.id, ownerId: actor.ownerId },
        data: { consecutiveFailures: next.consecutiveFailures },
      });
      if (next.open && current?.enabled) {
        await pauseMonitor(tx, {
          ownerId: actor.ownerId,
          monitorId: attempt.monitor.id,
          reason: COMPLIANCE_MONITOR_PAUSE_REASONS.CIRCUIT_OPEN,
        });
        await this.notifier.enqueuePauseEmail(tx, {
          ownerId: actor.ownerId,
          monitorId: attempt.monitor.id,
          reason: COMPLIANCE_MONITOR_PAUSE_REASONS.CIRCUIT_OPEN,
          now: attempt.now,
        });
      }
      await this.projector.project(tx, {
        ownerId: actor.ownerId,
        monitorId: attempt.monitor.id,
        now: attempt.now,
      });
    });
    return {
      outcome: EXECUTION_OUTCOMES.START_FAILED,
      reassessmentId: null,
      targetAssessmentId: null,
      mergedEventIds: merged.map((event) => event.id),
      ...(failureCode ? { failureCode } : {}),
    };
  }

  /**
   * Business purpose: Report that an execution request cannot proceed because an event or monitor is missing, foreign or
   * in the wrong state.
   * Business rules:
   * - The customer gets the matching 404 or 409 problem; the system quietly does nothing, because another worker or
   *   the owner already handled it.
   * Execution flow:
   * 1. Throw for the customer, return a skipped result for the system.
   * Failure cases:
   * - Throws the monitoring problem for the customer.
   * Side effects:
   * - None: nothing is persisted, billed or sent; the only effect is the thrown problem or the skipped result.
   */
  private unavailable(
    actor: ExecutionActor,
    code: (typeof COMPLIANCE_MONITORING_ERROR_CODES)[keyof typeof COMPLIANCE_MONITORING_ERROR_CODES],
  ): ExecutionResult {
    if (actor.kind === EXECUTION_ACTOR_KINDS.CUSTOMER) {
      throw monitoringProblem(code, actor.correlationId);
    }
    return this.skipped([]);
  }

  /**
   * Business purpose: Express "nothing to do" for the unattended path.
   * Business rules:
   * - No state changes; the events keep whatever state another worker gave them.
   * Execution flow:
   * 1. Build the skipped result listing the events that were looked at.
   * Failure cases:
   * - None; this only builds a result and never rejects an event.
   * Side effects:
   * - None: nothing is persisted, billed or sent.
   */
  private skipped(events: ReadonlyArray<{ id: string }>): ExecutionResult {
    return {
      outcome: EXECUTION_OUTCOMES.SKIPPED,
      reassessmentId: null,
      targetAssessmentId: null,
      mergedEventIds: events.map((event) => event.id),
    };
  }
}

/**
 * Business purpose: List the events of one reassessment with the ones the owner asked about first, so a repeated
 * approval shows the approved event before the events that were merged into it.
 * Business rules:
 * - Every event appears exactly once; requested events keep their given order, the rest follow in stored order.
 * Execution flow:
 * 1. Keep the requested ids, then append the remaining ids that were not requested.
 * Failure cases:
 * - None; empty lists give an empty result.
 * Side effects:
 * - Pure ordering; nothing is persisted.
 */
function orderedIds(first: string[], all: string[]): string[] {
  return [...first, ...all.filter((id) => !first.includes(id))];
}

/**
 * Business purpose: Recover the credit estimate the planner stored for an event, so an adopted reassessment is still
 * recorded in the run ledger with a figure that counts against the monthly budget.
 * Business rules:
 * - Only a stored summary that satisfies the plan summary contract is trusted; anything else counts as zero credits.
 * - An unknown estimate (null) also counts as zero, because the ledger stores whole credits and the base had no history.
 * Execution flow:
 * 1. Validate the first event's stored summary.
 * 2. Return its estimate or zero.
 * Failure cases:
 * - None; malformed summaries degrade to zero.
 * Side effects:
 * - Pure; nothing is persisted.
 */
function storedEstimate(events: EventRow[]): number {
  const summary = events[0]?.planSummary;
  return isSummary(summary) ? (summary.estimatedCredits ?? 0) : 0;
}

/**
 * Business purpose: Tell whether a stored JSON value is a valid advisory plan summary, so the executor never builds on
 * a malformed one.
 * Business rules:
 * - Validity is exactly the shared plan summary contract.
 * Execution flow:
 * 1. Parse the value with the contract schema.
 * Failure cases:
 * - Returns false for any value that does not satisfy the contract; never throws.
 * Side effects:
 * - Pure; nothing is persisted.
 */
function isSummary(value: unknown): value is CompliancePlanSummary {
  return compliancePlanSummarySchema.safeParse(value).success;
}

/**
 * Business purpose: Provide the summary of an event that was never planned, so a parked event always carries a valid
 * summary that tells the owner a review is required.
 * Business rules:
 * - The empty summary counts nothing, has no estimate and demands review, so it can never authorise automatic work.
 * Execution flow:
 * 1. Return the zeroed summary.
 * Failure cases:
 * - None; the empty summary always satisfies the plan summary contract.
 * Side effects:
 * - Pure; nothing is persisted.
 */
function emptySummary(): CompliancePlanSummary {
  return {
    potentiallyAffected: 0,
    unchangedCandidates: 0,
    estimatedRulesToExecute: 0,
    hasReviewOrUnmappedRules: true,
    estimatedCredits: null,
    repositories: [],
  };
}
