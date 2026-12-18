import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import {
  AGENT_EXECUTION_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  HUMAN_RESOLUTION_CONTROL_TYPES,
  RULE_AUDIT_STATUSES,
  type AnswerAssessmentHumanRequestResult,
  type OpenAssessmentHumanRequest,
  type OpenAssessmentHumanRequestResult,
} from "@lcsp/contracts/assessment-domain";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  httpRequest,
  problemCode,
  successBody,
} from "../../../../../../test/support/http.js";
import { incrementalReassessmentPostgresFixture } from "../../../../../../test/support/incremental-reassessment-postgres.js";
import { AppModule } from "../../../../../app.module.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import type { SignInSuccess } from "../../../../auth/application/contracts/auth/sign-in.contract.js";
import { hashSecretSync } from "../../../../auth/infrastructure/security/security.utils.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
const disposable =
  url.hostname === "127.0.0.1" &&
  url.username === "postgres" &&
  url.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  url.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/u.test(url.pathname);

(disposable ? describe : describe.skip)("HITL admission on PostgreSQL", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = testingModule.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => app?.close());

  it("opens one concurrent question and admits the other only after the owner resolves it", async () => {
    const { baseId: assessmentId, ownerId } =
      await incrementalReassessmentPostgresFixture(prisma);
    const password = "HitlConcurrencyFixture123!";
    const owner = await prisma.user.update({
      where: { id: ownerId },
      data: { passwordHash: hashSecretSync(password) },
    });
    const signIn = await httpRequest(app)
      .post("/auth/sign-in")
      .send({ email: owner.email, password })
      .expect(200);
    const token = successBody<SignInSuccess>(signIn).session_token;

    // Resume requires an in-progress audit on the same pinned selected scope.
    await prisma.assessmentRuleAuditRequest.updateMany({
      where: { assessmentId },
      data: { status: RULE_AUDIT_STATUSES.RUNNING, completedAt: null },
    });

    const startRoot = async () => {
      const leaseToken = randomUUID();
      await prisma.assessmentRuntime.update({
        where: { assessmentId },
        data: {
          executionState: AGENT_EXECUTION_STATES.RUNNING,
          currentExecutionId: randomUUID(),
          leaseToken,
          leaseExpiresAt: new Date(Date.now() + 60_000),
        },
      });
      return leaseToken;
    };

    const lease = await startRoot();
    const pins = await prisma.assessmentCase.findUniqueOrThrow({
      where: { assessmentId },
    });
    const coverage = await prisma.assessmentDecisionCoverage.findFirstOrThrow({
      where: { assessmentId },
    });
    const makeQuestion = (
      question: string,
      unresolvedFact: string,
    ): OpenAssessmentHumanRequest => ({
      assessmentRuleId: coverage.assessmentRuleId,
      criterionIds: ["C-1"],
      question,
      unresolvedFact,
      decisionImpact: ["Determines how the operating workflow is assigned."],
      resolutionAttempts: ["Inspected the pinned repository documentation."],
      controlType: HUMAN_RESOLUTION_CONTROL_TYPES.FREE_TEXT,
      choices: [],
      expectedCaseRevision: pins.caseRevision,
      idempotencyKey: randomUUID(),
    });
    const questions = [
      makeQuestion(
        "Who reviews the generated reports?",
        "The report reviewer.",
      ),
      makeQuestion(
        "Which team receives the exported records?",
        "The recipient of exported records.",
      ),
    ];
    const open = (body: OpenAssessmentHumanRequest, leaseToken: string) =>
      httpRequest(app)
        .post(`/internal/assessment-runtime/${assessmentId}/human-requests`)
        .set("x-worker-api-key", process.env.WORKER_API_KEY!)
        .set("x-assessment-lease", leaseToken)
        .send(body);

    const responses = await prisma.$transaction(
      async (tx) => {
        // Hold the same assessment row the API locks on entry. Release it only
        // after PostgreSQL reports both HTTP transactions queued behind it.
        await tx.$queryRaw`SELECT 1 FROM "Assessment" WHERE id = ${assessmentId} FOR UPDATE`;
        const pending = Promise.all(
          questions.map((question) => open(question, lease)),
        );
        let waiting: number;
        const deadline = Date.now() + 4_000;
        do {
          // Refresh the statistics snapshot so newly connected API sessions are visible.
          await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
          const [locks] = await tx.$queryRaw<Array<{ waiting: number }>>`
          WITH RECURSIVE blocked(pid) AS (
            SELECT pg_backend_pid()
            UNION
            SELECT activity.pid
            FROM pg_stat_activity AS activity
            JOIN blocked ON blocked.pid = ANY(pg_blocking_pids(activity.pid))
            WHERE activity.datname = current_database()
          )
          SELECT (count(*) - 1)::int AS waiting FROM blocked
        `;
          waiting = locks?.waiting ?? 0;
          if (waiting < 2) await delay(20);
        } while (waiting < 2 && Date.now() < deadline);
        return { pending, waiting };
      },
      { timeout: 10_000 },
    );

    const opened = await responses.pending;
    expect(responses.waiting).toBe(2);
    expect(opened.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    const winner = opened.findIndex((response) => response.status === 200);
    const loser = winner === 0 ? 1 : 0;
    expect(problemCode(opened[loser])).toBe(
      ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
    );
    const first = successBody<OpenAssessmentHumanRequestResult>(opened[winner]);
    const persisted = () =>
      prisma.assessmentHumanRequest.findMany({ where: { assessmentId } });
    expect(await persisted()).toMatchObject([
      {
        requestId: first.requestId,
        status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
      },
    ]);
    expect(problemCode(await open(questions[loser], lease).expect(409))).toBe(
      ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
    );

    // Represent the worker's checkpoint hand-off; the customer HTTP endpoint,
    // rather than fixture SQL, must resolve the request and advance the case.
    const checkpointId = randomUUID();
    await prisma.$transaction([
      prisma.assessmentRuntime.update({
        where: { assessmentId },
        data: {
          checkpointId,
          executionState: AGENT_EXECUTION_STATES.INTERRUPTED,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      }),
      prisma.assessmentHumanRequest.update({
        where: { requestId: first.requestId },
        data: { checkpointId },
      }),
    ]);
    const answer = await httpRequest(app)
      .post(
        `/assessments/${assessmentId}/human-requests/${first.requestId}/answers`,
      )
      .set("Authorization", `Bearer ${token}`)
      .send({
        expectedCaseRevision: first.caseRevision,
        expectedRequestRevision: first.requestRevision,
        idempotencyKey: randomUUID(),
        doesNotKnow: false,
        answer:
          winner === 0
            ? "The quality assurance team."
            : "The records operations team.",
      })
      .expect(200);
    const resolved = successBody<AnswerAssessmentHumanRequestResult>(answer);
    expect(resolved).toMatchObject({
      status: HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
      resumed: true,
    });
    expect(resolved.caseRevision).toBe(first.caseRevision + 1);
    expect(await persisted()).toMatchObject([
      {
        requestId: first.requestId,
        status: HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
      },
    ]);

    const next = await open(
      { ...questions[loser], expectedCaseRevision: resolved.caseRevision },
      await startRoot(),
    ).expect(200);
    const second = successBody<OpenAssessmentHumanRequestResult>(next);
    expect(second.requestId).not.toBe(first.requestId);
    const rows = await persisted();
    expect(rows).toHaveLength(2);
    expect(
      rows.filter(
        (row) => row.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
      ),
    ).toMatchObject([
      { requestId: second.requestId, caseRevision: resolved.caseRevision },
    ]);
  }, 30_000);
});
