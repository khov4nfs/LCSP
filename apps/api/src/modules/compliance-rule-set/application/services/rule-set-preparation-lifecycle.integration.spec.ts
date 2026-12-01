import { fixtureSourceAuthority } from "../../../../../test/support/fixture-source-authority.js";
import { pinFixtureRequest } from "../../../../../test/support/pin-legal-graph-fixture.js";
import { ensureMigratedSchema } from "../../../../../test/support/auth-workspace-test-helpers.js";
import { randomUUID } from "node:crypto";
import { AUTH_ACCOUNT_STATUSES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "@jest/globals";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  PrismaClient,
  AssessmentEvidenceType,
  LegalSourceLifecycleStatus,
  RuleDecisionApplicability,
  RuleDecisionComplianceOutcome,
  RepositoryScanTriggerSource,
  DecisionResolutionState,
} from "@prisma/client";
import {
  AGENT_EXECUTION_STATES,
  ARTIFACT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  COMPLIANCE_RULE_SET_EVENT_TYPES,
  RULE_SET_PREPARATION_REFUSAL_REASONS,
  RULE_SET_PREPARATION_SYSTEM_ACTOR,
  PREPARATION_EXECUTION_CONTRACTS,
  ruleSetPreparationIdempotencyKey,
  sourceReviewOperationSchema,
} from "@lcsp/contracts/compliance-rule-set";
import { LEGAL_DOCUMENT_GRAPH } from "@lcsp/contracts/legal-source";

import {
  legalSourceFactory,
  validPacket,
} from "../../../../../test/support/compliance-rule-set-fixtures.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import type { RabbitMqClient } from "../../../../platform/outbox/rabbitmq.client.js";
import { AssessmentRuntimePreparation } from "../../../assessment/application/services/assessment-runtime-preparation.service.js";
import { AssessmentEvidenceInvalidation } from "../../../assessment/application/services/assessment-evidence-invalidation.service.js";
import { ClaimRuleSetPreparationCommand } from "../commands/claim-rule-set-preparation/claim-rule-set-preparation.command.js";
import { ClaimRuleSetPreparationHandler } from "../commands/claim-rule-set-preparation/claim-rule-set-preparation.handler.js";
import { FailRuleSetPreparationCommand } from "../commands/fail-rule-set-preparation/fail-rule-set-preparation.command.js";
import { FailRuleSetPreparationHandler } from "../commands/fail-rule-set-preparation/fail-rule-set-preparation.handler.js";
import { RetryRuleSetPreparationCommand } from "../commands/retry-rule-set-preparation/retry-rule-set-preparation.command.js";
import { RetryRuleSetPreparationHandler } from "../commands/retry-rule-set-preparation/retry-rule-set-preparation.handler.js";
import { StartRuleSetPreparationCommand } from "../commands/start-rule-set-preparation/start-rule-set-preparation.command.js";
import { StartRuleSetPreparationHandler } from "../commands/start-rule-set-preparation/start-rule-set-preparation.handler.js";
import { SubmitComplianceRuleSetCommand } from "../commands/submit-compliance-rule-set/submit-compliance-rule-set.command.js";
import { SubmitComplianceRuleSetHandler } from "../commands/submit-compliance-rule-set/submit-compliance-rule-set.handler.js";
import { ComplianceRuleSetActivation } from "../../infrastructure/persistence/compliance-rule-set-activation.service.js";
import { ComplianceRuleSetHistoryLoader } from "../../infrastructure/persistence/compliance-rule-set-history.loader.js";
import { LegalSourceSnapshotLoader } from "../../infrastructure/persistence/legal-source-snapshot.service.js";
import { seedReferenceDependencies } from "../../../../../test/support/seed-reference-dependencies.js";
import { SourceReviewHandler } from "../commands/source-review/source-review.handler.js";
import { SourceReviewCommand } from "../commands/source-review/source-review.command.js";
import { LegalSourceActivatedConsumer } from "../../infrastructure/messaging/legal-source-activated.consumer.js";

