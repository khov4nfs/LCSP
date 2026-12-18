import { describe, expect, it, jest } from "@jest/globals";
import {
  ASSESSMENT_LIFECYCLE_STATES,
  DECISION_RESOLUTION_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import {
  HUMAN_RESOLUTION_CONTROL_TYPES,
  type OpenAssessmentHumanRequest,
  type OpenAssessmentHumanRequestResult,
} from "@lcsp/contracts/assessment-domain";
import type { NotificationLifecycleService } from "../../../../notifications/application/services/notification-lifecycle.service.js";
import type { RecordHumanRequestBatchInput } from "../../../../notifications/application/ports/persistence/notifications.repository.port.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import { OpenHumanRequestsBatchCommand } from "./open-human-requests-batch.command.js";
import { OpenHumanRequestsBatchHandler } from "./open-human-requests-batch.handler.js";

function fixture(
  selectedRuleIds: string[] | null = null,
  notificationLifecycle?: NotificationLifecycleService,
) {
  const assessmentId = "assessment-1";
  const threadId = "thread-1";
  const requests: Record<string, unknown>[] = [];
  const dependencies: Record<string, unknown>[] = [];
  const registrations = new Map<string, Record<string, unknown>>();
  const transitions: unknown[] = [];
  const coverage = new Map<
    string,
    { assessmentRuleId: string; resolutionState: string }
  >([
    [
      "RULE-A",
      {
        assessmentRuleId: "RULE-A",
        resolutionState: DECISION_RESOLUTION_STATES.INVESTIGATING,
      },
    ],
    [
      "RULE-B",
      {
        assessmentRuleId: "RULE-B",
        resolutionState: DECISION_RESOLUTION_STATES.INVESTIGATING,
      },
    ],
  ]);
  const tx = {
    assessmentRuleAuditItem: {
      findUnique: ({
        where,
      }: {
        where: {
          requestId_assessmentRuleId: {
            requestId: string;
            assessmentRuleId: string;
          };
        };
      }) =>
        selectedRuleIds === null ||
        selectedRuleIds.includes(
          where.requestId_assessmentRuleId.assessmentRuleId,
        )
          ? Promise.resolve({
              assessmentRuleId:
                where.requestId_assessmentRuleId.assessmentRuleId,
            })
          : Promise.resolve(null),
    },
    assessmentRule: {
      findUniqueOrThrow: () => ({
        criteria: [{ criterionId: "C-1" }, { criterionId: "C-2" }],
      }),
    },
    assessmentHumanRequestRegistration: {
      findUnique: ({
        where,
      }: {
        where: {
          assessmentId_idempotencyKey: { idempotencyKey: string };
        };
      }) =>
        registrations.get(where.assessmentId_idempotencyKey.idempotencyKey) ??
        null,
      create: ({ data }: { data: Record<string, unknown> }) => {
        registrations.set(data.idempotencyKey as string, data);
        return data;
      },
    },
    assessmentHumanRequest: {
      findUnique: () => null,
      findFirst: ({
        where,
      }: {
        where: { assessmentId: string; requestId?: string; status?: string };
      }) => {
        const row = requests.find(
          (entry) =>
            entry.assessmentId === where.assessmentId &&
            (where.requestId === undefined ||
              entry.requestId === where.requestId) &&
            (where.status === undefined || entry.status === where.status),
        );
        return row
          ? {
              ...row,
              dependencies: dependencies.filter(
                (entry) => entry.requestId === row.requestId,
              ),
            }
          : null;
      },
      create: ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          ...data,
          status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
          requestRevision: 0,
        };
        requests.push(row);
        return row;
      },
      update: ({
        where,
        data,
      }: {
        where: { requestId: string };
        data: Record<string, unknown>;
      }) => {
        const row = requests.find(
          (entry) => entry.requestId === where.requestId,
        )!;
        Object.assign(row, data);
        return row;
      },
    },
    assessmentHumanRequestDependency: {
      upsert: ({
        where,
        create,
        update,
      }: {
        where: {
          requestId_assessmentRuleId: {
            requestId: string;
            assessmentRuleId: string;
          };
        };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        const key = where.requestId_assessmentRuleId;
        const row = dependencies.find(
          (entry) =>
            entry.requestId === key.requestId &&
            entry.assessmentRuleId === key.assessmentRuleId,
        );
        if (row) Object.assign(row, update);
        else dependencies.push(create);
        return Promise.resolve(row ?? create);
      },
    },
    assessmentRuleDecision: {
      updateMany: () => Promise.resolve({ count: 0 }),
    },
    assessmentDecisionCoverage: {
      update: () => Promise.resolve({}),
    },
  };
  const support = {
    lockCase: () => undefined,
    loadPins: () => ({
      caseRevision: 3,
      ruleSetVersionId: "ruleset-1",
      repositoryCommit: "a".repeat(40),
    }),
    requireCoverage: (_tx: unknown, _assessmentId: string, id: string) => {
      const row = coverage.get(id);
      if (!row) throw new Error("RULE_NOT_IN_RULE_SET");
      return row;
    },
    ruleSetIdentifiers: () => [],
    moveCoverageToWaiting: (
      _tx: unknown,
      input: { assessmentRuleId: string },
    ) => {
      coverage.get(input.assessmentRuleId)!.resolutionState =
        DECISION_RESOLUTION_STATES.WAITING_FOR_INPUT;
    },
  };
  const handler = new OpenHumanRequestsBatchHandler(
    {
      $transaction: (fn: (value: typeof tx) => unknown) => fn(tx),
    } as never,
    {
      requireSelectedRuleMembershipInTx: (
        ...args: Parameters<
          AssessmentRuntimeAuthority["requireSelectedRuleMembershipInTx"]
        >
      ) =>
        AssessmentRuntimeAuthority.prototype.requireSelectedRuleMembershipInTx(
          ...args,
        ),
      authorizeInTx: () => ({
        assessmentId,
        auditRequestId: selectedRuleIds === null ? null : "audit-current",
        threadId,
        executionId: "execution",
        lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
        lifecycleRevision: 1,
      }),
    } as never,
    support as never,
    { appendInTx: () => undefined } as never,
    { writeInTx: () => undefined } as never,
    {
      transitionVerifiedInTx: (value: unknown) => {
        transitions.push(value);
      },
    } as never,
    notificationLifecycle,
  );

  const makeRequest = (
    ruleId: string,
    key: string,
  ): OpenAssessmentHumanRequest => ({
    assessmentRuleId: ruleId,
    criterionIds: ["C-1"],
    question: `What is the operating entity for ${ruleId}?`,
    unresolvedFact: `The operating entity of ${ruleId}.`,
    decisionImpact: ["Determines applicability condition."],
    resolutionAttempts: ["Inspected repository manifests."],
    controlType: HUMAN_RESOLUTION_CONTROL_TYPES.FREE_TEXT,
    choices: [],
    expectedCaseRevision: 3,
    idempotencyKey: key,
  });

  return {
    assessmentId,
    handler,
    makeRequest,
    requests,
    dependencies,
    registrations,
    transitions,
    coverage,
  };
}

