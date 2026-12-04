import { HttpException } from "@nestjs/common";
import { AGENT_EXECUTION_STATES } from "@lcsp/contracts/assessment";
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
