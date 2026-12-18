import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { Logger } from "@nestjs/common";
import {
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  type ReassessmentPreviewResponse,
} from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
} from "@lcsp/contracts/compliance-monitoring";

import {
  fakeChangeEventPrisma,
  type FakeChangeEventSeed,
} from "../../../../../test/support/compliance-change-event-fakes.js";
import {
  COMMIT_B,
  planEntry,
  previewResponse,
} from "../../../../../test/support/reassessment-preview-fixture.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import {
  ChangeEventPlannerService,
  PLAN_OUTCOMES,
} from "./change-event-planner.service.js";
import { EXECUTION_ACTOR_KINDS } from "./change-event-executor.service.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";
import { MonitorBudgetGuardService } from "./monitor-budget-guard.service.js";

const NOW = new Date("2026-12-18T10:00:00.000Z");
const OPTIONS = {
  enabled: true,
  pollIntervalMs: 900_000,
  settleMs: 600_000,
  batchSize: 20,
  failureThreshold: 5,
};
const EVENT_ID = "33333333-3333-4333-8333-333333333333";
const PINS = [
  { repositoryKey: "api", repositorySnapshotId: "snap-api" },
  { repositoryKey: "web", repositorySnapshotId: "snap-web" },
];
const AUTO_BUDGET = { monthlyCreditCap: 100, maxConcurrentReassessments: 1 };

beforeAll(() => {
  jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
});

function harness(
  seed: FakeChangeEventSeed = {},
  options: {
    preview?: () => Promise<ReassessmentPreviewResponse>;
    estimate?: number | null;
  } = {},
) {
  const fake = fakeChangeEventPrisma({
    pins: PINS,
    events: [{ id: EVENT_ID }],
    ...seed,
  });
  const preview = jest.fn<
    (input: Record<string, unknown>) => Promise<ReassessmentPreviewResponse>
  >(options.preview ?? (() => Promise.resolve(previewResponse())));
  const estimate = jest.fn<
    (input: Record<string, unknown>) => Promise<number | null>
  >(() =>
    Promise.resolve(options.estimate === undefined ? 10 : options.estimate),
  );
  const execute = jest.fn(() =>
    Promise.resolve({
      outcome: "STARTED",
      reassessmentId: "r1",
      targetAssessmentId: "t1",
      mergedEventIds: [EVENT_ID],
    }),
  );
  const planner = new ChangeEventPlannerService(
    fake.prisma,
    { preview } as never,
    { estimate } as never,
    new MonitorBudgetGuardService(OPTIONS),
    new FreshnessProjectorService(),
    { execute } as never,
  );
  return { ...fake, planner, preview, estimate, execute };
}

