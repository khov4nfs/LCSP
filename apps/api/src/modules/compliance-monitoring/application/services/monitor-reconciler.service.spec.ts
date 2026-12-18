import { describe, expect, it, jest } from "@jest/globals";
import { ASSESSMENT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import { REASSESSMENT_STATUSES } from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITOR_RUN_STATUSES,
} from "@lcsp/contracts/compliance-monitoring";

import { MonitorReconcilerService } from "./monitor-reconciler.service.js";

const NOW = new Date("2026-12-18T08:00:00Z");
const RUN = {
  id: "run",
  monitorId: "monitor",
  reassessmentId: "reassessment",
  monitor: { ownerId: "owner" },
};
const OWNER = { monitorId: RUN.monitorId, ownerId: "owner", now: NOW };

function fixture(failed = false) {
  const monitor = {
    ownerId: OWNER.ownerId,
    baselineAssessmentId: "base",
    consecutiveFailures: 2,
    pausedReason: null,
  };
  const eventUpdate = jest
    .fn<(input: unknown) => Promise<{ count: number }>>()
    .mockResolvedValue({ count: 2 });
  const runUpdate = jest
    .fn<(input: unknown) => Promise<{ count: number }>>()
    .mockResolvedValue({ count: 1 });
  const baselineUpdate = jest.fn();
  const pinUpdate = jest
    .fn<(input: unknown) => Promise<{ count: number }>>()
    .mockResolvedValue({ count: 1 });
  const projector = { project: jest.fn() };
  const tx = {
    $queryRaw: jest.fn(() => Promise.resolve([{ id: RUN.monitorId }])),
    complianceMonitor: {
      findUnique: () => Promise.resolve(monitor),
      updateMany: baselineUpdate,
    },
    complianceMonitorRun: { updateMany: runUpdate },
    complianceChangeEvent: { updateMany: eventUpdate },
    complianceMonitorRepository: { updateMany: pinUpdate },
    assessmentReassessment: {
      findFirst: () =>
        Promise.resolve({
          baseAssessmentId: "base",
          status: failed
            ? REASSESSMENT_STATUSES.FAILED
            : REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
          targetAssessment: {
            id: "target",
            ownerId: OWNER.ownerId,
            lifecycleState: ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
          },
          repositories: [{ repositoryKey: "api", targetCommit: "next" }],
        }),
    },
  };
  const prisma = {
    complianceMonitorRun: { findMany: () => Promise.resolve([RUN]) },
    $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx),
  };
  const service = new MonitorReconcilerService(
    prisma as never,
    projector as never,
    { enqueuePauseEmail: jest.fn() } as never,
    { compareShadowVerdicts: jest.fn() } as never,
    { batchSize: 20, failureThreshold: 5 } as never,
  );
  return {
    service,
    baselineUpdate,
    pinUpdate,
    eventUpdate,
    runUpdate,
    projector,
  };
}

describe("MonitorReconcilerService", () => {
  it("advances the baseline and projects freshness from the remaining open events", async () => {
    const h = fixture();
    await h.service.reconcile(NOW);
    expect(h.baselineUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          baselineAssessmentId: "target",
          consecutiveFailures: 0,
        }),
      }),
    );
    expect(h.pinUpdate).toHaveBeenCalledWith({
      where: { monitorId: RUN.monitorId, repositoryKey: "api" },
      data: { baselineCommit: "next" },
    });
    expect(h.eventUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          reassessmentId: RUN.reassessmentId,
          state: COMPLIANCE_CHANGE_EVENT_STATES.EXECUTING,
        }),
        data: { state: COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED },
      }),
    );
    expect(h.projector.project).toHaveBeenCalledWith(expect.anything(), OWNER);
  });

  it("counts a failed run once without advancing the baseline", async () => {
    const h = fixture(true);
    h.runUpdate
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await h.service.reconcile(NOW);
    await h.service.reconcile(NOW);
    expect(h.baselineUpdate).toHaveBeenCalledTimes(1);
    expect(h.baselineUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { consecutiveFailures: 3 },
      }),
    );
    expect(h.pinUpdate).not.toHaveBeenCalled();
    expect(h.eventUpdate).toHaveBeenCalledTimes(1);
    expect(h.runUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          status: COMPLIANCE_MONITOR_RUN_STATUSES.FAILED,
          completedAt: NOW,
        },
      }),
    );
  });
});
