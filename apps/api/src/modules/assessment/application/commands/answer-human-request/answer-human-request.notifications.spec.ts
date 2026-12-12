import { randomUUID } from "node:crypto";
import { describe, expect, it, jest } from "@jest/globals";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import { HUMAN_RESOLUTION_CONTROL_TYPES } from "@lcsp/contracts/assessment-domain";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { NOTIFICATION_RESOLUTION_STATES } from "@lcsp/contracts/notifications";

import type { ResolveHumanRequestNotificationsInput } from "../../../../notifications/application/ports/persistence/notifications.repository.port.js";
import type { NotificationLifecycleService } from "../../../../notifications/application/services/notification-lifecycle.service.js";
import { AnswerHumanRequestCommand } from "./answer-human-request.command.js";
import { AnswerHumanRequestHandler } from "./answer-human-request.handler.js";

describe("AnswerHumanRequestHandler notification lifecycle", () => {
  function buildFixture() {
    const assessmentId = randomUUID();
    const requestId = randomUUID();
    const threadId = randomUUID();
    const checkpointId = randomUUID();
    const ownerId = randomUUID();
    const request = {
      assessmentId,
      requestId,
      threadId,
      checkpointId,
      assessmentRuleId: "RULE-A",
      criterionIds: ["criterion-1"],
      dependencies: [
        { assessmentRuleId: "RULE-A", criterionIds: ["criterion-1"] },
      ],
      requestRevision: 0,
      status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN as string,
      controlType: HUMAN_RESOLUTION_CONTROL_TYPES.FREE_TEXT as string,
      choices: [] as Array<{ value: string; label: string }>,
      question: "Which legal entity operates this deployment?",
      answers: [] as Array<Record<string, unknown>>,
      resolvedFactId: null,
      factNeedId: null as string | null,
      factNeed: null,
    };

    const tx = {
      assessmentRuleAuditItem: {
        findMany: jest.fn(() => Promise.resolve([])),
      },
      assessmentHumanRequest: {
        findFirst: jest.fn(() => Promise.resolve(request)),
        update: jest.fn(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(Object.assign(request, data)),
        ),
        count: jest.fn(() => Promise.resolve(0)),
        findMany: jest.fn(() => Promise.resolve([])),
      },
      assessmentHumanRequestDependency: {
        count: jest.fn(() => Promise.resolve(0)),
      },
      assessmentCase: {
        update: jest.fn(() => Promise.resolve({})),
      },
      assessmentEvidence: {
        // Preserve the Prisma argument shape so typed Jest assertions can inspect persisted evidence.
        create: jest.fn((_input: { data: Record<string, unknown> }) =>
          Promise.resolve({}),
        ),
      },
      assessmentCaseFact: {
        // Fact writes accept data too; a zero-argument mock makes toHaveBeenCalledWith fail typechecking.
        create: jest.fn((_input: { data: Record<string, unknown> }) =>
          Promise.resolve({}),
        ),
      },
      assessmentCaseFactEvidence: {
        create: jest.fn(() => Promise.resolve({})),
      },
      assessmentFactNeed: {
        updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
      },
      assessmentHumanFactProposal: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(data),
        ),
      },
      assessmentDecisionCoverage: {
        updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
      },
    };

    const syncHumanRequestResolutionInTx = jest.fn<
      (
        txArg: unknown,
        input: ResolveHumanRequestNotificationsInput,
      ) => Promise<number>
    >(() => Promise.resolve(1));

    const handler = new AnswerHumanRequestHandler(
      {
        $transaction: (run: (value: typeof tx) => unknown) => run(tx),
      } as never,
      {
        requireOwner: () =>
          Promise.resolve({
            ownerId,
            lifecycleState: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
            lifecycleRevision: 1,
            blockerReason: null,
            blockerReference: null,
            runtime: {
              threadId,
              checkpointId,
              currentAuditRequestId: null,
              executionState: AGENT_EXECUTION_STATES.INTERRUPTED,
            },
          }),
      } as never,
      {
        lockCase: () => Promise.resolve(undefined),
        loadPins: () =>
          Promise.resolve({
            caseRevision: 3,
            repositoryCommit: "a".repeat(40),
          }),
      } as never,
      { appendInTx: () => Promise.resolve(undefined) } as never,
      { invalidateFinalReportInTx: () => Promise.resolve(undefined) } as never,
      { transitionVerifiedInTx: () => Promise.resolve({}) } as never,
      { enqueue: () => Promise.resolve({}) } as never,
      { writeInTx: () => Promise.resolve(undefined) } as never,
      {
        syncHumanRequestResolutionInTx,
      } as unknown as NotificationLifecycleService,
    );

    const makeCommand = (doesNotKnow: boolean) =>
      new AnswerHumanRequestCommand(
        assessmentId,
        requestId,
        {
          userId: ownerId,
          role: AUTH_USER_ROLES.customer,
          sessionId: randomUUID(),
          scope: "all",
        },
        {
          expectedRequestRevision: 0,
          expectedCaseRevision: 3,
          idempotencyKey: randomUUID(),
          ...(doesNotKnow
            ? { doesNotKnow: true as const }
            : {
                doesNotKnow: false as const,
                answer: "Example Legal Entity Ltd.",
              }),
        },
        randomUUID(),
      );

    return {
      tx,
      assessmentId,
      requestId,
      handler,
      makeCommand,
      syncHumanRequestResolutionInTx,
    };
  }

  it("marks associated notification RESOLVED when an accepted answer resolves the HumanRequest", async () => {
    const f = buildFixture();

    await f.handler.execute(f.makeCommand(false));

    expect(f.syncHumanRequestResolutionInTx).toHaveBeenCalledTimes(1);
    expect(f.syncHumanRequestResolutionInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        assessmentId: f.assessmentId,
        humanRequestIds: [f.requestId],
        toResolutionState: NOTIFICATION_RESOLUTION_STATES.resolved,
      }),
    );
  });

  it("keeps notification OPEN when the customer answers doesNotKnow", async () => {
    const f = buildFixture();

    await f.handler.execute(f.makeCommand(true));

    expect(f.syncHumanRequestResolutionInTx).not.toHaveBeenCalled();
  });

  it("preserves the submitted answer in history while fact and evidence expose visible controls", async () => {
    const f = buildFixture();
    const command = f.makeCommand(false);
    const original = "Công ty\u202e Việt";
    Object.assign(command.request, { answer: original });
    await f.handler.execute(command);
    expect(f.tx.assessmentHumanRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          answers: expect.arrayContaining([
            expect.objectContaining({ answer: original }),
          ]),
        }),
      }),
    );
    expect(f.tx.assessmentCaseFact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          statement: expect.stringContaining("Công ty[U+202E] Việt"),
        }),
      }),
    );
    expect(f.tx.assessmentEvidence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({ answer: "Công ty[U+202E] Việt" }),
        }),
      }),
    );
  });
});
