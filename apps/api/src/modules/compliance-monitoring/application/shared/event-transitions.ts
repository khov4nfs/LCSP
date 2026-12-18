import {
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  compliancePlanSummarySchema,
  type CompliancePlanSummary,
  type ComplianceChangeEventState,
} from "@lcsp/contracts/compliance-monitoring";
import type { Prisma } from "@prisma/client";

import { toPrismaComplianceChangeEventState } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import {
  EXECUTION_DECISIONS,
  type ExecutionDecision,
} from "../../domain/execution-policy.js";
import { FreshnessProjectorService } from "../services/freshness-projector.service.js";
import type { MonitorEmailEnqueuerService } from "../services/monitor-email-enqueuer.service.js";
import { pauseMonitor } from "./monitor-transitions.js";

/** Events that are still waiting on a decision: planning, approval or notification. */
export const PENDING_EVENT_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.READY,
  COMPLIANCE_CHANGE_EVENT_STATES.PLANNED,
  COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
];

/**
 * Business purpose: Record what the monitor decided to do with a planned change on the change events themselves, so the
 * owner sees the advisory summary and the right next step (notified, waiting for approval, or budget exhausted) and the
 * monitor's freshness reflects it.
 * Business rules:
 * - NOTIFY makes the events PLANNED; AWAIT_APPROVAL makes them AWAITING_APPROVAL; PAUSE keeps them AWAITING_APPROVAL
 *   (the owner may still approve by hand) and stops the monitor with BUDGET_EXHAUSTED.
 * - Only events of the owner's monitor that are still in one of the expected source states change, so a concurrent
 *   worker or a dismissal wins over a stale decision.
 * - AUTO_EXECUTE is never recorded here; it starts a reassessment instead.
 * - The owner's e-mails (change planned or awaiting approval, budget pause) are enqueued in the same transaction, so a
 *   state change is never committed without its notification and never notified when it rolled back.
 * - The summary is validated against the plan summary contract before it is stored.
 * Execution flow:
 * 1. Map the decision to the target event state.
 * 2. Update the matching events with the validated summary.
 * 3. Pause the monitor for a budget pause, then re-project freshness.
 * Failure cases:
 * - Passing AUTO_EXECUTE is a programming error and throws; database errors propagate and roll back the caller's
 *   transaction.
 * Side effects:
 * - Updates change events, may pause the monitor and its repositories, enqueues outbox e-mail rows and rewrites the
 *   monitor's stored freshness, all in the caller's transaction.
 */
export async function applyPlanDecision(
  tx: Prisma.TransactionClient,
  projector: FreshnessProjectorService,
  input: {
    ownerId: string;
    monitorId: string;
    eventIds: readonly string[];
    fromStates: readonly ComplianceChangeEventState[];
    decision: ExecutionDecision;
    planSummary: CompliancePlanSummary;
    now: Date;
    /** Enqueues the owner's e-mail in the same transaction as the state change. */
    notifier: MonitorEmailEnqueuerService;
  },
): Promise<{ state: ComplianceChangeEventState; changed: number }> {
  const state =
    input.decision === EXECUTION_DECISIONS.NOTIFY
      ? COMPLIANCE_CHANGE_EVENT_STATES.PLANNED
      : input.decision === EXECUTION_DECISIONS.AUTO_EXECUTE
        ? null
        : COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL;
  if (state === null) {
    throw new Error("AUTO_EXECUTE starts a reassessment; it is not a state");
  }
  const updated = await tx.complianceChangeEvent.updateMany({
    where: {
      id: { in: [...input.eventIds] },
      ownerId: input.ownerId,
      monitorId: input.monitorId,
      state: { in: input.fromStates.map(toPrismaComplianceChangeEventState) },
    },
    data: {
      state: toPrismaComplianceChangeEventState(state),
      planSummary: compliancePlanSummarySchema.parse(input.planSummary),
    },
  });
  if (updated.count > 0) {
    await input.notifier.enqueueChangeEmails(tx, {
      ownerId: input.ownerId,
      monitorId: input.monitorId,
      eventIds: input.eventIds,
      state,
    });
  }
  if (input.decision === EXECUTION_DECISIONS.PAUSE) {
    await pauseMonitor(tx, {
      ownerId: input.ownerId,
      monitorId: input.monitorId,
      reason: COMPLIANCE_MONITOR_PAUSE_REASONS.BUDGET_EXHAUSTED,
    });
    await input.notifier.enqueuePauseEmail(tx, {
      ownerId: input.ownerId,
      monitorId: input.monitorId,
      reason: COMPLIANCE_MONITOR_PAUSE_REASONS.BUDGET_EXHAUSTED,
      now: input.now,
    });
  }
  await projector.project(tx, {
    ownerId: input.ownerId,
    monitorId: input.monitorId,
    now: input.now,
  });
  return { state, changed: updated.count };
}