describe("ChangeEventPlannerService", () => {
  it("previews the exact stored commits without persisting and summarises the plan", async () => {
    const h = harness();

    const result = await h.planner.plan(EVENT_ID, NOW);

    expect(result.outcome).toBe(PLAN_OUTCOMES.NOTIFIED);
    expect(h.preview).toHaveBeenCalledTimes(1);
    const input = h.preview.mock.calls[0][0] as {
      persist: boolean;
      monitored: boolean;
      ownerId: string;
      baseAssessmentId: string;
      request: {
        repositories: unknown[];
        legalVersion: unknown;
        executionMode: string;
      };
    };
    expect(input.persist).toBe(false);
    expect(input.monitored).toBe(true);
    expect(input.ownerId).toBe("owner-1");
    expect(input.baseAssessmentId).toBe("baseline-1");
    expect(input.request.repositories).toEqual([
      {
        baseRepositorySnapshotId: "snap-api",
        selector: {
          type: REASSESSMENT_SELECTOR_TYPES.COMMIT,
          commitSha: COMMIT_B,
        },
      },
      {
        baseRepositorySnapshotId: "snap-web",
        selector: { type: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT },
      },
    ]);
    expect(input.request.legalVersion).toEqual({
      type: REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET,
    });
    expect(input.request.executionMode).toBe("INCREMENTAL");
  });

  it("stores a summary whose counts match the plan entries", async () => {
    const h = harness(
      {},
      {
        preview: () =>
          Promise.resolve(
            previewResponse({
              rulePlan: [
                ...["a", "b", "c"].map((id) => planEntry(id, "REVALIDATE")),
                planEntry("d", "REEVALUATE"),
                planEntry("e", "REINVESTIGATE"),
              ],
              estimatedRulesToExecute: 4,
            }),
          ),
        estimate: 12,
      },
    );

    await h.planner.plan(EVENT_ID, NOW);

    expect(h.estimate).toHaveBeenCalledWith({
      ownerId: "owner-1",
      baseAssessmentId: "baseline-1",
      rulesToExecute: 4,
    });
    expect(h.event(EVENT_ID).planSummary).toEqual({
      potentiallyAffected: 2,
      unchangedCandidates: 3,
      estimatedRulesToExecute: 4,
      hasReviewOrUnmappedRules: false,
      estimatedCredits: 12,
      repositories: [
        {
          repositoryKey: "api",
          repositoryFullName: "acme/api",
          previousCommit: "a".repeat(40),
          targetCommit: COMMIT_B,
        },
      ],
    });
  });

  it("uses the latest approved rule set for legal events and lists the changed provisions", async () => {
    const h = harness(
      {
        events: [
          {
            id: EVENT_ID,
            kind: COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
            payload: {},
          },
        ],
      },
      {
        preview: () =>
          Promise.resolve(
            previewResponse({
              changes: [
                {
                  documentId: "doc-1",
                  locator: "Điều 5",
                  type: "MODIFIED",
                  affectedRuleIds: ["r1", "r3"],
                },
              ],
            }),
          ),
      },
    );

    await h.planner.plan(EVENT_ID, NOW);

    const request = (
      h.preview.mock.calls[0][0] as { request: Record<string, unknown> }
    ).request;
    expect(request.legalVersion).toEqual({
      type: REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED,
    });
    expect(
      (request.repositories as Array<{ selector: { type: string } }>).every(
        (repository) =>
          repository.selector.type === REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
      ),
    ).toBe(true);
    expect(
      (h.event(EVENT_ID).planSummary as { legal: unknown[] }).legal,
    ).toEqual([
      {
        documentNumberRef: "doc-1",
        locator: "Điều 5",
        effectiveDate: null,
        affectedRuleCount: 2,
      },
    ]);
  });

  it("NOTIFY_ONLY moves the event to PLANNED and starts nothing", async () => {
    const h = harness();
    await h.planner.plan(EVENT_ID, NOW);
    expect(h.event(EVENT_ID).state).toBe("PLANNED");
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("REQUIRE_APPROVAL moves the event to AWAITING_APPROVAL", async () => {
    const h = harness({
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.REQUIRE_APPROVAL,
    });
    const result = await h.planner.plan(EVENT_ID, NOW);
    expect(result.outcome).toBe(PLAN_OUTCOMES.AWAITING_APPROVAL);
    expect(h.event(EVENT_ID).state).toBe("AWAITING_APPROVAL");
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("AUTO_REASSESS without opt-in never executes", async () => {
    const h = harness({
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
      autoReassessConsentedAt: null,
      budgetPolicy: AUTO_BUDGET,
    });
    const result = await h.planner.plan(EVENT_ID, NOW);
    expect(result.outcome).toBe(PLAN_OUTCOMES.AWAITING_APPROVAL);
    expect(h.event(EVENT_ID).state).toBe("AWAITING_APPROVAL");
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("AUTO_REASSESS with consent and budget hands the event to the executor as the system", async () => {
    const h = harness({
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
      autoReassessConsentedAt: new Date("2026-12-01T00:00:00.000Z"),
      budgetPolicy: AUTO_BUDGET,
    });
    const result = await h.planner.plan(EVENT_ID, NOW);
    expect(result.outcome).toBe(PLAN_OUTCOMES.AUTO_EXECUTED);
    expect(h.execute).toHaveBeenCalledTimes(1);
    const [ids, actor] = h.execute.mock.calls[0] as unknown as [
      string[],
      { kind: string; ownerId: string; acknowledgedUnmappedRuleIds?: string[] },
    ];
    expect(ids).toEqual([EVENT_ID]);
    expect(actor.kind).toBe(EXECUTION_ACTOR_KINDS.SYSTEM);
    expect(actor.ownerId).toBe("owner-1");
    // The system never acknowledges anything on the owner's behalf.
    expect(actor.acknowledgedUnmappedRuleIds).toBeUndefined();
    // The summary is stored while the executor owns the transition to EXECUTING.
    expect(h.event(EVENT_ID).state).toBe("READY");
    expect(h.event(EVENT_ID).planSummary).toMatchObject({
      estimatedCredits: 10,
    });
  });

  it("downgrades AUTO_REASSESS with an unknown estimate to approval", async () => {
    const h = harness(
      {
        executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
        autoReassessConsentedAt: NOW,
        budgetPolicy: AUTO_BUDGET,
      },
      { estimate: null },
    );
    await h.planner.plan(EVENT_ID, NOW);
    expect(h.event(EVENT_ID).state).toBe("AWAITING_APPROVAL");
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("a plan with review rules waits for approval even under AUTO_REASSESS", async () => {
    const h = harness(
      {
        executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
        autoReassessConsentedAt: NOW,
        budgetPolicy: AUTO_BUDGET,
      },
      {
        preview: () =>
          Promise.resolve(
            previewResponse({
              rulePlan: [planEntry("r1", "REQUIRES_REVIEW")],
            }),
          ),
      },
    );
    await h.planner.plan(EVENT_ID, NOW);
    expect(h.event(EVENT_ID).state).toBe("AWAITING_APPROVAL");
    expect(h.event(EVENT_ID).planSummary).toMatchObject({
      hasReviewOrUnmappedRules: true,
    });
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("pauses the monitor when the estimate would exceed the monthly cap", async () => {
    const h = harness(
      {
        executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
        autoReassessConsentedAt: NOW,
        budgetPolicy: { monthlyCreditCap: 100, maxConcurrentReassessments: 1 },
      },
      { estimate: 90 },
    );
    h.runs.push({
      id: "run-1",
      monitorId: h.monitor.id,
      status: "COMPLETED",
      estimatedCredits: 20,
      startedAt: new Date("2026-12-05T00:00:00.000Z"),
    });

    const result = await h.planner.plan(EVENT_ID, NOW);

    expect(result.outcome).toBe(PLAN_OUTCOMES.BUDGET_PAUSED);
    expect(h.monitor.enabled).toBe(false);
    expect(h.monitor.pausedReason).toBe(
      COMPLIANCE_MONITOR_PAUSE_REASONS.BUDGET_EXHAUSTED,
    );
    expect(h.monitor.freshnessStatus).toBe(
      COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE,
    );
    // The owner can still approve by hand, so the event stays open.
    expect(h.event(EVENT_ID).state).toBe("AWAITING_APPROVAL");
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("parks an event whose preview was refused, records the code and never retries", async () => {
    const h = harness(
      {},
      {
        preview: () =>
          Promise.reject(
            problemException(
              REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST,
              "cid",
              { status: 409 },
            ),
          ),
      },
    );

    const first = await h.planner.plan(EVENT_ID, NOW);
    const second = await h.planner.plan(EVENT_ID, NOW);

    expect(first.outcome).toBe(PLAN_OUTCOMES.PLAN_FAILED);
    expect(h.event(EVENT_ID).state).toBe("AWAITING_APPROVAL");
    expect(h.event(EVENT_ID).planSummary).toMatchObject({
      failureCode: REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST,
      hasReviewOrUnmappedRules: true,
    });
    expect(h.monitor.freshnessStatus).toBe(
      COMPLIANCE_FRESHNESS_STATUSES.REVIEW_REQUIRED,
    );
    // The event left READY, so the next poll does not plan it again.
    expect(second.outcome).toBe(PLAN_OUTCOMES.SKIPPED);
    expect(h.preview).toHaveBeenCalledTimes(1);
  });

  it("leaves the event READY and unchanged after an unexpected error", async () => {
    const h = harness(
      {},
      { preview: () => Promise.reject(new Error("socket hang up")) },
    );
    const result = await h.planner.plan(EVENT_ID, NOW);
    expect(result.outcome).toBe(PLAN_OUTCOMES.SKIPPED);
    expect(h.event(EVENT_ID).state).toBe("READY");
  });

  it("skips events that are not READY, reserved kinds and paused monitors", async () => {
    const notReady = harness({ events: [{ id: EVENT_ID, state: "PLANNED" }] });
    await expect(notReady.planner.plan(EVENT_ID, NOW)).resolves.toEqual({
      outcome: PLAN_OUTCOMES.SKIPPED,
    });
    const reserved = harness({
      events: [
        {
          id: EVENT_ID,
          kind: COMPLIANCE_CHANGE_EVENT_KINDS.BUSINESS_FACT_EXPIRED,
        },
      ],
    });
    await expect(reserved.planner.plan(EVENT_ID, NOW)).resolves.toEqual({
      outcome: PLAN_OUTCOMES.SKIPPED,
    });
    const paused = harness({
      enabled: false,
      pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.USER,
    });
    await expect(paused.planner.plan(EVENT_ID, NOW)).resolves.toEqual({
      outcome: PLAN_OUTCOMES.SKIPPED,
    });
    expect(
      [notReady, reserved, paused].every(
        (h) => h.preview.mock.calls.length === 0,
      ),
    ).toBe(true);
  });

  it("does not plan an event of a baseline without pinned repositories", async () => {
    const h = harness({ pins: [] });
    const result = await h.planner.plan(EVENT_ID, NOW);
    expect(result.outcome).toBe(PLAN_OUTCOMES.PLAN_FAILED);
    expect(h.preview).not.toHaveBeenCalled();
  });
});
