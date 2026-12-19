import { ASSESSMENT_RUNTIME_CONTROL_STATES } from "@lcsp/contracts/evidence";
import {
  ADMISSION_STATES,
  RECONCILIATION_CASE_STATES,
} from "@lcsp/contracts/billing";
import { HttpException } from "@nestjs/common";
import {
  ASSESSMENT_ROOT_BOUNDARY,
  adminCheckpointRetryOverrideSchema,
  RULE_AUDIT_STATUSES,
} from "@lcsp/contracts/assessment-domain";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import { jest } from "@jest/globals";
import { randomUUID } from "node:crypto";
import { AssessmentRuntimeAuthority } from "./assessment-runtime-authority.service.js";
import type { AuthorizedRootRun } from "./assessment-runtime-authority.service.js";

describe("AssessmentRuntimeAuthority selected rule membership", () => {
  const authority = new AssessmentRuntimeAuthority(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const assessmentRuleId = "RULE-3";
  const correlationId = randomUUID();

  it.each(["RESOLVED", "INVESTIGATING", "INVALIDATED"])(
    "rejects a previously covered %s rule absent from the current request",
    async (historicalState) => {
      expect(historicalState).toMatch(/^(RESOLVED|INVESTIGATING|INVALIDATED)$/);
      const tx = {
        assessmentRuleAuditItem: {
          findUnique: jest
            .fn<() => Promise<{ assessmentRuleId: string } | null>>()
            .mockResolvedValue(null),
        },
        assessmentDecisionCoverage: { findUnique: jest.fn() },
      };
      const run: AuthorizedRootRun = {
        assessmentId: randomUUID(),
        threadId: randomUUID(),
        executionId: randomUUID(),
        auditRequestId: randomUUID(),
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
        blockerReason: null,
        blockerReference: null,
      };

      let failure: unknown;
      try {
        await authority.requireSelectedRuleMembershipInTx(
          tx as never,
          run,
          assessmentRuleId,
          correlationId,
        );
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(HttpException);
      expect((failure as HttpException).getStatus()).toBe(403);
      expect(tx.assessmentRuleAuditItem.findUnique).toHaveBeenCalledWith({
        where: {
          requestId_assessmentRuleId: {
            requestId: run.auditRequestId,
            assessmentRuleId,
          },
        },
        select: { assessmentRuleId: true },
      });
      expect(tx.assessmentDecisionCoverage.findUnique).not.toHaveBeenCalled();
    },
  );

  it("does not let membership in an earlier request authorize a replay", async () => {
    const firstRequestId = randomUUID();
    const secondRequestId = randomUUID();
    const findUnique = jest
      .fn<() => Promise<{ assessmentRuleId: string } | null>>()
      .mockResolvedValueOnce({ assessmentRuleId })
      .mockResolvedValueOnce(null);
    const tx = { assessmentRuleAuditItem: { findUnique } };
    const run: AuthorizedRootRun = {
      assessmentId: randomUUID(),
      threadId: randomUUID(),
      executionId: randomUUID(),
      auditRequestId: firstRequestId,
      lifecycleState: "ACTIVE",
      lifecycleRevision: 1,
      blockerReason: null,
      blockerReference: null,
    };

    await authority.requireSelectedRuleMembershipInTx(
      tx as never,
      run,
      assessmentRuleId,
      correlationId,
    );
    await expect(
      authority.requireSelectedRuleMembershipInTx(
        tx as never,
        { ...run, auditRequestId: secondRequestId },
        assessmentRuleId,
        correlationId,
      ),
    ).rejects.toBeInstanceOf(HttpException);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it("preserves the explicit legacy full-audit path", async () => {
    const findUnique =
      jest.fn<() => Promise<{ assessmentRuleId: string } | null>>();
    await authority.requireSelectedRuleMembershipInTx(
      { assessmentRuleAuditItem: { findUnique } } as never,
      {
        assessmentId: randomUUID(),
        threadId: randomUUID(),
        executionId: randomUUID(),
        auditRequestId: null,
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
        blockerReason: null,
        blockerReference: null,
      },
      assessmentRuleId,
      correlationId,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });
});

describe("AssessmentRuntimeAuthority authorizeInTx lease validation", () => {
  const authority = new AssessmentRuntimeAuthority(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const assessmentId = randomUUID();
  const leaseToken = "lease-token-123";
  const correlationId = randomUUID();

  function mockTx(overrides: Record<string, unknown> = {}) {
    const defaultAssessment = [
      {
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
        blockerReason: null,
        blockerReference: null,
      },
    ];
    const defaultRuntime = [
      {
        threadId: randomUUID(),
        checkpointNamespace: null,
        checkpointId: null,
        currentExecutionId: randomUUID(),
        currentAuditRequestId: null,
        executionState: "RUNNING",
        leaseToken,
        leaseExpiresAt: new Date(Date.now() - 5000), // Expired 5 seconds ago
        ...overrides,
      },
    ];
    return {
      $queryRaw: jest.fn<(...args: unknown[]) => Promise<unknown>>(
        (query: unknown) => {
          const text = JSON.stringify(query);
          if (text.includes("AssessmentRuntime")) {
            return Promise.resolve(defaultRuntime);
          }
          return Promise.resolve(defaultAssessment);
        },
      ),
    };
  }

  it("rejects an expired lease by default with HTTP 403", async () => {
    const tx = mockTx();
    await expect(
      authority.authorizeInTx(tx as never, {
        assessmentId,
        leaseToken,
        correlationId,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("permits terminal settlement on expired lease when allowExpiredLease is true (Zombie Run prevention)", async () => {
    const tx = mockTx();
    const result = await authority.authorizeInTx(tx as never, {
      assessmentId,
      leaseToken,
      correlationId,
      allowExpiredLease: true,
    });
    expect(result.assessmentId).toBe(assessmentId);
    expect(result.lifecycleState).toBe("ACTIVE");
  });
});

// Capacity can acknowledge quiescence before a crashed worker settles its last lease.
it("quarantines the current Root command after its exact slot was released", async () => {
  const releasedSlot = { commandId: "root-command", releasedAt: new Date() };
  const runId = randomUUID();
  const assessmentId = randomUUID();
  const stopAtQuarantine = new Error("quarantine write reached");
  const tx = {
    assessmentRuntimeTurn: {
      findUnique: async () => ({ contextJson: { runtimeRunId: runId } }),
    },
    assessmentRootExecutionSlot: {
      findFirst: async ({ where }: { where: { releasedAt?: null } }) =>
        where.releasedAt === null ? null : releasedSlot,
    },
    outboxMessage: {
      update: jest
        .fn<() => Promise<never>>()
        .mockRejectedValue(stopAtQuarantine),
    },
  };
  const authority = new AssessmentRuntimeAuthority(
    {
      $transaction: (work: (client: typeof tx) => unknown) => work(tx),
    } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  jest.spyOn(authority, "authorizeInTx").mockResolvedValue({
    assessmentId,
    threadId: randomUUID(),
    executionId: randomUUID(),
    auditRequestId: null,
    lifecycleState: "ACTIVE",
    lifecycleRevision: 1,
    blockerReason: null,
    blockerReference: null,
  });

  await expect(
    authority.finishExecution({
      assessmentId,
      leaseToken: randomUUID(),
      correlationId: randomUUID(),
      toState: AGENT_EXECUTION_STATES.FAILED,
      recoveryRequired: true,
    }),
  ).rejects.toBe(stopAtQuarantine);
  expect(tx.outboxMessage.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: releasedSlot.commandId },
    }),
  );
});

// Exercise settlement with persistent billing state and a transaction-local outbox.
it.each(["safe", "OUTCOME_UNKNOWN", "missing receipt", "missing checkpoint"])(
  "gates delayed checkpoint retry for %s",
  async (scenario) => {
    const assessmentId = randomUUID();
    const auditRequestId = randomUUID();
    const threadId = randomUUID();
    const executionId = randomUUID();
    const checkpointId = randomUUID();
    const before = Date.now();
    const tx = {
      assessmentRuntime: { update: jest.fn() },
      assessmentRuntimeTurn: {
        findUnique: async () => ({
          assessmentId,
          threadId,
          boundary: ASSESSMENT_ROOT_BOUNDARY,
          contextJson: { auditRequestId, checkpointThreadId: auditRequestId },
        }),
        update: jest.fn(),
      },
      assessmentRuleAuditRequest: {
        findUniqueOrThrow: async () => ({
          status: RULE_AUDIT_STATUSES.RUNNING,
        }),
        update: jest.fn(),
      },
      billableInvocationAdmission: {
        findFirst: jest
          .fn<() => Promise<object | null>>()
          .mockResolvedValueOnce(
            scenario === "OUTCOME_UNKNOWN" ? { id: executionId } : null,
          )
          .mockResolvedValueOnce(
            scenario === "missing receipt" ? null : { id: executionId },
          ),
      },
      outboxMessage: {
        update: jest.fn<(write: { data: { nextAttemptAt: Date } }) => void>(),
      },
    };
    const enqueue = jest.fn(async () => executionId);
    const authority = new AssessmentRuntimeAuthority(
      {
        $transaction: (work: (client: typeof tx) => unknown) => work(tx),
      } as never,
      { appendInTx: jest.fn() } as never,
      {} as never,
      {} as never,
    );
    Object.assign(authority, { outbox: { enqueue } });
    jest.spyOn(authority, "authorizeInTx").mockResolvedValue({
      assessmentId,
      threadId,
      executionId,
      auditRequestId,
      lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
      lifecycleRevision: 1,
      blockerReason: null,
      blockerReference: null,
    });
    const finish = {
      assessmentId,
      checkpointId:
        scenario === "missing checkpoint" ? undefined : checkpointId,
      leaseToken: randomUUID(),
      correlationId: randomUUID(),
      toState: AGENT_EXECUTION_STATES.FAILED,
      retryFromCheckpoint: true,
    };
    await authority.finishExecution(finish);
    if (scenario !== "safe") {
      expect(enqueue).not.toHaveBeenCalled();
      expect(tx.assessmentRuleAuditRequest.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: RULE_AUDIT_STATUSES.FAILED },
        }),
      );
    } else {
      expect(enqueue).toHaveBeenCalledTimes(1);
      const [[write]] = tx.outboxMessage.update.mock.calls;
      expect(write.data.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
        before + 30_000,
      );
      expect(tx.assessmentRuntimeTurn.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            contextJson: expect.objectContaining({
              autoRetryCheckpointId: checkpointId,
            }),
          }),
        }),
      );
    }
  },
);

// An override must prove a stale or mistyped checkpoint cannot enqueue production work.
it("rejects an admin override whose checkpoint is no longer current", async () => {
  const tx = {
    $queryRaw: jest
      .fn<() => Promise<unknown[]>>()
      .mockResolvedValueOnce([
        { lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE },
      ])
      .mockResolvedValueOnce([{ checkpointId: randomUUID() }]),
  };
  const authority = new AssessmentRuntimeAuthority(
    {
      $transaction: (work: (client: typeof tx) => unknown) => work(tx),
    } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  await expect(
    authority.overrideCheckpointRetry({
      assessmentId: randomUUID(),
      checkpointId: randomUUID(),
      actorId: randomUUID(),
      correlationId: randomUUID(),
      invocationIds: [randomUUID()],
    }),
  ).rejects.toMatchObject({ status: 409 });
});

// Consent is committed alongside the delayed command and leaves each unresolved receipt intact.
it("schedules and audits an exact unknown set without settling billing", async () => {
  const [
    assessmentId,
    requestId,
    checkpointId,
    threadId,
    executionId,
    actorId,
    commandId,
    correlationId,
    first,
    second,
  ] = Array.from({ length: 10 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const invocationIds = [first, second];
  const findMany = jest.fn(async () =>
    invocationIds.map((invocationId) => ({
      invocationId,
      state: ADMISSION_STATES.OUTCOME_UNKNOWN,
      reconciliationState: RECONCILIATION_CASE_STATES.OPEN,
    })),
  );
  const tx = {
    $queryRaw: jest
      .fn<() => Promise<unknown[]>>()
      .mockResolvedValueOnce([
        { lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE },
      ])
      .mockResolvedValueOnce([
        {
          checkpointId,
          threadId,
          currentExecutionId: executionId,
          currentAuditRequestId: requestId,
          executionState: AGENT_EXECUTION_STATES.FAILED,
        },
      ]),
    assessmentRuntimeTurn: {
      findUnique: async () => ({
        id: executionId,
        assessmentId,
        threadId,
        boundary: ASSESSMENT_ROOT_BOUNDARY,
        state: ASSESSMENT_RUNTIME_CONTROL_STATES.completed,
        checkpointJson: { checkpointId },
        contextJson: {
          auditRequestId: requestId,
          checkpointThreadId: requestId,
        },
      }),
      update: jest.fn(),
    },
    assessmentRuleAuditRequest: {
      findUnique: async () => ({
        assessmentId,
        requestId,
        status: RULE_AUDIT_STATUSES.FAILED,
      }),
      update: jest.fn(),
    },
    assessmentRootExecutionSlot: { count: async () => 0 },
    billableInvocationAdmission: { findMany },
    outboxMessage: { update: jest.fn() },
  };
  const writeInTx = jest.fn();
  const authority = new AssessmentRuntimeAuthority(
    {
      $transaction: (work: (client: typeof tx) => unknown) => work(tx),
    } as never,
    {} as never,
    {} as never,
    {} as never,
    { enqueue: async () => commandId } as never,
    { writeInTx } as never,
  );
  const before = Date.now();
  const scheduled = await authority.overrideCheckpointRetry({
    assessmentId,
    checkpointId,
    actorId,
    correlationId,
    invocationIds,
  });
  expect(Date.parse(scheduled.dueAt)).toBeGreaterThanOrEqual(before + 30_000);
  expect(scheduled.checkpointId).toBe(checkpointId);
  expect(writeInTx).toHaveBeenCalledWith(
    expect.objectContaining({
      actorId,
      resourceId: assessmentId,
      payload: expect.objectContaining({
        checkpointId,
        invocationIds,
        acceptDuplicateCharges: true,
        commandId,
      }),
    }),
    tx,
  );
  expect(findMany).toHaveBeenCalledTimes(1);
});

// The same validated receipt is read at HTTP entry and again when claiming Root.
it("accepts native billing invocation identifiers in a checkpoint retry override", () => {
  const receipt = {
    checkpointId: randomUUID(),
    invocationIds: [`inv-${randomUUID()}`, `inv-${randomUUID()}`],
    acceptDuplicateCharges: true,
  };
  expect(adminCheckpointRetryOverrideSchema.parse(receipt)).toEqual(receipt);
  expect(
    adminCheckpointRetryOverrideSchema.safeParse({
      ...receipt,
      invocationIds: [
        receipt.invocationIds[0],
        ` ${receipt.invocationIds[0]} `,
      ],
    }).success,
  ).toBe(false);
});
