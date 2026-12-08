import { randomUUID } from "node:crypto";
import { describe, expect, it, jest } from "@jest/globals";
import {
  AssessmentFactNeedStatus,
  AssessmentFactNeedValueKind,
  type Prisma,
} from "@prisma/client";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import {
  HUMAN_FACT_GUARD_FAILURES,
  HUMAN_FACT_PROPOSAL_STATUSES,
  HUMAN_RESOLUTION_CONTROL_TYPES,
} from "@lcsp/contracts/assessment-domain";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import type { OutboxRepository } from "../../../../../platform/outbox/outbox.repository.js";
import { AnswerHumanRequestCommand } from "./answer-human-request.command.js";
import { AnswerHumanRequestHandler } from "./answer-human-request.handler.js";

function fixture(
  selectedRules = ["RULE-SELECTED"],
  runtimeOverride: Record<string, unknown> = {},
) {
  const assessmentId = randomUUID();
  const requestId = randomUUID();
  const auditRequestId = randomUUID();
  const threadId = randomUUID();
  const checkpointId = randomUUID() as string;
  const ownerId = randomUUID();
  const request = {
    assessmentId,
    requestId,
    threadId,
    checkpointId: checkpointId as string | null,
    assessmentRuleId: "RULE-HISTORICAL",
    criterionIds: ["criterion-1"],
    dependencies: [
      { assessmentRuleId: "RULE-HISTORICAL", criterionIds: ["criterion-1"] },
      { assessmentRuleId: "RULE-SELECTED", criterionIds: ["criterion-1"] },
    ],
    requestRevision: 0,
    status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN as string,
    controlType: HUMAN_RESOLUTION_CONTROL_TYPES.FREE_TEXT as string,
    choices: [] as Array<{ value: string; label: string }>,
    question: "Which entity operates this deployment?",
    answers: [] as Array<Record<string, unknown>>,
    resolvedFactId: null,
    factNeedId: null as string | null,
    factNeed: null as {
      valueKind: AssessmentFactNeedValueKind;
      allowedValues: string[];
    } | null,
  };
  const unrelatedRequest = {
    ...request,
    requestId: randomUUID(),
    assessmentRuleId: "RULE-UNSELECTED",
    dependencies: [],
    answers: [] as Array<Record<string, unknown>>,
  };
  const requests = [request, unrelatedRequest];
  const proposals: Array<Record<string, unknown>> = [];
  type RequestRow = (typeof requests)[number];
  type RequestFilter = {
    assessmentId?: string;
    requestId?: string;
    status?: string;
    OR?: Array<{
      assessmentRuleId?: { in: string[] };
      dependencies?: { some: { assessmentRuleId: { in: string[] } } };
    }>;
  };
  const matching = (where: RequestFilter) =>
    requests.filter(
      (row) =>
        (!where.assessmentId || row.assessmentId === where.assessmentId) &&
        (!where.requestId || row.requestId === where.requestId) &&
        (!where.status || row.status === where.status) &&
        (!where.OR ||
          where.OR.some(
            (clause) =>
              clause.assessmentRuleId?.in.includes(row.assessmentRuleId) ||
              row.dependencies.some((dependency) =>
                clause.dependencies?.some.assessmentRuleId.in.includes(
                  dependency.assessmentRuleId,
                ),
              ),
          )),
    );
  const tx = {
    assessmentRuleAuditItem: {
      findMany: jest.fn(() =>
        Promise.resolve(
          selectedRules.map((assessmentRuleId) => ({ assessmentRuleId })),
        ),
      ),
    },
    assessmentHumanRequest: {
      findFirst: jest.fn(() => Promise.resolve(request)),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(Object.assign(request, data)),
      ),
      count: jest.fn(({ where }: { where: RequestFilter }) =>
        Promise.resolve(matching(where).length),
      ),
      findMany: jest.fn(({ where }: { where: RequestFilter }) =>
        Promise.resolve(matching(where)),
      ),
    },
    assessmentHumanRequestDependency: {
      count: jest.fn(
        ({
          where,
        }: {
          where: { assessmentRuleId: string; request: { status: string } };
        }) =>
          Promise.resolve(
            requests.filter(
              (row: RequestRow) =>
                row.status === where.request.status &&
                row.dependencies.some(
                  (dependency) =>
                    dependency.assessmentRuleId === where.assessmentRuleId,
                ),
            ).length,
          ),
      ),
    },
    assessmentCase: {
      update: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({}),
    },
    assessmentEvidence: {
      create: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({}),
    },
    assessmentCaseFact: {
      create: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({}),
    },
    assessmentCaseFactEvidence: {
      create: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({}),
    },
    assessmentFactNeed: {
      updateMany: jest
        .fn<(...args: unknown[]) => Promise<{ count: number }>>()
        .mockResolvedValue({ count: 1 }),
    },
    assessmentHumanFactProposal: {
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        proposals.push(data);
        return Promise.resolve(data);
      }),
    },
    assessmentDecisionCoverage: {
      updateMany: jest
        .fn<
          (
            args: Prisma.AssessmentDecisionCoverageUpdateManyArgs,
          ) => Promise<{ count: number }>
        >()
        .mockResolvedValue({ count: 1 }),
    },
  };
  // The fixture captures the real enqueue input and the same transaction double used by the handler.
  const outbox = {
    enqueue: jest
      .fn<
        (
          command: Parameters<OutboxRepository["enqueue"]>[0],
          transaction: typeof tx,
        ) => ReturnType<OutboxRepository["enqueue"]>
      >()
      .mockResolvedValue("human-review-command"),
  };
  const coordinator = {
    transitionVerifiedInTx: jest.fn(() => Promise.resolve({})),
  };
  const handler = new AnswerHumanRequestHandler(
    { $transaction: (run: (value: typeof tx) => unknown) => run(tx) } as never,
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
            currentAuditRequestId: auditRequestId,
            executionState: AGENT_EXECUTION_STATES.INTERRUPTED,
            leaseToken: null,
            leaseExpiresAt: null,
            ...runtimeOverride,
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
    coordinator as never,
    outbox as never,
    { writeInTx: () => Promise.resolve(undefined) } as never,
  );
  const input = (
    doesNotKnow: boolean,
    answerText?: string,
    expectedRequestRevision = 0,
  ) =>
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
        expectedRequestRevision,
        expectedCaseRevision: 3,
        idempotencyKey: randomUUID(),
        ...(doesNotKnow
          ? { doesNotKnow: true as const }
          : {
              doesNotKnow: false as const,
              answer:
                answerText ?? "The deployment is operated by Example Ltd.",
            }),
      },
      randomUUID(),
    );
  return {
    handler,
    input,
    tx,
    outbox,
    coordinator,
    request,
    unrelatedRequest,
    proposals,
  };
}