describe("OpenHumanRequestsBatchHandler", () => {
  it("rejects a distinct question while an earlier request is open, then allows it after resolution", async () => {
    const f = fixture();
    const first = new OpenHumanRequestsBatchCommand(
      f.assessmentId,
      "lease-token",
      { requests: [f.makeRequest("RULE-A", "first")] },
      "corr-1",
    );
    const second = new OpenHumanRequestsBatchCommand(
      f.assessmentId,
      "lease-token",
      { requests: [f.makeRequest("RULE-B", "second")] },
      "corr-2",
    );

    await f.handler.execute(first, true);
    await expect(f.handler.execute(second, true)).rejects.toMatchObject({
      status: 409,
    });
    expect(f.requests).toHaveLength(1);
    f.requests[0].status = HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED;
    await expect(f.handler.execute(second, true)).resolves.toMatchObject({
      requests: [expect.anything()],
    });
    expect(f.requests).toHaveLength(2);
  });

  it.each([1, 2])(
    "rejects a fresh batch of %i questions and replays existing receipts",
    async (count) => {
      const f = fixture();
      const requests = [
        f.makeRequest("RULE-A", "batch-1"),
        f.makeRequest("RULE-B", "batch-2"),
      ].slice(0, count);
      const command = new OpenHumanRequestsBatchCommand(
        f.assessmentId,
        "lease-token",
        { requests },
        "corr-batch",
      );

      await expect(f.handler.execute(command)).rejects.toMatchObject({
        status: 409,
      });
      expect(f.requests).toHaveLength(0);
      expect(f.transitions).toHaveLength(0);

      const receipts: OpenAssessmentHumanRequestResult[] = [];
      for (const request of requests) {
        const result = await f.handler.execute(
          new OpenHumanRequestsBatchCommand(
            f.assessmentId,
            "lease-token",
            { requests: [request] },
            "corr-single",
          ),
          true,
        );
        receipts.push(...result.requests);
        f.requests.at(-1)!.status = HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED;
      }

      await expect(f.handler.execute(command)).resolves.toEqual({
        requests: receipts,
      });
      expect(f.requests).toHaveLength(count);
    },
  );

  it("replays idempotently when requests are already registered", async () => {
    const f = fixture();
    const req1 = f.makeRequest("RULE-A", "batch-key-1");

    const command = new OpenHumanRequestsBatchCommand(
      f.assessmentId,
      "lease-token",
      { requests: [req1] },
      "corr-1",
    );

    const first = await f.handler.execute(command, true);
    expect(f.requests).toHaveLength(1);

    // Replay with identical payload
    const replay = await f.handler.execute(command);
    expect(replay.requests[0]?.requestId).toBe(first.requests[0]?.requestId);
    // No second request created
    expect(f.requests).toHaveLength(1);
  });

  it("rejects batch with 409 when expectedCaseRevision is stale", async () => {
    const f = fixture();
    const req1 = {
      ...f.makeRequest("RULE-A", "batch-key-1"),
      expectedCaseRevision: 2, // current is 3
    };

    const command = new OpenHumanRequestsBatchCommand(
      f.assessmentId,
      "lease-token",
      { requests: [req1] },
      "corr-1",
    );

    await expect(f.handler.execute(command)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("rejects batch with 403 when a rule is outside selected audit membership", async () => {
    const f = fixture(["RULE-A"]); // only RULE-A selected
    const req1 = f.makeRequest("RULE-A", "batch-key-1");
    const req2 = f.makeRequest("RULE-B", "batch-key-2"); // unselected

    const command = new OpenHumanRequestsBatchCommand(
      f.assessmentId,
      "lease-token",
      { requests: [req1, req2] },
      "corr-1",
    );

    await expect(f.handler.execute(command)).rejects.toMatchObject({
      status: 403,
    });
    expect(f.requests).toHaveLength(0);
  });

  it("records notifications transactionally for newly opened requests and skips idempotent replays", async () => {
    const recordHumanRequestBatchInTx = jest.fn<
      (
        tx: unknown,
        input: RecordHumanRequestBatchInput,
      ) => Promise<{ createdCount: number; emailQueued: boolean }>
    >(() => Promise.resolve({ createdCount: 1, emailQueued: true }));
    const f = fixture(null, {
      recordHumanRequestBatchInTx,
    } as unknown as NotificationLifecycleService);
    const req1 = f.makeRequest("RULE-A", "notify-key-1");

    const command = new OpenHumanRequestsBatchCommand(
      f.assessmentId,
      "lease-token",
      { requests: [req1] },
      "corr-notify",
    );

    const first = await f.handler.execute(command, true);

    expect(recordHumanRequestBatchInTx).toHaveBeenCalledTimes(1);
    expect(recordHumanRequestBatchInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        assessmentId: f.assessmentId,
        humanRequestIds: [first.requests[0]?.requestId],
        correlationId: "corr-notify",
      }),
    );

    // Replay with the same idempotencyKey must not re-create notifications.
    await f.handler.execute(command);
    expect(recordHumanRequestBatchInTx).toHaveBeenCalledTimes(1);
  });

  it("shares one execution-scoped batchKey across multiple sequential open_human_request calls in the same run", async () => {
    const recordHumanRequestBatchInTx = jest.fn<
      (
        tx: unknown,
        input: RecordHumanRequestBatchInput,
      ) => Promise<{ createdCount: number; emailQueued: boolean }>
    >(() => Promise.resolve({ createdCount: 1, emailQueued: true }));
    const f = fixture(null, {
      recordHumanRequestBatchInTx,
    } as unknown as NotificationLifecycleService);

    await f.handler.execute(
      new OpenHumanRequestsBatchCommand(
        f.assessmentId,
        "lease-token",
        { requests: [f.makeRequest("RULE-A", "notify-seq-1")] },
        "corr-seq-1",
      ),
      true,
    );
    f.requests[0].status = HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED;
    await f.handler.execute(
      new OpenHumanRequestsBatchCommand(
        f.assessmentId,
        "lease-token",
        { requests: [f.makeRequest("RULE-B", "notify-seq-2")] },
        "corr-seq-2",
      ),
      true,
    );

    expect(recordHumanRequestBatchInTx).toHaveBeenCalledTimes(2);
    const firstBatchKey =
      recordHumanRequestBatchInTx.mock.calls[0]?.[1].batchKey;
    const secondBatchKey =
      recordHumanRequestBatchInTx.mock.calls[1]?.[1].batchKey;
    expect(firstBatchKey).toBe("execution:execution");
    expect(secondBatchKey).toBe(firstBatchKey);
  });
});
