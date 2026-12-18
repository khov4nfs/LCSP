import { fakeComplianceOutbox } from "../../../../../test/support/compliance-outbox-fake.js";
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { Logger } from "@nestjs/common";
import { BILLING_ERROR_CODES } from "@lcsp/contracts/billing";
import {
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  type ReassessmentPreviewResponse,
} from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_FRESHNESS_REASONS,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITORING_ERROR_CODES,
} from "@lcsp/contracts/compliance-monitoring";

import {
  fakeChangeEventPrisma,
  type FakeChangeEventSeed,
} from "../../../../../test/support/compliance-change-event-fakes.js";
import {
  COMMIT_B,
  previewResponse,
} from "../../../../../test/support/reassessment-preview-fixture.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { deterministicUuid } from "../../../assessment/domain/domain-ids.js";
import {
  ChangeEventExecutorService,
  EXECUTION_ACTOR_KINDS,
  EXECUTION_OUTCOMES,
  type ExecutionActor,
} from "./change-event-executor.service.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";
import { MonitorPlanSummaryService } from "./monitor-plan-summary.service.js";
import { MonitorBudgetGuardService } from "./monitor-budget-guard.service.js";

const NOW = new Date("2026-12-18T10:00:00.000Z");
const OPTIONS = {
  enabled: true,
  pollIntervalMs: 900_000,
  settleMs: 600_000,
  batchSize: 20,
  failureThreshold: 5,
};
const CODE_EVENT = "33333333-3333-4333-8333-333333333333";
const LEGAL_EVENT = "44444444-4444-4444-8444-444444444444";
const REASSESSMENT = "55555555-5555-4555-8555-555555555555";
const PINS = [
  { repositoryKey: "api", repositorySnapshotId: "snap-api" },
  { repositoryKey: "web", repositorySnapshotId: "snap-web" },
];
const AUTO_BUDGET = { monthlyCreditCap: 100, maxConcurrentReassessments: 1 };

const customer = (overrides: Partial<ExecutionActor> = {}): ExecutionActor => ({
  kind: EXECUTION_ACTOR_KINDS.CUSTOMER,
  ownerId: "owner-1",
  correlationId: "cid",
  ...overrides,
});
const system = (): ExecutionActor => ({
  kind: EXECUTION_ACTOR_KINDS.SYSTEM,
  ownerId: "owner-1",
  correlationId: "cid",
});

beforeAll(() => {
  jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
});

function harness(
  seed: FakeChangeEventSeed = {},
  options: {
    confirm?: () => Promise<unknown>;
    preview?: () => Promise<ReassessmentPreviewResponse>;
    estimate?: number | null;
  } = {},
) {
  const fake = fakeChangeEventPrisma({
    pins: PINS,
    events: [{ id: CODE_EVENT, state: "AWAITING_APPROVAL" }],
    ...seed,
  });
  const preview = jest.fn<
    (input: Record<string, unknown>) => Promise<ReassessmentPreviewResponse>
  >(options.preview ?? (() => Promise.resolve(previewResponse())));
  const confirm = jest.fn<(input: Record<string, unknown>) => Promise<unknown>>(
    options.confirm ??
      (() =>
        Promise.resolve({
          reassessmentId: REASSESSMENT,
          targetAssessmentId: "target-1",
          status: "AUDIT_SUBMITTED",
          failureCode: null,
        })),
  );
  const estimate = jest.fn(() =>
    Promise.resolve(options.estimate === undefined ? 12 : options.estimate),
  );
  const executor = new ChangeEventExecutorService(
    fake.prisma,
    { preview } as never,
    { confirm } as never,
    { estimate } as never,
    new MonitorBudgetGuardService(OPTIONS),
    new FreshnessProjectorService(),
    // Keep notification delivery in memory while exercising the real enqueuer.
    fakeComplianceOutbox().notifier,
    new MonitorPlanSummaryService({
      readDocumentFacts: () => Promise.resolve(new Map()),
    } as never),
    OPTIONS,
  );
  return { ...fake, executor, preview, confirm, estimate };
}