describe("shared human answers inside a selected audit", () => {
  it.each([
    "I do not know",
    "Tôi không biết",
    "Mã nguồn được công bố theo giấy phép MIT. Chúng tôi chưa xác nhận có bên đưa hệ thống vào sử dụng thực tế.",
  ])(
    "queues a checkpoint review for uncertain text without accepting a fact: %s",
    async (answer) => {
      const f = fixture();
      f.request.question = "Where are customer records hosted?";
      const result = await f.handler.execute(f.input(false, answer));
      expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN);
      expect(result.factId).toBeNull();
      expect(result.proposalStatus).toBe(
        HUMAN_FACT_PROPOSAL_STATUSES.pendingReview,
      );
      expect(f.proposals[0]).toMatchObject({
        rawAnswer: { answer },
        acceptedFactId: null,
        acceptedEvidenceId: null,
      });
      expect(result.resumed).toBe(true);
      expect(f.outbox.enqueue).toHaveBeenCalledTimes(1);
      // Assert that the review command is written in the answer transaction.
      expect(f.outbox.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotencyKey: expect.stringMatching(/^human-review:/),
        }),
        f.tx,
      );
    },
  );
  it("accepts a shared answer through its selected dependency and resumes without unrelated historical blockers", async () => {
    const f = fixture();
    const result = await f.handler.execute(f.input(false));
    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED);
    expect(result.proposalStatus).toBe(HUMAN_FACT_PROPOSAL_STATUSES.accepted);
    expect(f.proposals).toEqual([
      expect.objectContaining({
        proposalId: result.proposalId,
        status: HUMAN_FACT_PROPOSAL_STATUSES.accepted,
        guardFailure: null,
        acceptedEvidenceId: expect.any(String),
        acceptedFactId: result.factId,
      }),
    ]);
    expect(result.resumed).toBe(true);
    expect(f.tx.assessmentDecisionCoverage.updateMany).toHaveBeenCalledTimes(1);
    expect(f.tx.assessmentDecisionCoverage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ assessmentRuleId: "RULE-SELECTED" }),
      }),
    );
    expect(f.unrelatedRequest.status).toBe(
      HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
    );
    expect(f.coordinator.transitionVerifiedInTx).toHaveBeenCalledTimes(1);
    expect(f.outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it("schedules UNKNOWN review only for current selected dependencies and creates no accepted fact", async () => {
    const f = fixture();
    const result = await f.handler.execute(f.input(true));
    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN);
    expect(result.factId).toBeNull();
    expect(result.resumed).toBe(true);
    expect(f.tx.assessmentCase.update).not.toHaveBeenCalled();
    expect(f.tx.assessmentEvidence.create).not.toHaveBeenCalled();
    expect(f.tx.assessmentCaseFact.create).not.toHaveBeenCalled();
    expect(f.tx.assessmentFactNeed.updateMany).not.toHaveBeenCalled();
    expect(f.tx.assessmentHumanFactProposal.create).not.toHaveBeenCalled();
    expect(f.tx.assessmentDecisionCoverage.updateMany).not.toHaveBeenCalled();
    expect(f.coordinator.transitionVerifiedInTx).not.toHaveBeenCalled();
    expect(f.outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it("resolves a linked FactNeed to the accepted fact in the same transaction", async () => {
    const f = fixture();
    f.request.factNeedId = randomUUID();

    const result = await f.handler.execute(f.input(false));

    expect(result.factId).not.toBeNull();
    expect(f.tx.assessmentFactNeed.updateMany).toHaveBeenCalledWith({
      where: {
        factNeedId: f.request.factNeedId,
        assessmentId: f.request.assessmentId,
        status: AssessmentFactNeedStatus.OPEN,
      },
      data: {
        status: AssessmentFactNeedStatus.RESOLVED,
        resolvedFactId: result.factId,
        resolvedAt: expect.any(Date),
      },
    });
  });

  it("normalizes a typed FactNeed answer while preserving the raw answer", async () => {
    const f = fixture();
    f.request.factNeedId = randomUUID();
    f.request.factNeed = {
      valueKind: AssessmentFactNeedValueKind.BOOLEAN,
      allowedValues: [],
    };

    await f.handler.execute(f.input(false, "TRUE"));

    expect(f.tx.assessmentEvidence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({
            answer: "TRUE",
            normalizedAnswer: {
              kind: AssessmentFactNeedValueKind.BOOLEAN,
              value: true,
            },
          }),
        }),
      }),
    );
    expect(f.request.answers[0]).toMatchObject({
      answer: "TRUE",
      normalizedAnswer: {
        kind: AssessmentFactNeedValueKind.BOOLEAN,
        value: true,
      },
    });
  });

  it("rejects an invalid typed answer before creating evidence or advancing the case", async () => {
    const f = fixture();
    f.request.factNeedId = randomUUID();
    f.request.factNeed = {
      valueKind: AssessmentFactNeedValueKind.BOOLEAN,
      allowedValues: [],
    };

    await expect(
      f.handler.execute(f.input(false, "maybe")),
    ).rejects.toMatchObject({ status: 422 });

    expect(f.tx.assessmentCase.update).not.toHaveBeenCalled();
    expect(f.tx.assessmentEvidence.create).not.toHaveBeenCalled();
    expect(f.tx.assessmentFactNeed.updateMany).not.toHaveBeenCalled();
    expect(f.tx.assessmentHumanFactProposal.create).not.toHaveBeenCalled();
  });

  it("persists an ambiguous material answer as a pending non-authoritative proposal", async () => {
    const f = fixture();
    f.request.question =
      "Has any serious AI-system incident occurred during operation of the chatbot?";

    const result = await f.handler.execute(
      f.input(
        false,
        "No serious incident has occurred, but the incident status remains unknown.",
      ),
    );

    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN);
    expect(result.factId).toBeNull();
    expect(result.resumed).toBe(false);
    expect(result.proposalStatus).toBe(
      HUMAN_FACT_PROPOSAL_STATUSES.pendingReview,
    );
    expect(result.guardFailure).toBe(
      HUMAN_FACT_GUARD_FAILURES.AMBIGUOUS_HUMAN_ANSWER,
    );
    expect(f.tx.assessmentCase.update).not.toHaveBeenCalled();
    expect(f.tx.assessmentEvidence.create).not.toHaveBeenCalled();
    expect(f.tx.assessmentCaseFact.create).not.toHaveBeenCalled();
    expect(f.proposals).toEqual([
      expect.objectContaining({
        proposalId: result.proposalId,
        status: HUMAN_FACT_PROPOSAL_STATUSES.pendingReview,
        guardFailure: HUMAN_FACT_GUARD_FAILURES.AMBIGUOUS_HUMAN_ANSWER,
        acceptedEvidenceId: null,
        acceptedFactId: null,
      }),
    ]);
  });

  it("replays a pending proposal without duplicating it or accepting a fact", async () => {
    const f = fixture();
    f.request.question =
      "Has any serious AI-system incident occurred during operation of the chatbot?";
    const command = f.input(
      false,
      "No serious incident has occurred, but the incident status remains unknown.",
    );

    const first = await f.handler.execute(command);
    const replay = await f.handler.execute(command);

    expect(replay).toEqual({ ...first, resumed: false, replayed: true });
    expect(replay.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN);
    expect(replay.factId).toBeNull();
    expect(f.proposals).toHaveLength(1);
    expect(f.tx.assessmentEvidence.create).not.toHaveBeenCalled();
  });

  it("accepts a corrected answer at the next request revision without rewriting the pending proposal", async () => {
    const f = fixture();
    f.request.question =
      "Has any serious AI-system incident occurred during operation of the chatbot?";
    const pending = await f.handler.execute(
      f.input(
        false,
        "No serious incident has occurred, but the incident status remains unknown.",
      ),
    );

    const accepted = await f.handler.execute(
      f.input(
        false,
        "No serious incident has occurred since go-live.",
        pending.requestRevision,
      ),
    );

    expect(accepted.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED);
    expect(accepted.proposalStatus).toBe(HUMAN_FACT_PROPOSAL_STATUSES.accepted);
    expect(accepted.factId).not.toBeNull();
    expect(f.proposals).toHaveLength(2);
    expect(f.proposals[0]).toMatchObject({
      proposalId: pending.proposalId,
      status: HUMAN_FACT_PROPOSAL_STATUSES.pendingReview,
    });
    expect(f.proposals[1]).toMatchObject({
      proposalId: accepted.proposalId,
      status: HUMAN_FACT_PROPOSAL_STATUSES.accepted,
      acceptedFactId: accepted.factId,
    });
  });

  it("persists a conflicting material answer as a pending non-authoritative proposal", async () => {
    const f = fixture();
    const question =
      "Has any serious AI-system incident occurred during operation of the chatbot?";
    f.request.question = question;
    f.unrelatedRequest.question = question;
    f.unrelatedRequest.status = HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED;
    f.unrelatedRequest.answers = [
      {
        idempotencyKey: "prior-answer",
        requestDigest: "a".repeat(64),
        actorId: "customer-owner",
        answeredAt: "2026-11-15T10:00:00.000Z",
        caseRevision: 2,
        requestRevision: 1,
        doesNotKnow: false,
        answer: "Incident history remains unknown.",
        selectedChoice: null,
      },
    ];

    const result = await f.handler.execute(
      f.input(false, "No serious incident has occurred since go-live."),
    );

    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN);
    expect(result.proposalStatus).toBe(
      HUMAN_FACT_PROPOSAL_STATUSES.pendingReview,
    );
    expect(result.guardFailure).toBe(
      HUMAN_FACT_GUARD_FAILURES.CONTRADICTS_PRIOR_HUMAN_FACT,
    );
    expect(f.tx.assessmentCase.update).not.toHaveBeenCalled();
    expect(f.tx.assessmentEvidence.create).not.toHaveBeenCalled();
    expect(f.proposals[0]).toMatchObject({
      status: HUMAN_FACT_PROPOSAL_STATUSES.pendingReview,
      guardFailure: HUMAN_FACT_GUARD_FAILURES.CONTRADICTS_PRIOR_HUMAN_FACT,
      acceptedEvidenceId: null,
      acceptedFactId: null,
    });
  });

  it("does not treat an earlier pending proposal as an accepted conflicting fact", async () => {
    const f = fixture();
    const question =
      "Has any serious AI-system incident occurred during operation of the chatbot?";
    f.request.question = question;
    f.unrelatedRequest.question = question;
    f.unrelatedRequest.status = HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED;
    const prior = {
      requestDigest: "a".repeat(64),
      actorId: "customer-owner",
      answeredAt: "2026-11-15T10:00:00.000Z",
      doesNotKnow: false,
      selectedChoice: null,
    };
    f.unrelatedRequest.answers = [
      {
        ...prior,
        idempotencyKey: "pending-answer",
        caseRevision: 1,
        requestRevision: 1,
        answer: "Yes, a serious incident has occurred.",
        proposalStatus: HUMAN_FACT_PROPOSAL_STATUSES.pendingReview,
        proposalId: randomUUID(),
        guardFailure: HUMAN_FACT_GUARD_FAILURES.CONTRADICTS_PRIOR_HUMAN_FACT,
      },
      {
        ...prior,
        idempotencyKey: "accepted-answer",
        caseRevision: 2,
        requestRevision: 2,
        answer: "No serious incident has occurred.",
        proposalStatus: HUMAN_FACT_PROPOSAL_STATUSES.accepted,
        proposalId: randomUUID(),
      },
    ];
    const result = await f.handler.execute(
      f.input(false, "No serious incident has occurred."),
    );
    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED);
    expect(result.proposalStatus).toBe(HUMAN_FACT_PROPOSAL_STATUSES.accepted);
    expect(result.factId).not.toBeNull();
  });

  it("rejects a shared request whose dependencies are all outside the current audit", async () => {
    const f = fixture(["RULE-OTHER-AUDIT"]);
    await expect(f.handler.execute(f.input(false))).rejects.toMatchObject({
      status: 403,
    });
    expect(f.tx.assessmentHumanRequest.update).not.toHaveBeenCalled();
    expect(f.tx.assessmentCaseFact.create).not.toHaveBeenCalled();
    expect(f.outbox.enqueue).not.toHaveBeenCalled();
  });

  it("rejects a multi-select answer containing an unoffered value", async () => {
    const f = fixture();
    Object.assign(f.request, {
      controlType: HUMAN_RESOLUTION_CONTROL_TYPES.MULTI_SELECT,
      choices: [
        { value: "WEB", label: "Web" },
        { value: "MOBILE", label: "Mobile" },
      ],
    });
    await expect(
      f.handler.execute(f.input(false, "WEB, OTHER")),
    ).rejects.toMatchObject({
      status: 422,
    });
    expect(f.tx.assessmentCaseFact.create).not.toHaveBeenCalled();
  });

  it.each([
    [HUMAN_RESOLUTION_CONTROL_TYPES.BOOLEAN, "true"],
    [HUMAN_RESOLUTION_CONTROL_TYPES.BOOLEAN, "false"],
    [HUMAN_RESOLUTION_CONTROL_TYPES.MULTI_SELECT, "Web and email"],
  ])(
    "accepts an answer to a stored %s request without choices: %s",
    async (controlType, answer) => {
      const f = fixture();
      Object.assign(f.request, { controlType, choices: [] });
      const result = await f.handler.execute(f.input(false, answer));
      expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED);
    },
  );

  it("rejects a non-boolean answer to a boolean request without choices", async () => {
    const f = fixture();
    Object.assign(f.request, {
      controlType: HUMAN_RESOLUTION_CONTROL_TYPES.BOOLEAN,
      choices: [],
    });
    await expect(
      f.handler.execute(f.input(false, "maybe")),
    ).rejects.toMatchObject({ status: 422 });
    expect(f.tx.assessmentCaseFact.create).not.toHaveBeenCalled();
  });

  it("persists only the chosen multiple options as the customer fact", async () => {
    const f = fixture();
    Object.assign(f.request, {
      controlType: HUMAN_RESOLUTION_CONTROL_TYPES.MULTI_SELECT,
      choices: [
        { value: "WEB", label: "Web" },
        { value: "MOBILE", label: "Mobile" },
        { value: "EMAIL", label: "Email", recommended: true },
      ],
    });
    const result = await f.handler.execute(f.input(false, "WEB, MOBILE"));
    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED);
    expect(f.tx.assessmentEvidence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({ answer: "WEB, MOBILE" }),
        }),
      }),
    );
    expect(f.tx.assessmentCaseFact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          statement: expect.stringMatching(
            /^Customer answer: Web [(]WEB[)], Mobile [(]MOBILE[)]\n/,
          ),
        }),
      }),
    );
  });

  it("preserves typed choice value and canonical label in evidence payload and fact statement", async () => {
    const f = fixture();
    f.request.controlType = HUMAN_RESOLUTION_CONTROL_TYPES.SINGLE_SELECT;
    f.request.choices = [
      { value: "DEV_ONLY", label: "Development environment only" },
      { value: "PROD", label: "Production environment" },
    ];
    const result = await f.handler.execute(f.input(false, "DEV_ONLY"));

    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED);
    expect(f.tx.assessmentEvidence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({
            answer: "DEV_ONLY",
            selectedChoice: {
              value: "DEV_ONLY",
              label: "Development environment only",
            },
            controlType: HUMAN_RESOLUTION_CONTROL_TYPES.SINGLE_SELECT,
          }),
        }),
      }),
    );
    expect(f.tx.assessmentCaseFact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          statement: expect.stringContaining(
            "Customer answer: Development environment only (DEV_ONLY)",
          ),
        }),
      }),
    );
  });
});

