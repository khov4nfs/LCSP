import {
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITORING_ERROR_CODES,
  compliancePlanSummarySchema,
  type CompliancePlanSummary,
} from "@lcsp/contracts/compliance-monitoring";
import type { ReassessmentPreviewResponse } from "@lcsp/contracts/assessment-domain";
import { Injectable, Logger } from "@nestjs/common";

import {
  fromPrismaComplianceChangeEventKind,
  toPrismaComplianceChangeEventState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { ReassessmentPlanService } from "../../../assessment/application/services/reassessment-plan.service.js";
import { decide, EXECUTION_DECISIONS } from "../../domain/execution-policy.js";
import { MonitorPlanSummaryService } from "./monitor-plan-summary.service.js";
import {
  buildReassessmentPreviewRequest,
  isPlannableKind,
  scopeOfEvents,
} from "../../domain/reassessment-request.js";
import { loadBaselinePins } from "../shared/baseline-pins.js";
import { applyPlanDecision } from "../shared/event-transitions.js";
import { monitoringProblem } from "../shared/monitor-problems.js";
import { lockMonitor } from "../shared/monitor-transitions.js";
import { problemCodeOf } from "../shared/problem-code.js";
import {
  ChangeEventExecutorService,
  EXECUTION_ACTOR_KINDS,
  EXECUTION_OUTCOMES,
  type ExecutionOutcome,
} from "./change-event-executor.service.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";
import { MonitorBudgetGuardService } from "./monitor-budget-guard.service.js";
import { MonitorEmailEnqueuerService } from "./monitor-email-enqueuer.service.js";
import { ReassessmentCostEstimatorService } from "./reassessment-cost-estimator.service.js";

/** What planning one ready event ended up doing. */
export const PLAN_OUTCOMES = {
  /** The owner is only told; the event is PLANNED. */
  NOTIFIED: "NOTIFIED",
  /** The event waits for the owner's approval. */
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  /** The plan could not be built; the event waits for the owner with the failure code on its summary. */
  PLAN_FAILED: "PLAN_FAILED",
  /** The monthly cap would be exceeded: the monitor was paused and the event awaits approval. */
  BUDGET_PAUSED: "BUDGET_PAUSED",
  /** The monitor ran the reassessment itself; see the execution outcome. */
  AUTO_EXECUTED: "AUTO_EXECUTED",
  /** Nothing to plan: the event or monitor is no longer eligible. */
  SKIPPED: "SKIPPED",
} as const;
export type PlanOutcome = (typeof PLAN_OUTCOMES)[keyof typeof PLAN_OUTCOMES];

export interface PlanResult {
  outcome: PlanOutcome;
  /** Set when the monitor started the reassessment itself. */
  execution?: ExecutionOutcome;
}

@Injectable()
export class ChangeEventPlannerService {
  private readonly logger = new Logger(ChangeEventPlannerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: ReassessmentPlanService,
    private readonly estimator: ReassessmentCostEstimatorService,
    private readonly guard: MonitorBudgetGuardService,
    private readonly projector: FreshnessProjectorService,
    private readonly executor: ChangeEventExecutorService,
    private readonly notifier: MonitorEmailEnqueuerService,
    private readonly summaries: MonitorPlanSummaryService,
  ) {}

  /**
   * Business purpose: Turn a settled change (a READY event) into an advisory plan the owner can act on, and let the
   * monitor's execution policy decide, from that plan and the owner's budget, whether to just tell the owner, ask for
   * approval, stop on an exhausted budget, or (only with recorded opt-in) start the reassessment itself.
   * Business rules:
   * - Only a READY event of an enabled, unpaused monitor is planned; everything is read and written under the event's
   *   own owner, so no other tenant's data is touched.
   * - The preview request uses the exact commits stored on the event (never a branch), the baseline's rule set for code
   *   events and the latest approved rule set for legal events, the previously selected rules and incremental mode.
   *   The preview is advisory (`persist: false`): no confirmable plan is left behind.
   * - The summary counts candidates, never guarantees; it records whether review or unmapped rules need a human
   *   (`hasReviewOrUnmappedRules`) and the estimated credits (null without cost history, which forbids auto-execution).
   * - A preview refused with a problem (for example repository access lost) moves the event to AWAITING_APPROVAL with
   *   the problem code on the summary; it is never retried silently. Unexpected errors leave the event READY for the
   *   next poll and are logged.
   * - The decision (execution policy) and the event state change are applied together in one transaction under the
   *   monitor lock: NOTIFY becomes PLANNED, AWAIT_APPROVAL becomes AWAITING_APPROVAL, PAUSE pauses the monitor with
   *   BUDGET_EXHAUSTED, and AUTO_EXECUTE hands the event to the executor, which re-checks the policy before spending.
   * - The owner's change e-mail (and, on a budget pause, the pause e-mail) is enqueued in that same transaction.
   * Execution flow:
   * 1. Load the READY event and its monitor; skip when not eligible.
   * 2. Build the exact-commit preview request from the baseline's pins and preview without persisting.
   * 3. Estimate the cost and summarise the plan.
   * 4. In one transaction decide by policy and budget and record the outcome and freshness.
   * 5. For AUTO_EXECUTE call the executor with a system actor.
   * Failure cases:
   * - A refused preview is recorded, not thrown. Database errors propagate to the poll runner, which logs them.
   * Side effects:
   * - Calls the repository provider through preview; writes the event summary and state, may pause the monitor, may
   *   start a reassessment through the executor, and re-projects freshness.
   */
  async plan(eventId: string, now: Date = new Date()): Promise<PlanResult> {
    const event = await this.prisma.complianceChangeEvent.findFirst({
      where: {
        id: eventId,
        state: toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.READY,
        ),
      },
    });
    if (!event) return { outcome: PLAN_OUTCOMES.SKIPPED };
    const kind = fromPrismaComplianceChangeEventKind(event.kind);
    const monitor = await this.guard.loadMonitor(this.prisma, {
      ownerId: event.ownerId,
      monitorId: event.monitorId,
    });
    if (
      !monitor ||
      !monitor.enabled ||
      monitor.pausedReason !== null ||
      !isPlannableKind(kind)
    ) {
      return { outcome: PLAN_OUTCOMES.SKIPPED };
    }
    const correlationId = `compliance-monitor-plan:${event.id}`;

    let summary: CompliancePlanSummary;
    try {
      summary = await this.summarize({
        ownerId: event.ownerId,
        baselineAssessmentId: monitor.baselineAssessmentId,
        event: { kind, payload: event.payload },
        correlationId,
        now,
      });
    } catch (error: unknown) {
      const failureCode = problemCodeOf(error);
      if (failureCode === undefined) {
        this.logger.error(`Planning event ${event.id} failed`, error);
        return { outcome: PLAN_OUTCOMES.SKIPPED };
      }
      await this.recordFailedPlan(event, failureCode, now);
      return { outcome: PLAN_OUTCOMES.PLAN_FAILED };
    }

    const decision = await this.prisma.$transaction(async (tx) => {
      if (
        !(await lockMonitor(tx, {
          ownerId: event.ownerId,
          monitorId: event.monitorId,
        }))
      ) {
        return null;
      }
      const locked = await this.guard.loadMonitor(tx, {
        ownerId: event.ownerId,
        monitorId: event.monitorId,
      });
      if (!locked || !locked.enabled || locked.pausedReason !== null) {
        return null;
      }
      const budget = await this.guard.budgetState(tx, {
        ownerId: event.ownerId,
        monitorId: event.monitorId,
        consecutiveFailures: locked.consecutiveFailures,
        correlationId,
        now,
      });
      const chosen = decide(
        locked,
        { kind },
        {
          estimatedCredits: summary.estimatedCredits,
          hasReviewOrUnmappedRules: summary.hasReviewOrUnmappedRules,
        },
        budget,
      );
      if (chosen === EXECUTION_DECISIONS.AUTO_EXECUTE) {
        // The event stays READY; the executor moves it to EXECUTING once the reassessment exists.
        const stored = await tx.complianceChangeEvent.updateMany({
          where: {
            id: event.id,
            ownerId: event.ownerId,
            monitorId: event.monitorId,
            state: toPrismaComplianceChangeEventState(
              COMPLIANCE_CHANGE_EVENT_STATES.READY,
            ),
          },
          data: {
            planSummary: compliancePlanSummarySchema.parse(summary),
          },
        });
        return stored.count === 1 ? chosen : null;
      }
      const applied = await applyPlanDecision(tx, this.projector, {
        ownerId: event.ownerId,
        monitorId: event.monitorId,
        eventIds: [event.id],
        fromStates: [COMPLIANCE_CHANGE_EVENT_STATES.READY],
        decision: chosen,
        planSummary: summary,
        now,
        notifier: this.notifier,
      });
      return applied.changed === 1 ? chosen : null;
    });

    if (decision === null) return { outcome: PLAN_OUTCOMES.SKIPPED };
    if (decision === EXECUTION_DECISIONS.NOTIFY) {
      return { outcome: PLAN_OUTCOMES.NOTIFIED };
    }
    if (decision === EXECUTION_DECISIONS.AWAIT_APPROVAL) {
      return { outcome: PLAN_OUTCOMES.AWAITING_APPROVAL };
    }
    if (decision === EXECUTION_DECISIONS.PAUSE) {
      return { outcome: PLAN_OUTCOMES.BUDGET_PAUSED };
    }
    const executed = await this.executor.execute(
      [event.id],
      {
        kind: EXECUTION_ACTOR_KINDS.SYSTEM,
        ownerId: event.ownerId,
        correlationId,
      },
      now,
    );
    return {
      outcome:
        executed.outcome === EXECUTION_OUTCOMES.SKIPPED
          ? PLAN_OUTCOMES.SKIPPED
          : PLAN_OUTCOMES.AUTO_EXECUTED,
      execution: executed.outcome,
    };
  }

  /**
   * Business purpose: Build the advisory summary of one event: what the preview says would be affected and what it
   * might cost.
   * Business rules:
   * - Previews are never persisted here; the plan exists only as the stored summary and cannot be confirmed.
   * - The baseline must still have pinned repositories, otherwise the event cannot be planned.
   * Execution flow:
   * 1. Read the baseline's pins and build the exact-commit request.
   * 2. Preview without persistence.
   * 3. Estimate the cost and summarise.
   * Failure cases:
   * - Problems raised by the preview (and BASELINE_NOT_ELIGIBLE for a baseline without pins) propagate to `plan`.
   * Side effects:
   * - Calls the repository provider through preview; otherwise read-only.
   */
  private async summarize(input: {
    ownerId: string;
    baselineAssessmentId: string;
    event: Parameters<typeof scopeOfEvents>[0][number];
    correlationId: string;
    now: Date;
  }): Promise<CompliancePlanSummary> {
    const pins = await loadBaselinePins(this.prisma, {
      ownerId: input.ownerId,
      baselineAssessmentId: input.baselineAssessmentId,
    });
    if (pins.length === 0) {
      throw monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.BASELINE_NOT_ELIGIBLE,
        input.correlationId,
      );
    }
    const response: ReassessmentPreviewResponse = await this.plans.preview({
      baseAssessmentId: input.baselineAssessmentId,
      ownerId: input.ownerId,
      correlationId: input.correlationId,
      request: buildReassessmentPreviewRequest(
        pins,
        scopeOfEvents([input.event]),
      ),
      now: input.now,
      persist: false,
      monitored: true,
    });
    const estimate = await this.estimator.estimate({
      ownerId: input.ownerId,
      baseAssessmentId: input.baselineAssessmentId,
      rulesToExecute: response.estimatedRulesToExecute,
    });
    // Fetch display facts from the pinned source version before persisting the owner's summary.
    return compliancePlanSummarySchema.parse(
      await this.summaries.summarize(response, estimate),
    );
  }

  /**
   * Business purpose: Park an event whose plan could not be built so the owner sees why and decides, instead of the
   * monitor retrying a failure on every poll.
   * Business rules:
   * - The event moves READY to AWAITING_APPROVAL with the problem code on its summary and the review flag raised, so
   *   freshness reads REVIEW_REQUIRED; the failure is not retried.
   * - The monitor's failure counter is untouched: a refused plan is the owner's to fix, not a provider outage.
   * Execution flow:
   * 1. Lock the monitor.
   * 2. Record AWAITING_APPROVAL with the failure summary and re-project freshness.
   * Failure cases:
   * - Database errors propagate.
   * Side effects:
   * - Updates the event and the monitor's stored freshness in one transaction.
   */
  private async recordFailedPlan(
    event: { id: string; ownerId: string; monitorId: string },
    failureCode: string,
    now: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await lockMonitor(tx, {
        ownerId: event.ownerId,
        monitorId: event.monitorId,
      });
      await applyPlanDecision(tx, this.projector, {
        ownerId: event.ownerId,
        monitorId: event.monitorId,
        eventIds: [event.id],
        fromStates: [COMPLIANCE_CHANGE_EVENT_STATES.READY],
        decision: EXECUTION_DECISIONS.AWAIT_APPROVAL,
        planSummary: {
          potentiallyAffected: 0,
          unchangedCandidates: 0,
          estimatedRulesToExecute: 0,
          hasReviewOrUnmappedRules: true,
          estimatedCredits: null,
          repositories: [],
          failureCode,
        },
        now,
        notifier: this.notifier,
      });
    });
  }
}