describe("ChangeEventExecutorService", () => {
  describe("customer approval", () => {
    it("re-previews the stored exact commits with persistence, confirms once and records the run", async () => {
      const h = harness();

      const result = await h.executor.execute([CODE_EVENT], customer(), NOW);

      expect(result).toMatchObject({
        outcome: EXECUTION_OUTCOMES.STARTED,
        reassessmentId: REASSESSMENT,
        targetAssessmentId: "target-1",
        mergedEventIds: [CODE_EVENT],
      });
      expect(h.preview).toHaveBeenCalledTimes(1);
      const previewInput = h.preview.mock.calls[0][0] as {
        persist: boolean;
        monitored: boolean;
        request: { repositories: unknown[] };
      };
      expect(previewInput.persist).toBe(true);
      expect(previewInput.monitored).toBe(true);
      expect(previewInput.request.repositories[0]).toEqual({
        baseRepositorySnapshotId: "snap-api",
        selector: {
          type: REASSESSMENT_SELECTOR_TYPES.COMMIT,
          commitSha: COMMIT_B,
        },
      });
      expect(h.confirm).toHaveBeenCalledTimes(1);
      expect(h.confirm.mock.calls[0][0]).toMatchObject({
        baseAssessmentId: "baseline-1",
        ownerId: "owner-1",
        request: {
          planId: "22222222-2222-4222-8222-222222222222",
          idempotencyKey: deterministicUuid(`monitor:${CODE_EVENT}`),
        },
      });
      expect(h.event(CODE_EVENT)).toMatchObject({
        state: "EXECUTING",
        reassessmentId: REASSESSMENT,
      });
      expect(h.runs).toHaveLength(1);
      expect(h.runs[0]).toMatchObject({
        status: "RUNNING",
        estimatedCredits: 12,
        changeEventId: CODE_EVENT,
        reassessmentId: REASSESSMENT,
      });
      expect(h.monitor.freshnessStatus).toBe(
        COMPLIANCE_FRESHNESS_STATUSES.REASSESSMENT_RUNNING,
      );
      expect(h.monitor.freshnessReasons).toContain(
        COMPLIANCE_FRESHNESS_REASONS.REASSESSMENT_IN_PROGRESS,
      );
    });

    it("passes the customer's acknowledgements and honours a caller-chosen idempotency key", async () => {
      const key = "66666666-6666-4666-8666-666666666666";
      const h = harness();
      await h.executor.execute(
        [CODE_EVENT],
        customer({
          acknowledgedUnmappedRuleIds: ["u1"],
          acknowledgedReviewRuleIds: ["v1", "v2"],
          idempotencyKey: key,
        }),
        NOW,
      );
      expect(h.confirm.mock.calls[0][0]).toMatchObject({
        request: {
          acknowledgedUnmappedRuleIds: ["u1"],
          acknowledgedReviewRuleIds: ["v1", "v2"],
          idempotencyKey: key,
        },
      });
    });

    it("is idempotent: a second approval returns the same reassessment without another preview or confirm", async () => {
      const h = harness();
      const first = await h.executor.execute([CODE_EVENT], customer(), NOW);
      const second = await h.executor.execute([CODE_EVENT], customer(), NOW);

      expect(second).toMatchObject({
        outcome: EXECUTION_OUTCOMES.REPLAYED,
        reassessmentId: first.reassessmentId,
        targetAssessmentId: null,
        mergedEventIds: [CODE_EVENT],
      });
      expect(h.preview).toHaveBeenCalledTimes(1);
      expect(h.confirm).toHaveBeenCalledTimes(1);
      expect(h.runs).toHaveLength(1);
    });

    it("looks another owner's event up as not found and touches nothing", async () => {
      const h = harness();
      await expect(
        h.executor.execute([CODE_EVENT], customer({ ownerId: "owner-2" }), NOW),
      ).rejects.toMatchObject({
        status: 404,
        response: {
          problem: {
            code: COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_FOUND,
            status: 404,
          },
        },
      });
      expect(h.preview).not.toHaveBeenCalled();
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.event(CODE_EVENT).state).toBe("AWAITING_APPROVAL");
    });

    it("refuses events that are not approvable", async () => {
      for (const state of ["READY", "DISMISSED", "FAILED", "SUPERSEDED"]) {
        const h = harness({ events: [{ id: CODE_EVENT, state }] });
        await expect(
          h.executor.execute([CODE_EVENT], customer(), NOW),
        ).rejects.toMatchObject({
          status: 409,
          response: {
            problem: {
              code: COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE,
            },
          },
        });
        expect(h.confirm).not.toHaveBeenCalled();
      }
    });

    it("lets a customer run a notified (PLANNED) event of a NOTIFY_ONLY monitor by hand", async () => {
      const h = harness({
        events: [{ id: CODE_EVENT, state: "PLANNED" }],
      });
      const result = await h.executor.execute([CODE_EVENT], customer(), NOW);
      expect(result.outcome).toBe(EXECUTION_OUTCOMES.STARTED);
      expect(h.event(CODE_EVENT).state).toBe("EXECUTING");
    });

    it("may approve while the monitor is paused for budget reasons", async () => {
      const h = harness({
        enabled: false,
        pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.BUDGET_EXHAUSTED,
      });
      const result = await h.executor.execute([CODE_EVENT], customer(), NOW);
      expect(result.outcome).toBe(EXECUTION_OUTCOMES.STARTED);
    });
  });

  describe("merging simultaneous changes", () => {
    it("folds a Git event and a legal event into one preview, one run and one reassessment", async () => {
      const h = harness({
        events: [
          { id: CODE_EVENT, state: "AWAITING_APPROVAL" },
          {
            id: LEGAL_EVENT,
            state: "PLANNED",
            kind: COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
            payload: {},
          },
        ],
      });

      const result = await h.executor.execute([CODE_EVENT], customer(), NOW);

      expect(h.preview).toHaveBeenCalledTimes(1);
      const request = (
        h.preview.mock.calls[0][0] as {
          request: { legalVersion: unknown; repositories: unknown[] };
        }
      ).request;
      expect(request.legalVersion).toEqual({
        type: REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED,
      });
      expect(request.repositories[0]).toMatchObject({
        selector: { type: REASSESSMENT_SELECTOR_TYPES.COMMIT },
      });
      expect(h.confirm).toHaveBeenCalledTimes(1);
      expect(h.runs).toHaveLength(1);
      expect(result.mergedEventIds.sort()).toEqual(
        [CODE_EVENT, LEGAL_EVENT].sort(),
      );
      for (const id of [CODE_EVENT, LEGAL_EVENT]) {
        expect(h.event(id)).toMatchObject({
          state: "EXECUTING",
          reassessmentId: REASSESSMENT,
        });
      }
      // The key comes from the event the customer approved.
      expect(
        (h.confirm.mock.calls[0][0] as { request: { idempotencyKey: string } })
          .request.idempotencyKey,
      ).toBe(deterministicUuid(`monitor:${CODE_EVENT}`));
    });

    it("does not fold in a READY event the customer has not been told about", async () => {
      const h = harness({
        events: [
          { id: CODE_EVENT, state: "AWAITING_APPROVAL" },
          {
            id: LEGAL_EVENT,
            state: "READY",
            kind: COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
            payload: {},
          },
        ],
      });
      await h.executor.execute([CODE_EVENT], customer(), NOW);
      expect(h.event(LEGAL_EVENT).state).toBe("READY");
      expect(
        (
          h.preview.mock.calls[0][0] as {
            request: { legalVersion: { type: string } };
          }
        ).request.legalVersion.type,
      ).toBe(REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET);
    });
  });

  describe("failures", () => {
    it("marks the events FAILED, counts the failure and does not retry when confirm fails", async () => {
      const h = harness(
        {},
        {
          confirm: () =>
            Promise.reject(
              problemException(
                REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE,
                "cid",
                { status: 422 },
              ),
            ),
        },
      );

      await expect(
        h.executor.execute([CODE_EVENT], customer(), NOW),
      ).rejects.toMatchObject({ status: 422 });

      expect(h.confirm).toHaveBeenCalledTimes(1);
      expect(h.event(CODE_EVENT).state).toBe("FAILED");
      expect(h.monitor.consecutiveFailures).toBe(1);
      expect(h.runs).toHaveLength(0);
      // A failed event is terminal: executing it again is refused, never retried.
      await expect(
        h.executor.execute([CODE_EVENT], customer(), NOW),
      ).rejects.toMatchObject({ status: 409 });
      expect(h.confirm).toHaveBeenCalledTimes(1);
    });

    it("opens the circuit breaker when the failure reaches the threshold, not before", async () => {
      const failingConfirm = () =>
        Promise.reject(
          problemException(
            REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE,
            "cid",
            { status: 422 },
          ),
        );
      const before = harness(
        { consecutiveFailures: 3 },
        { confirm: failingConfirm },
      );
      await before.executor
        .execute([CODE_EVENT], customer(), NOW)
        .catch(() => undefined);
      expect(before.monitor.consecutiveFailures).toBe(4);
      expect(before.monitor.pausedReason).toBeNull();
      expect(before.monitor.enabled).toBe(true);

      const atThreshold = harness(
        { consecutiveFailures: 4 },
        { confirm: failingConfirm },
      );
      await atThreshold.executor
        .execute([CODE_EVENT], customer(), NOW)
        .catch(() => undefined);
      expect(atThreshold.monitor.consecutiveFailures).toBe(5);
      expect(atThreshold.monitor.pausedReason).toBe(
        COMPLIANCE_MONITOR_PAUSE_REASONS.CIRCUIT_OPEN,
      );
      expect(atThreshold.monitor.enabled).toBe(false);
      expect(atThreshold.monitor.freshnessStatus).toBe(
        COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE,
      );
    });

    it("counts a lineage that failed to start as a failure and reports it to the customer", async () => {
      const h = harness(
        {},
        {
          confirm: () =>
            Promise.resolve({
              reassessmentId: REASSESSMENT,
              targetAssessmentId: "target-1",
              status: "FAILED",
              failureCode: "AUDIT_SUBMIT_REJECTED",
            }),
        },
      );
      await expect(
        h.executor.execute([CODE_EVENT], customer(), NOW),
      ).rejects.toMatchObject({
        status: 409,
        response: { problem: { code: "AUDIT_SUBMIT_REJECTED" } },
      });
      expect(h.event(CODE_EVENT).state).toBe("FAILED");
      expect(h.monitor.consecutiveFailures).toBe(1);
      expect(h.runs).toHaveLength(0);
    });

    it("hands a problem the owner can fix back without counting a failure or changing the event", async () => {
      for (const code of [
        REASSESSMENT_ERROR_CODES.REVIEW_RULES_NOT_ACKNOWLEDGED,
        REASSESSMENT_ERROR_CODES.UNMAPPED_RULES_NOT_ACKNOWLEDGED,
        BILLING_ERROR_CODES.paymentRequired,
      ]) {
        const h = harness(
          {},
          {
            confirm: () =>
              Promise.reject(problemException(code, "cid", { status: 422 })),
          },
        );
        await expect(
          h.executor.execute([CODE_EVENT], customer(), NOW),
        ).rejects.toMatchObject({ response: { problem: { code } } });
        expect(h.event(CODE_EVENT).state).toBe("AWAITING_APPROVAL");
        expect(h.monitor.consecutiveFailures).toBe(0);
        expect(h.runs).toHaveLength(0);
      }
    });

    it("rethrows a refused preview to the customer and leaves the event approvable", async () => {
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
      await expect(
        h.executor.execute([CODE_EVENT], customer(), NOW),
      ).rejects.toMatchObject({ status: 409 });
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.event(CODE_EVENT).state).toBe("AWAITING_APPROVAL");
      expect(h.monitor.consecutiveFailures).toBe(0);
    });
  });

  describe("adopting an existing reassessment", () => {
    it("does not confirm again when the reassessment already exists under the key", async () => {
      const h = harness({
        reassessments: [
          {
            id: REASSESSMENT,
            idempotencyKey: deterministicUuid(`monitor:${CODE_EVENT}`),
            targetAssessmentId: "target-1",
          },
        ],
      });
      const result = await h.executor.execute([CODE_EVENT], customer(), NOW);
      expect(result).toMatchObject({
        outcome: EXECUTION_OUTCOMES.STARTED,
        reassessmentId: REASSESSMENT,
        targetAssessmentId: "target-1",
      });
      expect(h.preview).not.toHaveBeenCalled();
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.event(CODE_EVENT).state).toBe("EXECUTING");
    });
  });

  describe("unattended runs", () => {
    const autoSeed = (
      overrides: FakeChangeEventSeed = {},
    ): FakeChangeEventSeed => ({
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
      autoReassessConsentedAt: new Date("2026-12-01T00:00:00.000Z"),
      budgetPolicy: AUTO_BUDGET,
      events: [{ id: CODE_EVENT, state: "READY" }],
      ...overrides,
    });

    it("starts the reassessment without ever supplying acknowledgements", async () => {
      const h = harness(autoSeed());
      const result = await h.executor.execute([CODE_EVENT], system(), NOW);
      expect(result.outcome).toBe(EXECUTION_OUTCOMES.STARTED);
      expect(h.confirm.mock.calls[0][0]).toMatchObject({
        request: {
          acknowledgedUnmappedRuleIds: [],
          acknowledgedReviewRuleIds: [],
        },
      });
      expect(h.event(CODE_EVENT).state).toBe("EXECUTING");
    });

    it("re-checks the budget before confirming and pauses when the cap would be exceeded", async () => {
      const h = harness(autoSeed(), { estimate: 150 });
      const result = await h.executor.execute([CODE_EVENT], system(), NOW);
      expect(result.outcome).toBe(EXECUTION_OUTCOMES.PAUSED);
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.monitor.pausedReason).toBe(
        COMPLIANCE_MONITOR_PAUSE_REASONS.BUDGET_EXHAUSTED,
      );
      expect(h.event(CODE_EVENT).state).toBe("AWAITING_APPROVAL");
    });

    it("never self-executes without the recorded opt-in", async () => {
      const h = harness(autoSeed({ autoReassessConsentedAt: null }));
      const result = await h.executor.execute([CODE_EVENT], system(), NOW);
      expect(result.outcome).toBe(EXECUTION_OUTCOMES.AWAITING_APPROVAL);
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.event(CODE_EVENT).state).toBe("AWAITING_APPROVAL");
    });

    it("diverts to approval when the fresh plan holds review rules", async () => {
      const h = harness(autoSeed(), {
        preview: () =>
          Promise.resolve(
            previewResponse({
              reviewRules: [
                { assessmentRuleId: "r9", assessmentRuleVersion: "1" },
              ],
            }),
          ),
      });
      const result = await h.executor.execute([CODE_EVENT], system(), NOW);
      expect(result.outcome).toBe(EXECUTION_OUTCOMES.AWAITING_APPROVAL);
      expect(h.confirm).not.toHaveBeenCalled();
    });

    it("parks the event for approval when confirm needs an acknowledgement, without counting a failure", async () => {
      const h = harness(autoSeed(), {
        confirm: () =>
          Promise.reject(
            problemException(
              REASSESSMENT_ERROR_CODES.REVIEW_RULES_NOT_ACKNOWLEDGED,
              "cid",
              { status: 422 },
            ),
          ),
      });
      const result = await h.executor.execute([CODE_EVENT], system(), NOW);
      expect(result).toMatchObject({
        outcome: EXECUTION_OUTCOMES.AWAITING_APPROVAL,
        failureCode: REASSESSMENT_ERROR_CODES.REVIEW_RULES_NOT_ACKNOWLEDGED,
      });
      expect(h.event(CODE_EVENT).state).toBe("AWAITING_APPROVAL");
      expect(h.monitor.consecutiveFailures).toBe(0);
    });

    it("fails the event once on an unexpected confirm error and does not retry", async () => {
      const h = harness(autoSeed(), {
        confirm: () => Promise.reject(new Error("provider exploded")),
      });
      const result = await h.executor.execute([CODE_EVENT], system(), NOW);
      expect(result.outcome).toBe(EXECUTION_OUTCOMES.START_FAILED);
      expect(h.event(CODE_EVENT).state).toBe("FAILED");
      expect(h.monitor.consecutiveFailures).toBe(1);
      expect(h.confirm).toHaveBeenCalledTimes(1);
    });

    it("does nothing for a paused monitor or an event that is no longer READY", async () => {
      const paused = harness(
        autoSeed({
          enabled: false,
          pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.CIRCUIT_OPEN,
        }),
      );
      await expect(
        paused.executor.execute([CODE_EVENT], system(), NOW),
      ).resolves.toMatchObject({ outcome: EXECUTION_OUTCOMES.SKIPPED });
      const taken = harness(
        autoSeed({ events: [{ id: CODE_EVENT, state: "EXECUTING" }] }),
      );
      await expect(
        taken.executor.execute([CODE_EVENT], system(), NOW),
      ).resolves.toMatchObject({ outcome: EXECUTION_OUTCOMES.SKIPPED });
      expect(paused.confirm).not.toHaveBeenCalled();
      expect(taken.confirm).not.toHaveBeenCalled();
    });
  });
});