describe("an answer to a wait whose Root execution died", () => {
  const orphan = {
    executionState: AGENT_EXECUTION_STATES.RUNNING,
    leaseToken: "dead-lease",
    leaseExpiresAt: new Date(Date.now() - 60_000),
  };
  it("accepts the answer and queues a new review under a key that is not the failed attempt's", async () => {
    const f = fixture(["RULE-SELECTED"], orphan);
    const result = await f.handler.execute(
      f.input(
        false,
        "Chúng tôi chưa xác nhận có bên đưa hệ thống vào sử dụng thực tế.",
      ),
    );
    expect(result.resumed).toBe(true);
    expect(f.outbox.enqueue).toHaveBeenCalledTimes(1);
    expect(f.outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(/^human-review:.+:recovered:1$/),
      }),
      f.tx,
    );
  });
  it("still rejects a run whose lease is live", async () => {
    const f = fixture(["RULE-SELECTED"], {
      ...orphan,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    await expect(f.handler.execute(f.input(false))).rejects.toMatchObject({
      response: expect.objectContaining({
        problem: expect.objectContaining({
          code: "ASSESSMENT_CHECKPOINT_INVALID",
        }),
      }),
    });
    expect(f.outbox.enqueue).not.toHaveBeenCalled();
  });

  it("accepts an answer when Root settled FAILED at the wait checkpoint while still WAITING_FOR_HUMAN", async () => {
    const f = fixture(["RULE-SELECTED"], {
      executionState: AGENT_EXECUTION_STATES.FAILED,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    const result = await f.handler.execute(
      f.input(false, "The system runs in Singapore region with TLS enabled."),
    );
    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED);
    expect(result.resumed).toBe(true);
    expect(f.coordinator.transitionVerifiedInTx).toHaveBeenCalledTimes(1);
    expect(f.outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(/^human-resume:.+:recovered:1$/),
      }),
      f.tx,
    );
  });

  it("accepts an answer when FAILED review advanced runtime.checkpointId past the original request checkpoint", async () => {
    const f = fixture(["RULE-SELECTED"], {
      executionState: AGENT_EXECUTION_STATES.FAILED,
      currentExecutionId: "failed-review-turn",
      checkpointId: "newer-failed-checkpoint",
      leaseToken: null,
      leaseExpiresAt: null,
    });
    (f.tx as Record<string, unknown>).assessmentRuntimeTurn = {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: "failed-review-turn",
          assessmentId: f.request.assessmentId,
          threadId: f.request.threadId,
          contextJson: {
            humanAnswerReview: {
              checkpointId: f.request.checkpointId,
              requests: [
                {
                  requestId: f.request.requestId,
                  requestRevision: f.request.requestRevision,
                },
              ],
            },
          },
        }),
      ),
    };
    const result = await f.handler.execute(
      f.input(false, "Confirmed operator is Example Holdings Pte Ltd."),
    );
    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED);
    expect(result.resumed).toBe(true);
    expect(f.outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(/^human-resume:.+:recovered:1$/),
      }),
      f.tx,
    );
  });

  it("accepts a factual answer when Root died before binding checkpointId on an orphaned WAITING_FOR_HUMAN request", async () => {
    const f = fixture(["RULE-SELECTED"], {
      executionState: AGENT_EXECUTION_STATES.RUNNING,
      checkpointId: null,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    f.request.checkpointId = null;
    const result = await f.handler.execute(
      f.input(false, "Audit logging is retained for 365 days."),
    );
    expect(result.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED);
    expect(result.resumed).toBe(true);
    expect(f.outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(
          /^human-resume:.+:unbound:recovered:1$/,
        ),
      }),
      f.tx,
    );
  });
});