/**
 * Real PostgreSQL proof of the shared Compliance Rule Set lifecycle:
 * Legal Source Version -> explicit historical Preparation fixture -> shared immutable rule set that many
 * assessments pin. Rows are namespaced per run; the immutable tables are never cleaned.
 */
const databaseUrl = process.env.DATABASE_URL ?? "";
const loopback = /@(127\.0\.0\.1|localhost)[:/]/u.test(databaseUrl);
const describeDatabase = databaseUrl && loopback ? describe : describe.skip;
const RUN = randomUUID().slice(0, 8);

describeDatabase(
  "Rule Set Preparation lifecycle PostgreSQL integration",
  () => {
    let prisma: PrismaClient;
    let createLegalSource: ReturnType<typeof legalSourceFactory>;
    let start: StartRuleSetPreparationHandler;
    let retry: RetryRuleSetPreparationHandler;
    let claim: ClaimRuleSetPreparationHandler;
    let fail: FailRuleSetPreparationHandler;
    let submit: SubmitComplianceRuleSetHandler;
    let history: ComplianceRuleSetHistoryLoader;
    let consumer: LegalSourceActivatedConsumer;
    let startCommands = 0;

    // Graph materialization needs the migration's deferrable parent FK.
    beforeAll(ensureMigratedSchema, 180_000);
    beforeAll(async () => {
      prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
      await prisma.$connect();
      createLegalSource = legalSourceFactory(prisma, RUN);
      const service = prisma as unknown as PrismaService;
      const outbox = new OutboxRepository(service);
      start = new StartRuleSetPreparationHandler(
        service,
        outbox,
        fixtureSourceAuthority,
      );
      claim = new ClaimRuleSetPreparationHandler(
        service,
        new LegalDocumentGraphService(service),
        fixtureSourceAuthority,
      );
      fail = new FailRuleSetPreparationHandler(service);
      submit = new SubmitComplianceRuleSetHandler(
        service,
        new LegalSourceSnapshotLoader(
          service,
          new LegalDocumentGraphService(service),
        ),
        new ComplianceRuleSetActivation(
          outbox,
          new AuditWriterService(service),
          fixtureSourceAuthority,
        ),
      );
      history = new ComplianceRuleSetHistoryLoader(service);
      // The CommandBus only ever delivers the commands this module owns.
      const commandBus = {
        execute: (command: unknown) => {
          if (command instanceof StartRuleSetPreparationCommand) {
            startCommands += 1;
            return start.execute(command);
          }
          throw new Error("unexpected command");
        },
      };
      retry = new RetryRuleSetPreparationHandler(service, commandBus as never);
      consumer = new LegalSourceActivatedConsumer({} as RabbitMqClient);
    }, 30_000);

    afterAll(async () => {
      await prisma.legalSourceVersion.updateMany({
        where: { version: { startsWith: `legalSource-${RUN}-` } },
        data: { status: "SUPERSEDED" },
      });
      await prisma.$disconnect();
    });

    beforeEach(async () => {
      startCommands = 0;
      await prisma.legalSourceVersion.updateMany({
        where: { version: { startsWith: `legalSource-${RUN}-` } },
        data: { status: "SUPERSEDED" },
      });
    });

    const activation = (legalSourceVersionId: string) => ({
      legalSourceVersionId,
      correlationId: randomUUID(),
    });
    const makeEligibleSource = async (source: { id: string }) => {
      const index = await prisma.legalRetrievalIndex.findFirstOrThrow({
        where: { legalSourceVersionId: source.id },
      });
      const integrityManifestRef = `integrity:${source.id}`;
      await prisma.legalSourceVersion.update({
        where: { id: source.id },
        data: { integrityManifestRef },
      });
      await prisma.legalSourceActivationRecord.create({
        data: {
          legalSourceVersionId: source.id,
          activatedBy: "isolated-test-activation",
          status: LegalSourceLifecycleStatus.ACTIVE,
          integrityManifestRef,
          retrievalValidationRef: index.validationManifestRef,
          scopeDescription: "isolated canonical activation proof",
        },
      });
    };
    const runsOf = (legalSourceVersionId: string) =>
      prisma.ruleSetPreparationRun.findMany({
        where: { legalSourceVersionId },
        orderBy: { createdAt: "asc" },
      });
    const commandsFor = (legalSourceVersionId: string) =>
      prisma.outboxMessage.count({
        where: {
          aggregateId: legalSourceVersionId,
          eventType: COMPLIANCE_RULE_SET_EVENT_TYPES.preparationRequested,
        },
      });
    const claimRun = (preparationRunId: string) =>
      claim.execute(
        new ClaimRuleSetPreparationCommand(
          {
            preparationRunId,
            supportedExecutionContracts: Object.values(
              PREPARATION_EXECUTION_CONTRACTS,
            ),
          },
          randomUUID(),
        ),
      );
    const failRun = (preparationRunId: string) =>
      fail.execute(
        new FailRuleSetPreparationCommand(
          { preparationRunId, reason: "NO_SUBMISSION" },
          randomUUID(),
        ),
      );
    const submitPacket = async (
      preparationRunId: string,
      packet = validPacket(),
    ) =>
      submit.execute(
        new SubmitComplianceRuleSetCommand(
          await pinFixtureRequest(prisma, {
            preparationRunId,
            idempotencyKey: `submit-${randomUUID()}`,
            packet,
          }),
          "test-worker",
          randomUUID(),
        ),
      );
    const retryRun = (preparationRunId: string, operator = "admin-1") =>
      retry.execute(
        new RetryRuleSetPreparationCommand(
          preparationRunId,
          operator,
          randomUUID(),
        ),
      );
    // Historical source-wide fixtures explicitly start their own legacy runs; activation itself must never dispatch preparation.
    const startHistoricalFixture = (sourceId: string) =>
      start.execute(
        new StartRuleSetPreparationCommand(
          {
            legalSourceVersionId: sourceId,
            idempotencyKey: ruleSetPreparationIdempotencyKey(sourceId),
          },
          RULE_SET_PREPARATION_SYSTEM_ACTOR,
          randomUUID(),
        ),
      );
    const activate = async (changed = false) => {
      const source = await createLegalSource(changed);
      await startHistoricalFixture(source.id);
      const [run] = await runsOf(source.id);
      await claimRun(run.id);
      const result = await submitPacket(run.id);
      return { source, run: run, result };
    };
    async function expectRefusal(
      promise: Promise<unknown>,
      code: string,
      reason?: string,
    ) {
      const error = (await promise.then(
        () => null,
        (e: unknown) => e,
      )) as {
        getResponse(): {
          problem: { code: string; meta?: { reason?: string } };
        };
      } | null;
      expect(error).not.toBeNull();
      const { problem } = error!.getResponse();
      expect(problem.code).toBe(code);
      if (reason) expect(problem.meta?.reason).toBe(reason);
    }

    it("a Legal Source activation exposes readiness without implicit preparation", async () => {
      const source = await createLegalSource();
      await consumer.handle(activation(source.id));
      expect(await runsOf(source.id)).toHaveLength(0);
      expect(await commandsFor(source.id)).toBe(0);
    });

    it("replayed activation never creates runs or paid commands", async () => {
      const source = await createLegalSource();
      for (let delivery = 0; delivery < 3; delivery += 1)
        await consumer.handle(activation(source.id));
      expect(await runsOf(source.id)).toHaveLength(0);
      expect(await commandsFor(source.id)).toBe(0);
    });

    it("concurrent activations never implicitly prepare the source", async () => {
      const source = await createLegalSource();
      await Promise.all(
        Array.from({ length: 8 }, () => consumer.handle(activation(source.id))),
      );
      expect(await runsOf(source.id)).toHaveLength(0);
      expect(await commandsFor(source.id)).toBe(0);
    });

    it("never prepares a superseded, unknown or malformed source and never retries the poison event", async () => {
      const superseded = await createLegalSource(false, "SUPERSEDED");
      const before = startCommands;
      await consumer.handle(activation(superseded.id));
      await consumer.handle(activation(randomUUID()));
      await consumer.handle({ legalSourceVersionId: "not-a-uuid" });
      await consumer.handle({});
      expect(await runsOf(superseded.id)).toHaveLength(0);
      expect(await commandsFor(superseded.id)).toBe(0);
      // Source notifications have no preparation command authority.
      expect(startCommands - before).toBe(0);
    });

    it.each([
      [AUTH_USER_ROLES.admin, true],
      [AUTH_USER_ROLES.customer, false],
      [AUTH_USER_ROLES.admin, false],
    ] as const)(
      "derives metering from the persisted preparation requester: %s (exempt=%s)",
      async (role, adminMetered) => {
        const requester = await prisma.user.create({
          data: {
            id: randomUUID(),
            email: `${randomUUID()}@example.test`,
            role,
            accessStatus:
              role === AUTH_USER_ROLES.admin && !adminMetered
                ? AUTH_ACCOUNT_STATUSES.suspended
                : AUTH_ACCOUNT_STATUSES.active,
            passwordHash: "unused",
            emailVerified: true,
            failedLoginCount: 0,
          },
        });
        const source = await createLegalSource();
        await startHistoricalFixture(source.id);
        const [run] = await runsOf(source.id);
        await prisma.ruleSetPreparationRun.update({
          where: { id: run.id },
          data: { requestedBy: requester.id },
        });
        await expect(claimRun(run.id)).resolves.toMatchObject({
          executionState: "RUNNING",
          adminMetered,
        });
      },
    );

    it("a duplicated preparation command cannot claim a run twice, so one run never bills two models", async () => {
      const source = await createLegalSource();
      await startHistoricalFixture(source.id);
      const [run] = await runsOf(source.id);

      await expect(claimRun(run.id)).resolves.toMatchObject({
        executionState: "RUNNING",
        adminMetered: false,
      });
      await expectRefusal(
        claimRun(run.id),
        COMPLIANCE_RULE_SET_ERROR_CODES.preparationRunConflict,
      );
      const claims = await Promise.allSettled([
        claimRun(run.id),
        claimRun(run.id),
      ]);
      expect(claims.every((result) => result.status === "rejected")).toBe(true);

      // Only a lease that expired without a result (a crashed worker) can be taken over.
      await prisma.ruleSetPreparationRun.update({
        where: { id: run.id },
        data: { startedAt: new Date(Date.now() - 3_600_000) },
      });
      await expect(claimRun(run.id)).resolves.toMatchObject({
        executionState: "RUNNING",
      });
    });

    it("a run taken over after a parser revision bump keeps reading the graph its frontier pinned", async () => {
      // The retained 94773fa8 run pinned a legal-structure-v1 materialization; the parser is now newer.
      const seed = await seedReferenceDependencies(prisma, 2, [], true);
      const pinned = seed.documentGraph.materializationId;
      expect(seed.documentGraph.parserRevision).not.toBe(
        LEGAL_DOCUMENT_GRAPH.parserRevision,
      );
      await prisma.ruleSetPreparationRun.update({
        where: { id: seed.preparationRunId },
        data: { startedAt: new Date(Date.now() - 3_600_000) },
      });
      const bundle = await claimRun(seed.preparationRunId);
      expect(bundle.documentGraph).toMatchObject({
        materializationId: pinned,
        parserRevision: seed.documentGraph.parserRevision,
      });
      const service = prisma as unknown as PrismaService;
      const graphs = new LegalDocumentGraphService(service);
      const run = await prisma.ruleSetPreparationRun.findUniqueOrThrow({
        where: { id: seed.preparationRunId },
      });
      const { snapshot } = await new LegalSourceSnapshotLoader(
        service,
        graphs,
      ).load(run, {
        legalRequirements: [],
        assessmentRules: [],
        contextRelations: [],
      });
      expect(snapshot.documentGraph?.materializationId).toBe(pinned);
      expect(
        (await graphs.export(run.legalSourceVersionId))?.materializationId,
      ).not.toBe(pinned);
      // A reopened inventory revision starts its frontier on the same pinned graph.
      await prisma.ruleSetPreparationRun.update({
        where: { id: run.id },
        data: { claimInventoryRevision: 2 },
      });
      const next = await new SourceReviewHandler(service, graphs).execute(
        new SourceReviewCommand(
          sourceReviewOperationSchema.parse({
            preparationRunId: run.id,
            inventoryRevision: 2,
            action: "INIT",
            operationId: randomUUID(),
          }),
          "pinned-graph-probe",
        ),
      );
      expect(next).toMatchObject({ outcome: "PASSED", sourceRevision: pinned });
    });

    it("a successful preparation becomes the shared ACTIVE rule set and supersedes the previous one", async () => {
      const first = await activate();
      expect(first.result.lifecycleState).toBe(
        ARTIFACT_LIFECYCLE_STATES.ACTIVE,
      );
      const second = await activate(true);
      expect(second.result.lifecycleState).toBe(
        ARTIFACT_LIFECYCLE_STATES.ACTIVE,
      );

      const rows = await prisma.complianceRuleSetVersion.findMany({
        where: {
          id: {
            in: [first.result.ruleSetVersionId, second.result.ruleSetVersionId],
          },
        },
      });
      const state = (id: string) =>
        rows.find((row) => row.id === id)?.lifecycleState;
      expect(state(first.result.ruleSetVersionId)).toBe(
        ARTIFACT_LIFECYCLE_STATES.SUPERSEDED,
      );
      expect(state(second.result.ruleSetVersionId)).toBe(
        ARTIFACT_LIFECYCLE_STATES.ACTIVE,
      );
      expect(second.result.previousActiveRuleSetVersionId).toBe(
        first.result.ruleSetVersionId,
      );
      expect(
        await prisma.complianceRuleSetVersion.count({
          where: { lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE },
        }),
      ).toBe(1);
    });

    it("a failed preparation never replaces the current ACTIVE rule set", async () => {
      const current = await activate();
      const source = await createLegalSource(true);
      await startHistoricalFixture(source.id);
      const [run] = await runsOf(source.id);
      await claimRun(run.id);
      await failRun(run.id);

      // A submission that fails mechanical validation is recorded INVALID, never authoritative.
      const invalidSource = await createLegalSource(true);
      await startHistoricalFixture(invalidSource.id);
      const [invalidRun] = await runsOf(invalidSource.id);
      await claimRun(invalidRun.id);
      const broken = validPacket();
      broken.assessmentRules[0].legalRequirementIds.push("LR-MISSING");
      const invalid = await submitPacket(invalidRun.id, broken);
      expect(invalid.lifecycleState).toBe(ARTIFACT_LIFECYCLE_STATES.INVALID);

      const active = await prisma.complianceRuleSetVersion.findMany({
        where: { lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE },
      });
      expect(active.map((row) => row.id)).toEqual([
        current.result.ruleSetVersionId,
      ]);
      expect(
        (
          await prisma.ruleSetPreparationRun.findUniqueOrThrow({
            where: { id: run.id },
          })
        ).executionState,
      ).toBe("FAILED");
    });

    it("an operator can retry only the latest failed run and can continue beyond ten attempts", async () => {
      const source = await createLegalSource();
      await makeEligibleSource(source);
      await startHistoricalFixture(source.id);
      const [first] = await runsOf(source.id);

      await expectRefusal(
        retryRun(first.id),
        COMPLIANCE_RULE_SET_ERROR_CODES.preparationNotAllowed,
        RULE_SET_PREPARATION_REFUSAL_REASONS.RUN_NOT_FAILED,
      );
      await claimRun(first.id);
      await failRun(first.id);

      // Two operators racing on the same failed run receive one new attempt.
      const [a, b] = await Promise.all([
        retryRun(first.id),
        retryRun(first.id),
      ]);
      expect(a.preparationRunId).toBe(b.preparationRunId);
      const attempts = await runsOf(source.id);
      expect(attempts).toHaveLength(2);
      expect(attempts[1]).toMatchObject({
        requestedBy: "admin-1",
        idempotencyKey: ruleSetPreparationIdempotencyKey(source.id, 2),
      });

      // A duplicate request reuses the active attempt instead of creating another one.
      expect(await retryRun(first.id)).toMatchObject({
        preparationRunId: attempts[1].id,
      });

      for (let attempt = 3; attempt <= 10; attempt += 1) {
        const latest = (await runsOf(source.id)).at(-1)!;
        await claimRun(latest.id);
        await failRun(latest.id);
        if (attempt === 3) {
          await expectRefusal(
            retryRun(first.id),
            COMPLIANCE_RULE_SET_ERROR_CODES.preparationNotAllowed,
            RULE_SET_PREPARATION_REFUSAL_REASONS.RUN_NOT_LATEST_ATTEMPT,
          );
        }
        await retryRun(latest.id);
        if (attempt === 3) {
          await expectRefusal(
            retryRun(first.id),
            COMPLIANCE_RULE_SET_ERROR_CODES.preparationNotAllowed,
            RULE_SET_PREPARATION_REFUSAL_REASONS.RUN_NOT_LATEST_ATTEMPT,
          );
        }
      }
      const last = (await runsOf(source.id)).at(-1)!;
      expect(await runsOf(source.id)).toHaveLength(10);
      expect(last.idempotencyKey).toBe(
        ruleSetPreparationIdempotencyKey(source.id, 10),
      );
      await claimRun(last.id);
      await failRun(last.id);
      const attemptEleven = await retryRun(last.id);
      await expect(
        prisma.ruleSetPreparationRun.findUniqueOrThrow({
          where: { id: attemptEleven.preparationRunId },
        }),
      ).resolves.toMatchObject({
        idempotencyKey: ruleSetPreparationIdempotencyKey(source.id, 11),
      });
      expect(await runsOf(source.id)).toHaveLength(11);
      expect(await commandsFor(source.id)).toBe(11);
    });

    it("refuses to retry a run whose Legal Source Version is no longer the ACTIVE one", async () => {
      const source = await createLegalSource();
      await startHistoricalFixture(source.id);
      const [run] = await runsOf(source.id);
      await claimRun(run.id);
      await failRun(run.id);
      await prisma.legalSourceVersion.update({
        where: { id: source.id },
        data: { status: "SUPERSEDED" },
      });
      await expectRefusal(
        retryRun(run.id),
        COMPLIANCE_RULE_SET_ERROR_CODES.preparationNotAllowed,
        RULE_SET_PREPARATION_REFUSAL_REASONS.SOURCE_VERSION_NOT_ACTIVE,
      );
    });

    it("a failed replacement stays retryable while the previous rule set is ACTIVE, which it leaves untouched", async () => {
      const source = await createLegalSource();
      await makeEligibleSource(source);
      await startHistoricalFixture(source.id);
      const [first] = await runsOf(source.id);
      await claimRun(first.id);
      await submitPacket(first.id);

      const second = await start.execute(
        new StartRuleSetPreparationCommand(
          {
            legalSourceVersionId: source.id,
            idempotencyKey: ruleSetPreparationIdempotencyKey(source.id, 2),
          },
          "test-admin",
          randomUUID(),
        ),
      );
      await claimRun(second.preparationRunId);
      await failRun(second.preparationRunId);

      const view = await history.load();
      expect(
        view.preparations.find(
          (run) => run.preparationRunId === second.preparationRunId,
        )?.retryable,
      ).toBe(true);
      expect(view.preparation.canReplace).toBe(true);
      const retried = await retryRun(second.preparationRunId);
      expect(retried.preparationRunId).not.toBe(second.preparationRunId);
      expect(retried.executionState).toBe(AGENT_EXECUTION_STATES.QUEUED);
      // The ACTIVE rule set was never touched by the failed or the retried replacement.
      expect(
        (
          await prisma.complianceRuleSetVersion.findFirstOrThrow({
            where: {
              legalSourceVersionId: source.id,
              lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE,
            },
          })
        ).preparationRunId,
      ).toBe(first.id);
    });

    it("the operations history exposes version, counts, digest, failures and retryability", async () => {
      const source = await createLegalSource();
      await makeEligibleSource(source);
      await startHistoricalFixture(source.id);
      const [run] = await runsOf(source.id);
      await claimRun(run.id);
      await failRun(run.id);

      const view = await history.load();
      const row = view.preparations.find(
        (item) => item.preparationRunId === run.id,
      );
      expect(row).toMatchObject({
        executionState: "FAILED",
        failureReason: "NO_SUBMISSION",
        attempt: 1,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        retryable: true,
      });
      const ruleSets = view.ruleSets;
      expect(ruleSets.length).toBeGreaterThan(0);
      for (const ruleSet of ruleSets) {
        expect(ruleSet.ruleSetDigest).toMatch(/^[a-f0-9]{64}$/u);
        expect(ruleSet.legalSourceVersion).toMatch(/^legalSource-/u);
      }
    });

    describe("many assessments share one immutable rule set version", () => {
      const owner = `rule-set-owner-${RUN}`;
      const preparation = new AssessmentRuntimePreparation(
        null as never,
        null as never,
        fixtureSourceAuthority,
      );

      // Each test can run independently, including the case without an active catalog.
      beforeAll(async () => {
        await prisma.user.create({
          data: {
            id: owner,
            email: `${owner}@example.invalid`,
            passwordHash: "x",
            emailVerified: true,
            failedLoginCount: 0,
          },
        });
      });

      async function createAssessment() {
        const id = randomUUID();
        await prisma.$transaction(async (tx) => {
          await tx.assessment.create({
            data: { id, ownerId: owner, name: id },
          });
          await preparation.createCaseInTx(tx, id);
        });
        return id;
      }
      const pinOf = async (assessmentId: string) =>
        (
          await prisma.assessmentCase.findUniqueOrThrow({
            where: { assessmentId },
          })
        ).ruleSetVersionId;
      const runCount = () => prisma.ruleSetPreparationRun.count();

      it("assessments A, B and C pin the same version and trigger no preparation", async () => {
        const shared = await activate();
        const before = await runCount();

        const [a, b, c] = [
          await createAssessment(),
          await createAssessment(),
          await createAssessment(),
        ];

        expect(await pinOf(a)).toBe(shared.result.ruleSetVersionId);
        expect(await pinOf(b)).toBe(shared.result.ruleSetVersionId);
        expect(await pinOf(c)).toBe(shared.result.ruleSetVersionId);
        expect(await runCount()).toBe(before);
      });

      it("a later ACTIVE version never retargets an existing assessment; new assessments pin the new one", async () => {
        const v1 = await activate();
        const a = await createAssessment();
        const v2 = await activate(true);
        const b = await createAssessment();

        expect(v2.result.ruleSetVersionId).not.toBe(v1.result.ruleSetVersionId);
        expect(await pinOf(a)).toBe(v1.result.ruleSetVersionId);
        expect(await pinOf(b)).toBe(v2.result.ruleSetVersionId);
        expect(
          (
            await prisma.complianceRuleSetVersion.findUniqueOrThrow({
              where: { id: v1.result.ruleSetVersionId },
            })
          ).lifecycleState,
        ).toBe(ARTIFACT_LIFECYCLE_STATES.SUPERSEDED);
      });

      it("invalidating evidence maps the historical SQL rule column back to the assessment rule", async () => {
        const shared = await activate();
        const assessmentId = await createAssessment();
        const evidenceId = randomUUID();
        const decisionId = randomUUID();
        const commit = "a".repeat(40);
        await prisma.$transaction(async (tx) => {
          const connectionId = randomUUID();
          const snapshotId = randomUUID();
          const jobId = randomUUID();
          await tx.repositoryConnection.create({
            data: {
              id: connectionId,
              assessmentId,
              userId: owner,
              installationId: connectionId,
              repositoryId: connectionId,
              repositoryName: "fixture",
              repositoryFullName: "fixture/repo",
              defaultBranch: "main",
              permissions: {},
            },
          });
          await tx.repositorySnapshot.create({
            data: {
              id: snapshotId,
              assessmentId,
              connectionId,
              repositoryId: connectionId,
              repositoryFullName: "fixture/repo",
              commitSha: commit,
              providerMetadata: {},
              actorId: owner,
            },
          });
          await tx.repositoryScanJob.create({
            data: {
              id: jobId,
              assessmentId,
              snapshotId,
              idempotencyKey: jobId,
              triggerSource: RepositoryScanTriggerSource.MANUAL,
              correlationId: jobId,
            },
          });
          await tx.assessmentCase.update({
            where: { assessmentId },
            data: {
              repositoryCommit: commit,
              repositorySnapshotId: snapshotId,
              repositoryScanJobId: jobId,
            },
          });
          await tx.assessmentEvidence.create({
            data: {
              evidenceId,
              assessmentId,
              type: AssessmentEvidenceType.REPOSITORY_SOURCE,
              repositoryCommit: commit,
              contentSha256: `sha256:${"a".repeat(64)}`,
              payload: {},
            },
          });
          const rule = await tx.assessmentRule.findFirstOrThrow({
            where: { ruleSetVersionId: shared.result.ruleSetVersionId },
          });
          await tx.assessmentDecisionCoverage.create({
            data: {
              assessmentId,
              assessmentRuleId: rule.assessmentRuleId,
              ruleSetVersionId: shared.result.ruleSetVersionId,
              assessmentRuleVersion: rule.assessmentRuleVersion,
            },
          });
          await tx.assessmentRuleDecision.create({
            data: {
              decisionId,
              assessmentId,
              ruleSetVersionId: shared.result.ruleSetVersionId,
              assessmentRuleId: rule.assessmentRuleId,
              assessmentRuleVersion: rule.assessmentRuleVersion,
              scopeId: "ASSESSMENT",
              decisionRevision: 1,
              applicability: RuleDecisionApplicability.APPLICABLE,
              compliance: RuleDecisionComplianceOutcome.COMPLIANT,
              repositoryCommit: commit,
              caseRevision: 0,
              idempotencyKey: decisionId,
              requestDigest: "b".repeat(64),
              decision: { references: [{ evidenceId }] },
            },
          });
          await tx.assessmentDecisionCoverage.update({
            where: {
              assessmentId_assessmentRuleId: {
                assessmentId,
                assessmentRuleId: rule.assessmentRuleId,
              },
            },
            data: {
              resolutionState: DecisionResolutionState.INVESTIGATING,
              currentDecisionId: decisionId,
            },
          });
          const result =
            await new AssessmentEvidenceInvalidation().invalidateEvidenceInTx(
              tx,
              {
                assessmentId,
                evidenceId,
              },
            );
          expect(result.invalidatedDecisionIds).toEqual([decisionId]);
          const coverage =
            await tx.assessmentDecisionCoverage.findUniqueOrThrow({
              where: {
                assessmentId_assessmentRuleId: {
                  assessmentId,
                  assessmentRuleId: rule.assessmentRuleId,
                },
              },
            });
          expect(coverage.resolutionState).toBe(
            DecisionResolutionState.INVALIDATED,
          );
        });
      });

      it("an assessment created before any ACTIVE version waits unpinned instead of starting a preparation", async () => {
        // Hide the ACTIVE pointer inside a rolled-back transaction so nothing persists.
        const before = await runCount();
        await expect(
          prisma.$transaction(async (tx) => {
            await tx.complianceRuleSetVersion.updateMany({
              where: { lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE },
              data: {
                lifecycleState: ARTIFACT_LIFECYCLE_STATES.SUPERSEDED,
                supersededAt: new Date(),
              },
            });
            const id = randomUUID();
            await tx.assessment.create({
              data: { id, ownerId: owner, name: id },
            });
            const pinned = await preparation.createCaseInTx(tx, id);
            expect(pinned.ruleSetVersionId).toBeNull();
            throw new Error("rollback");
          }),
        ).rejects.toThrow("rollback");
        expect(await runCount()).toBe(before);
      });
    });
  },
);
import { LegalDocumentGraphService } from "../../../legal-source/application/services/legal-document-graph.service.js";
