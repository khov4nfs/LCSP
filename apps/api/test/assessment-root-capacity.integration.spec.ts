import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  BLOCKER_REASONS,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_AUDIT_MODES,
  ASSESSMENT_ROOT_BOUNDARY,
  ASSESSMENT_ROOT_COMMAND_TYPES,
  HUMAN_RESOLUTION_CONTROL_TYPES,
  HUMAN_FACT_GUARD_FAILURES,
  HUMAN_FACT_PROPOSAL_STATUSES,
  ROOT_CAPACITY_ID,
  RULE_AUDIT_SCOPE_MODES,
  RULE_AUDIT_STATUSES,
  ROOT_CAPACITY_REASONS as Reasons,
  ROOT_CAPACITY_METRIC_SOURCES as Sources,
  rootCapacityPolicySchema,
  type RootCapacityDatabaseMetrics,
  type RootCapacityRuntimeMetrics,
} from "@lcsp/contracts/assessment-domain";
import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  AgentExecutionState,
  AssessmentLifecycleState,
  AssessmentRuntimeControlState,
  AuthUserRole,
  OutboxAggregateType,
  OutboxStatus,
  PrismaClient,
  type Prisma,
} from "@prisma/client";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import request from "supertest";
import { PrismaService } from "../src/infrastructure/prisma/prisma.service.js";
import { AssessmentRootCapacityService } from "../src/modules/assessment/application/services/assessment-root-capacity.service.js";
import { AssessmentRootCapacityController } from "../src/modules/assessment/presentation/http/assessment-root-capacity.controller.js";
import { OutboxRepository } from "../src/platform/outbox/outbox.repository.js";
import { WorkerApiKeyGuard } from "../src/platform/rbac/guards/worker-api-key.guard.js";

const url = process.env.LCSP_TEST_CAPACITY_DATABASE_URL;
const integration = url ? describe : describe.skip;
const brokerIntegration = process.env.LCSP_TEST_RABBITMQ_URL ? it : it.skip;
const execFileAsync = promisify(execFile);
const policy = rootCapacityPolicySchema.parse({
  enabled: false,
  initial: 2,
  maximum: 4,
  providerConcurrentLimit: 8,
  providerRpmLimit: 1000,
  providerTpmLimit: 1000000,
});
const workerKey = "lcsp364-provider-free-worker-key-32-characters";
const host = "a".repeat(64);

function metrics(active = 0): RootCapacityRuntimeMetrics {
  const sampledAt = new Date().toISOString();
  return {
    sampledAt,
    source: Sources.runtime,
    workerSlots: 4,
    serverSlots: 4,
    activeNativeRuns: active,
    activeNativeRoots: active,
    reservedRootRuns: active,
    draining: false,
    cpuPressure: 0.01,
    memoryAvailableBytes: 32 * 1024 ** 3,
    cgroupMemoryAvailableBytes: 32 * 1024 ** 3,
    cgroupMemoryLimitBytes: 64 * 1024 ** 3,
    cgroupCpuLimitCores: 8,
    cgroupObserved: true,
    processRssBytes: 1000000,
    diskAvailableBytes: 32 * 1024 ** 3,
    diskPressure: 0,
    sandboxMemoryBytes: 0,
    largestSandboxMemoryBytes: 0,
    sandboxCpuCores: 0,
    activeSandboxes: 0,
    sandboxSamples: [],
    brokerReady: 8,
    brokerUnacknowledged: active,
    brokerOtherReady: 0,
    brokerObservedAt: sampledAt,
    brokerSource: Sources.broker,
    checkpointLatencyMs: 2,
    checkpointFailureRate: 0,
    checkpointObservedAt: sampledAt,
    provider429Count: 0,
    budgetDenialCount: 0,
  };
}

integration(
  "LCSP-364 real PostgreSQL global admission and worker HTTP boundary",
  () => {
    jest.setTimeout(120_000);
    let first: PrismaClient, second: PrismaClient;
    let a: AssessmentRootCapacityService, b: AssessmentRootCapacityService;
    let app: INestApplication<Server>;
    let incarnationId: string;
    const suffix = randomUUID();
    const owners = [`lcsp364-owner-a-${suffix}`, `lcsp364-owner-b-${suffix}`];
    const ids: string[] = [];
    let pendingBacklog: Promise<void> | undefined;

    /**
     * Business purpose: Locate slow disposable-database fixture and admission stages.
     * Business rules: Emit only stage names, row counts and monotonic durations.
     * Execution flow: Await the operation and report completion or failure.
     * Failure cases: Preserve the original rejection; timing never converts it to success.
     * Side effects: Writes sanitized test diagnostics to stdout.
     */
    async function timed<T>(
      stage: string,
      rows: number,
      work: () => Promise<T>,
    ) {
      const started = performance.now();
      process.stdout.write(`[capacity] ${stage} start rows=${rows}\n`);
      const slow = setTimeout(() => {
        process.stdout.write(
          `[capacity] ${stage} pending ms=${Math.round(performance.now() - started)} rows=${rows}\n`,
        );
      }, 5000);
      try {
        return await work();
      } finally {
        clearTimeout(slow);
        process.stdout.write(
          `[capacity] ${stage} settled ms=${Math.round(performance.now() - started)} rows=${rows}\n`,
        );
      }
    }

    /**
     * Business purpose: Bound Prisma serialization while retaining all 10,001 real commands.
     * Business rules: Insert sequential 500-row batches in the caller's single transaction.
     * Execution flow: Slice each table's fixture rows and await every write before advancing.
     * Failure cases: Propagate a failed batch so the complete fixture transaction rolls back.
     * Side effects: Inserts only disposable fixture rows; emits one timing per table.
     */
    async function insertBatches<T>(
      stage: string,
      data: T[],
      insert: (batch: T[]) => Promise<unknown>,
    ) {
      await timed(stage, data.length, async () => {
        for (let offset = 0; offset < data.length; offset += 500) {
          await insert(data.slice(offset, offset + 500));
        }
      });
    }

    /**
     * Business purpose: Prevent timed-out backlog scenarios from writing during the next reset.
     * Business rules: Jest retains the original scenario rejection and all business assertions.
     * Execution flow: Retain the complete scenario promise for the next hook to drain.
     * Failure cases: Return the original promise without catching or converting its error.
     * Side effects: Tracks test work only; does not cancel or mock native admission.
     */
    function backlogScenario(work: () => Promise<void>) {
      pendingBacklog = work();
      return pendingBacklog;
    }

    async function report(
      service: AssessmentRootCapacityService,
      input: Omit<
        Parameters<AssessmentRootCapacityService["report"]>[0],
        "expectedVersion"
      >,
    ) {
      return service.report({
        ...input,
        expectedVersion: (await service.registration()).version,
      });
    }

    it("recovers the latest confirmed Root command until the runtime records delivery", async () => {
      const demand = await enqueue();
      const repository = new OutboxRepository(first as PrismaService);
      const commandId = `fixture-command:${demand.assessmentId}`;
      const overdue = new Date(Date.now() - 120_000);
      await first.outboxMessage.update({
        where: { id: commandId },
        data: { publishedAt: overdue, attempts: 1 },
      });
      // A stale, unreceived command for the same assessment must never be replayed.
      const supersededId = `${commandId}:superseded`;
      await first.outboxMessage.create({
        data: {
          id: supersededId,
          aggregateType: OutboxAggregateType.ASSESSMENT,
          aggregateId: demand.assessmentId,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          status: OutboxStatus.PUBLISHED,
          payload: {
            assessmentId: demand.assessmentId,
            idempotencyKey: supersededId,
          },
          createdAt: overdue,
          publishedAt: overdue,
        },
      });
      await first.assessmentRootAdmissionRequest.create({
        data: {
          commandId: supersededId,
          assessmentId: demand.assessmentId,
          requestedAt: overdue,
        },
      });

      const publish = async () =>
        repository.withPendingBatch(10, async (messages, tx) => {
          for (const message of messages) {
            await repository.markPublished(tx, message.id, new Date(), true);
          }
          return messages.map((message) => message.id);
        });

      expect(await publish()).toEqual([commandId]);
      expect(await publish()).toBeNull();

      // Another lost publication is still recoverable after the retry delay.
      await first.outboxMessage.update({
        where: { id: commandId },
        data: { publishedAt: overdue },
      });
      expect(await publish()).toEqual([commandId]);
      await first.outboxMessage.update({
        where: { id: commandId },
        data: { publishedAt: overdue },
      });
      expect(await a.reserve(demand)).toMatchObject({ admitted: true });
      expect(await publish()).toBeNull();
      await a.release(demand);
    });

    it("keeps live Root slots during DLQ replay and reopens only quiescent intent", async () => {
      const one = await enqueue();
      const repository = new OutboxRepository(first as PrismaService);
      const commandId = `fixture-command:${one.assessmentId}`;
      await a.reserve(one);
      await expect(
        repository.resetMessageForReplay(commandId),
      ).rejects.toThrow();
      expect(
        (
          await first.assessmentRootAdmissionRequest.findUniqueOrThrow({
            where: { commandId },
          })
        ).admittedRunId,
      ).toBe(one.runId);
      expect((await a.status()).active).toBe(1);
      await first.$transaction((tx) =>
        a.bindInTx(
          tx,
          one.assessmentId,
          one.runId,
          randomUUID(),
          incarnationId,
        ),
      );
      const runtime = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: one.assessmentId },
      });
      const terminalTurn = randomUUID();
      await first.assessmentRuntimeTurn.create({
        data: {
          id: terminalTurn,
          assessmentId: one.assessmentId,
          threadId: runtime.threadId,
          boundary: ASSESSMENT_ROOT_BOUNDARY,
          logicalRunId: terminalTurn,
          correlationId: randomUUID(),
          state: AssessmentRuntimeControlState.COMPLETED,
          contextJson: { runtimeRunId: one.runId },
        },
      });
      await first.assessmentRuntime.update({
        where: { assessmentId: one.assessmentId },
        data: {
          executionState: AgentExecutionState.FAILED,
          currentExecutionId: terminalTurn,
        },
      });
      await a.release(one);
      expect(
        (
          await first.assessmentRootAdmissionRequest.findUniqueOrThrow({
            where: { commandId },
          })
        ).completedAt,
      ).not.toBeNull();
      await first.outboxMessage.update({
        where: { id: commandId },
        data: { status: OutboxStatus.DLQ },
      });
      await repository.resetMessageForReplay(commandId);
      const refreshed =
        await first.assessmentRootAdmissionRequest.findUniqueOrThrow({
          where: { commandId },
        });
      expect(refreshed.requestedAt.getTime()).toBeGreaterThan(
        Date.now() - 5000,
      );
      expect((await b.reserve({ ...one, runId: randomUUID() })).admitted).toBe(
        true,
      );
    });

    it("lists open reservations oldest first with counts that reconcile and mutates none of them", async () => {
      const older = await enqueue(owners[0], 120);
      const newer = await enqueue(owners[0], 30);
      await a.reserve(older);
      await a.reserve(newer);
      await first.assessmentRootExecutionSlot.update({
        where: { runId: newer.runId },
        data: { startedAt: new Date() },
      });
      const before = await a.status();
      expect(before.active).toBe(2);
      expect(before.reservationsTruncated).toBe(false);
      expect(before.reservations.map((slot) => slot.runId)).toEqual([
        older.runId,
        newer.runId,
      ]);
      expect(before.reservations).toHaveLength(before.active);
      expect(before.reservations[0]).toMatchObject({
        assessmentId: older.assessmentId,
        startedAt: null,
      });
      expect(before.reservations[1]?.startedAt).toBeInstanceOf(Date);
      expect(Object.keys(before.reservations[0]).sort()).toEqual([
        "admittedAt",
        "assessmentId",
        "requestedAt",
        "runId",
        "startedAt",
      ]);
      await a.release(older);
      const after = await a.status();
      expect(after.reservations.map((slot) => slot.runId)).toEqual([
        newer.runId,
      ]);
      expect(after.active).toBe(1);
      await a.release(newer);
    });

    it("discards Root DLQ transport without cascading away admission history or live capacity", async () => {
      const one = await enqueue();
      await a.reserve(one);
      const commandId = `fixture-command:${one.assessmentId}`;
      await first.outboxMessage.update({
        where: { id: commandId },
        data: { status: OutboxStatus.DLQ },
      });
      const repository = new OutboxRepository(first as PrismaService);
      await expect(repository.deleteMessage(commandId)).rejects.toThrow(
        "ROOT_EXECUTION_ACTIVE_CANNOT_DISCARD",
      );
      expect((await a.status()).active).toBe(1);
      await a.release(one);
      await repository.deleteMessage(commandId);
      expect(
        (
          await first.outboxMessage.findUniqueOrThrow({
            where: { id: commandId },
          })
        ).status,
      ).toBe(OutboxStatus.CANCELLED);
      expect(
        await first.assessmentRootExecutionSlot.count({
          where: { assessmentId: one.assessmentId },
        }),
      ).toBe(1);
    });

    beforeAll(async () => {
      const target = new URL(url!);
      if (
        !["127.0.0.1", "localhost"].includes(target.hostname) ||
        !target.pathname.includes("lcsp364_capacity")
      ) {
        throw new Error(
          "Dedicated local lcsp364_capacity disposable database required",
        );
      }
      // A Jest timeout does not cancel an in-flight PostgreSQL statement. Both
      // disposable test pools bound server-side work, including lock acquisition.
      const testConnection = {
        connectionString: url!,
        options: "-c statement_timeout=90000 -c lock_timeout=30000",
      };
      first = new PrismaClient({ adapter: new PrismaPg(testConnection) });
      second = new PrismaClient({ adapter: new PrismaPg(testConnection) });
      await Promise.all([first.$connect(), second.$connect()]);
      a = new AssessmentRootCapacityService(first as PrismaService);
      b = new AssessmentRootCapacityService(second as PrismaService);
      const module = await Test.createTestingModule({
        controllers: [AssessmentRootCapacityController],
        providers: [
          { provide: AssessmentRootCapacityService, useValue: a },
          WorkerApiKeyGuard,
          {
            provide: ConfigService,
            useValue: new ConfigService({ worker: { apiKey: workerKey } }),
          },
        ],
      }).compile();
      app = module.createNestApplication();
      await app.listen(0, "127.0.0.1");
      for (const id of owners)
        await first.user.create({
          data: {
            id,
            email: `${id}@fixture.invalid`,
            passwordHash: "unused-fixture-hash",
            emailVerified: true,
            failedLoginCount: 0,
            role: AuthUserRole.CUSTOMER,
          },
        });
    });

    beforeEach(async () => {
      const resetStarted = performance.now();
      const previousRows = ids.length;
      if (pendingBacklog) {
        const previous = pendingBacklog;
        const [settled] = await timed(
          "drain-previous-backlog",
          previousRows,
          () => Promise.allSettled([previous]),
        );
        process.stdout.write(`[capacity] previous-backlog ${settled.status}\n`);
        pendingBacklog = undefined;
      }
      await timed("cleanup", previousRows, async () => {
        const runDelete = async () => {
          await first.assessmentRootExecutionSlot.deleteMany();
          await first.assessmentRootAdmissionRequest.deleteMany();
          await first.assessmentRootCapacityDecision.deleteMany();
          await first.assessmentRootCapacity.deleteMany();
          await first.outboxMessage.deleteMany({
            where: { aggregateId: { in: ids } },
          });
          await first.assessment.deleteMany({
            where: { ownerId: { in: owners } },
          });
        };
        try {
          await runDelete();
        } catch (error) {
          // If a previous test's in-flight HTTP request is still draining a PostgreSQL lock, wait briefly and retry cleanup once.
          const code =
            (error as { code?: string; meta?: { code?: string } })?.meta
              ?.code ?? (error as { code?: string })?.code;
          if (code === "P2010" || code === "55P03" || code === "57014") {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            await runDelete();
          } else {
            throw error;
          }
        }
        ids.length = 0;
      });
      incarnationId = randomUUID();
      await a.register({
        hostId: host,
        incarnationId,
        liveRunIds: [],
        expectedVersion: (await a.registration()).version,
      });
      const current = await a.status();
      await a.control(
        {
          expectedVersion: current.version,
          reason: "Provider-free integration envelope",
          policy,
        },
        owners[0],
      );
      await report(a, {
        hostId: host,
        incarnationId,
        liveRunIds: [],
        metrics: metrics(),
      });
      process.stdout.write(
        `[capacity] reset settled ms=${Math.round(performance.now() - resetStarted)} rows=${previousRows}\n`,
      );
    }, 120_000);

    afterAll(async () => {
      if (pendingBacklog) await Promise.allSettled([pendingBacklog]);
      if (first) {
        await first.assessment.deleteMany({
          where: { ownerId: { in: owners } },
        });
        await first.outboxMessage.deleteMany({
          where: { aggregateId: { in: ids } },
        });
        await first.repositoryConnection.deleteMany({
          where: { userId: { in: owners } },
        });
        await first.user.deleteMany({ where: { id: { in: owners } } });
      }
      await app?.close();
      await Promise.all([first?.$disconnect(), second?.$disconnect()]);
    }, 120_000);

    async function enqueue(owner = owners[0], ageSeconds = 60) {
      const id = randomUUID();
      ids.push(id);
      const commandKey = `root:${id}`;
      await first.assessment.create({
        data: {
          id,
          ownerId: owner,
          name: "Provider-free capacity fixture",
          lifecycleState: AssessmentLifecycleState.ACTIVE,
          lifecycleRevision: 1,
          runtime: {
            create: {
              threadId: randomUUID(),
              rootAgentVersion: "lcsp-assessment-root.v1",
              checkpointNamespace: id,
              executionState: AgentExecutionState.QUEUED,
            },
          },
        },
      });
      await first.outboxMessage.create({
        data: {
          id: `fixture-command:${id}`,
          aggregateType: OutboxAggregateType.ASSESSMENT,
          aggregateId: id,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          status: OutboxStatus.PUBLISHED,
          payload: { assessmentId: id, idempotencyKey: commandKey },
          createdAt: new Date(Date.now() - ageSeconds * 1000),
        },
      });
      await first.assessmentRootAdmissionRequest.create({
        data: {
          commandId: `fixture-command:${id}`,
          assessmentId: id,
          requestedAt: new Date(Date.now() - ageSeconds * 1000),
        },
      });
      return {
        assessmentId: id,
        commandKey,
        runId: randomUUID(),
        hostId: host,
        incarnationId,
      };
    }

    async function enqueueHumanReview(
      options: {
        selected?: boolean;
        answered?: boolean;
        latest?: Record<string, unknown>;
        pinnedRuleSetId?: string;
      } = {},
    ) {
      const demand = await enqueue();
      const runtime = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: demand.assessmentId },
      });
      const checkpointId = randomUUID();
      const turnId = randomUUID();
      const auditRequestId = options.selected ? randomUUID() : null;
      const ruleId = "review-selected-rule";
      // A recovery fixture that transitions back to ACTIVE must obey the real pin guards.
      const snapshotId = options.pinnedRuleSetId ? randomUUID() : null;
      const scanJobId = snapshotId ? randomUUID() : null;
      if (snapshotId && scanJobId) {
        const connectionId = randomUUID();
        await first.repositoryConnection.create({
          data: {
            id: connectionId,
            assessmentId: demand.assessmentId,
            userId: owners[0],
            installationId: connectionId,
            repositoryId: connectionId,
            repositoryName: "capacity-fixture",
            repositoryFullName: "fixture/capacity",
            defaultBranch: "main",
            permissions: { contents: "READ" },
            status: "ACTIVE",
          },
        });
        await first.repositorySnapshot.create({
          data: {
            id: snapshotId,
            assessmentId: demand.assessmentId,
            connectionId,
            repositoryId: connectionId,
            repositoryFullName: "fixture/capacity",
            branch: "main",
            ref: "refs/heads/main",
            commitSha: "c".repeat(40),
            providerMetadata: { source: "test" },
            actorId: owners[0],
            status: "READY",
          },
        });
        await first.repositoryScanJob.create({
          data: {
            id: scanJobId,
            assessmentId: demand.assessmentId,
            snapshotId,
            idempotencyKey: scanJobId,
            triggerSource: "MANUAL",
            status: "COMPLETED",
            attemptCount: 1,
            correlationId: randomUUID(),
          },
        });
      }
      await first.assessmentCase.create({
        data: {
          assessmentId: demand.assessmentId,
          auditMode: options.selected
            ? ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED
            : ASSESSMENT_AUDIT_MODES.LEGACY_FULL,
          ...(options.pinnedRuleSetId && snapshotId && scanJobId
            ? {
                ruleSetVersionId: options.pinnedRuleSetId,
                repositorySnapshotId: snapshotId,
                repositoryScanJobId: scanJobId,
                repositoryCommit: "c".repeat(40),
                pinnedAt: new Date(),
              }
            : {}),
        },
      });
      if (auditRequestId) {
        await first.assessmentRuleAuditRequest.create({
          data: {
            requestId: auditRequestId,
            assessmentId: demand.assessmentId,
            requestRevision: 1,
            idempotencyKey: randomUUID(),
            requestDigest: "a".repeat(64),
            scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
            status: RULE_AUDIT_STATUSES.WAITING_FOR_CUSTOMER,
            ruleSetVersionId:
              options.pinnedRuleSetId ?? "capacity-fixture-rule-set",
            ruleSetDigest: "b".repeat(64),
            repositorySnapshotId: snapshotId ?? "capacity-fixture-snapshot",
            repositoryCommit: "c".repeat(40),
            rules: {
              create: {
                assessmentRuleId: ruleId,
                assessmentRuleVersion: "1",
                ordinal: 0,
              },
            },
          },
        });
      }
      if (options.pinnedRuleSetId) {
        await first.assessmentDecisionCoverage.create({
          data: {
            assessmentId: demand.assessmentId,
            assessmentRuleId: ruleId,
            ruleSetVersionId: options.pinnedRuleSetId,
            assessmentRuleVersion: "1",
          },
        });
      }
      const contextJson = auditRequestId
        ? { auditRequestId, checkpointThreadId: auditRequestId }
        : { checkpointThreadId: runtime.threadId };
      await first.assessmentRuntimeTurn.create({
        data: {
          id: turnId,
          assessmentId: demand.assessmentId,
          threadId: runtime.threadId,
          boundary: ASSESSMENT_ROOT_BOUNDARY,
          logicalRunId: turnId,
          correlationId: randomUUID(),
          state: AssessmentRuntimeControlState.COMPLETED,
          contextJson,
          checkpointJson: { checkpointId },
        },
      });
      await first.assessmentRuntime.update({
        where: { assessmentId: demand.assessmentId },
        data: {
          executionState: AgentExecutionState.INTERRUPTED,
          checkpointId,
          currentExecutionId: turnId,
          currentAuditRequestId: auditRequestId,
        },
      });
      await first.assessment.update({
        where: { id: demand.assessmentId },
        data: { lifecycleState: AssessmentLifecycleState.WAITING_FOR_HUMAN },
      });

      async function addRequest(
        assessmentRuleId = ruleId,
        answered = true,
        latest: Record<string, unknown> = {},
      ) {
        const requestId = randomUUID();
        await first.assessmentHumanRequest.create({
          data: {
            requestId,
            assessmentId: demand.assessmentId,
            threadId: runtime.threadId,
            assessmentRuleId,
            criterionIds: ["criterion"],
            question: "Confirm an external fact",
            unresolvedFact: "external-fact",
            decisionImpact: [],
            resolutionAttempts: [],
            controlType: HUMAN_RESOLUTION_CONTROL_TYPES.FREE_TEXT,
            choices: [],
            caseRevision: 0,
            checkpointId,
          },
        });
        if (answered) {
          await first.assessmentHumanRequest.update({
            where: { requestId },
            data: {
              requestRevision: 1,
              answers: [
                {
                  idempotencyKey: randomUUID(),
                  requestDigest: "d".repeat(64),
                  actorId: owners[0],
                  answeredAt: new Date().toISOString(),
                  caseRevision: 0,
                  requestRevision: 1,
                  doesNotKnow: true,
                  answer: null,
                  checkpointId,
                  ...latest,
                },
              ] as never,
            },
          });
        }
        return requestId;
      }
      const requestId = await addRequest(
        ruleId,
        options.answered !== false,
        options.latest,
      );
      const commandKey = `human-review:${demand.assessmentId}:${checkpointId}`;
      const commandId = randomUUID();
      await first.outboxMessage.create({
        data: {
          id: commandId,
          aggregateType: OutboxAggregateType.ASSESSMENT,
          aggregateId: demand.assessmentId,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          status: OutboxStatus.PUBLISHED,
          payload: {
            assessmentId: demand.assessmentId,
            idempotencyKey: commandKey,
          },
        },
      });
      await first.assessmentRootAdmissionRequest.create({
        data: {
          commandId,
          assessmentId: demand.assessmentId,
          requestedAt: new Date(),
        },
      });
      return {
        reservation: { ...demand, commandKey },
        commandId,
        requestId,
        checkpointId,
        turnId,
        auditRequestId,
        contextJson,
        addRequest,
      };
    }

    it.each([false, true])(
      "admits an exact UNKNOWN review before a grant exists (selected=%s)",
      async (selected) => {
        const review = await enqueueHumanReview({ selected });
        const before = await first.assessmentRuntime.findUniqueOrThrow({
          where: { assessmentId: review.reservation.assessmentId },
        });
        expect(await a.reserve(review.reservation)).toMatchObject({
          admitted: true,
        });
        expect(
          await first.assessmentRuntime.findUniqueOrThrow({
            where: { assessmentId: review.reservation.assessmentId },
          }),
        ).toEqual(before);
        const human = await first.assessmentHumanRequest.findUniqueOrThrow({
          where: { requestId: review.requestId },
        });
        expect(human.status).toBe(HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN);
        expect(human.resolvedFactId).toBeNull();
        expect(review.contextJson).not.toHaveProperty("humanAnswerReview");
        expect(
          (
            await first.assessmentCase.findUniqueOrThrow({
              where: { assessmentId: review.reservation.assessmentId },
            })
          ).caseRevision,
        ).toBe(0);
      },
    );

    it.each([
      ["wrong audit", { auditRequestId: randomUUID() }],
      ["wrong native thread", { checkpointThreadId: randomUUID() }],
    ])("rejects selected UNKNOWN review with %s", async (_label, changes) => {
      const review = await enqueueHumanReview({ selected: true });
      await first.assessmentRuntimeTurn.update({
        where: { id: review.turnId },
        data: { contextJson: { ...review.contextJson, ...changes } },
      });
      expect(await a.reserve(review.reservation)).toMatchObject({
        admitted: false,
        obsolete: true,
      });
      expect(await first.assessmentRootExecutionSlot.count()).toBe(0);
    });

    it.each(["threadId", "checkpointJson"])(
      "rejects UNKNOWN review with a foreign turn %s",
      async (field) => {
        const review = await enqueueHumanReview();
        await first.assessmentRuntimeTurn.update({
          where: { id: review.turnId },
          data:
            field === "threadId"
              ? { threadId: randomUUID() }
              : { checkpointJson: { checkpointId: randomUUID() } },
        });
        expect(await a.reserve(review.reservation)).toMatchObject({
          admitted: false,
          obsolete: true,
        });
      },
    );

    it.each([
      ["stale answer checkpoint", { checkpointId: randomUUID() }],
      ["stale answer revision", { requestRevision: 2 }],
      ["newest answer is known", { doesNotKnow: false, answer: "Known fact" }],
    ])("rejects UNKNOWN review with %s", async (_label, latest) => {
      const review = await enqueueHumanReview({ latest });
      expect(await a.reserve(review.reservation)).toMatchObject({
        admitted: false,
        obsolete: true,
      });
    });

    it("admits a saved uncertainty proposal for review at its exact checkpoint", async () => {
      const review = await enqueueHumanReview({
        latest: {
          doesNotKnow: false,
          answer: "The source is public. We cannot confirm who operates it.",
          proposalId: randomUUID(),
          proposalStatus: HUMAN_FACT_PROPOSAL_STATUSES.pendingReview,
          guardFailure:
            HUMAN_FACT_GUARD_FAILURES.UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW,
        },
      });
      expect(await a.reserve(review.reservation)).toMatchObject({
        admitted: true,
      });
    });

    it("requires every current open dependency to have a newest reviewable response", async () => {
      const review = await enqueueHumanReview({ answered: false });
      expect(await a.reserve(review.reservation)).toMatchObject({
        admitted: false,
        obsolete: true,
      });
      const second = await enqueueHumanReview({ selected: true });
      await second.addRequest("review-selected-rule", false);
      expect(await a.reserve(second.reservation)).toMatchObject({
        admitted: false,
        obsolete: true,
      });
    });

    it("ignores historical unselected open questions when admitting the current selected review", async () => {
      const review = await enqueueHumanReview({ selected: true });
      await review.addRequest("historical-unselected-rule", false);
      expect(await a.reserve(review.reservation)).toMatchObject({
        admitted: true,
      });
    });

    it("does not admit a direct INTERRUPTED review on a BLOCKED human-fact case", async () => {
      const review = await enqueueHumanReview();
      await first.assessment.update({
        where: { id: review.reservation.assessmentId },
        data: {
          lifecycleState: AssessmentLifecycleState.BLOCKED,
          blockerReason: BLOCKER_REASONS.HUMAN_FACT_UNRESOLVABLE,
          blockerReference: { humanResolutionRequestId: review.requestId },
        },
      });
      expect(await a.reserve(review.reservation)).toMatchObject({
        admitted: false,
        obsolete: true,
      });
    });

    it("keeps UNKNOWN review under the same owner fairness and physical-slot rules", async () => {
      const firstInQueue = await enqueue(owners[1], 120);
      const review = await enqueueHumanReview({ selected: true });
      expect(await a.reserve(review.reservation)).toMatchObject({
        admitted: false,
        reason: Reasons.fairness,
      });
      expect(await b.reserve(firstInQueue)).toMatchObject({ admitted: true });
      expect(await a.reserve(review.reservation)).toMatchObject({
        admitted: true,
      });
      expect(
        await b.reserve({ ...review.reservation, runId: randomUUID() }),
      ).toMatchObject({ admitted: false, reason: Reasons.held });
    });

    type ReviewProof = {
      checkpointId: string;
      requests: Array<{ requestId: string; requestRevision: number }>;
    };
    type FailedReviewFixtureOptions = {
      selected?: boolean;
      blocked?: boolean;
      foreignBlocker?: boolean;
      receipt?: (proof: ReviewProof) => unknown;
      context?: Record<string, unknown>;
      wrongAdvancedCheckpoint?: boolean;
      changedAnswerRevision?: boolean;
      extraRequestRule?: string;
      staleDemand?: boolean;
      consumedOnly?: boolean;
      liveLease?: boolean;
    };

    async function enqueueFailedHumanReview(
      options: FailedReviewFixtureOptions = {},
    ) {
      const review = await enqueueHumanReview({ selected: options.selected });
      expect(await a.reserve(review.reservation)).toMatchObject({
        admitted: true,
      });
      await first.$transaction((tx) =>
        a.bindInTx(
          tx,
          review.reservation.assessmentId,
          review.reservation.runId,
          randomUUID(),
          incarnationId,
        ),
      );
      const proof: ReviewProof = {
        checkpointId: review.checkpointId,
        requests: [{ requestId: review.requestId, requestRevision: 1 }],
      };
      const advancedCheckpointId = randomUUID();
      const failedTurnId = randomUUID();
      const failedTurn = await first.assessmentRuntimeTurn.create({
        data: {
          id: failedTurnId,
          assessmentId: review.reservation.assessmentId,
          threadId: (
            await first.assessmentRuntime.findUniqueOrThrow({
              where: { assessmentId: review.reservation.assessmentId },
            })
          ).threadId,
          boundary: ASSESSMENT_ROOT_BOUNDARY,
          logicalRunId: failedTurnId,
          correlationId: randomUUID(),
          state: AssessmentRuntimeControlState.COMPLETED,
          createdAt: new Date(Date.now() - 5000),
          contextJson: {
            ...review.contextJson,
            runtimeRunId: review.reservation.runId,
            humanAnswerReview: options.receipt ? options.receipt(proof) : proof,
            ...options.context,
          } as never,
          checkpointJson: {
            checkpointId: options.wrongAdvancedCheckpoint
              ? randomUUID()
              : advancedCheckpointId,
          },
        },
      });
      await first.assessmentRuntime.update({
        where: { assessmentId: review.reservation.assessmentId },
        data: {
          executionState: AgentExecutionState.FAILED,
          currentExecutionId: failedTurnId,
          checkpointId: advancedCheckpointId,
          leaseToken: options.liveLease ? randomUUID() : null,
          leaseExpiresAt: options.liveLease
            ? new Date(Date.now() + 60000)
            : null,
        },
      });
      if (review.auditRequestId) {
        await first.assessmentRuleAuditRequest.update({
          where: { requestId: review.auditRequestId },
          data: { status: RULE_AUDIT_STATUSES.FAILED },
        });
      }
      if (options.blocked) {
        await first.assessment.update({
          where: { id: review.reservation.assessmentId },
          data: {
            lifecycleState: AssessmentLifecycleState.BLOCKED,
            blockerReason: BLOCKER_REASONS.HUMAN_FACT_UNRESOLVABLE,
            blockerReference: {
              humanResolutionRequestId: options.foreignBlocker
                ? randomUUID()
                : review.requestId,
            },
          },
        });
      }
      if (options.changedAnswerRevision) {
        const request = await first.assessmentHumanRequest.findUniqueOrThrow({
          where: { requestId: review.requestId },
        });
        await first.assessmentHumanRequest.update({
          where: { requestId: review.requestId },
          data: {
            requestRevision: 2,
            answers: [
              ...(request.answers as unknown[]),
              {
                idempotencyKey: randomUUID(),
                requestDigest: "e".repeat(64),
                actorId: owners[0],
                answeredAt: new Date().toISOString(),
                caseRevision: 0,
                requestRevision: 2,
                doesNotKnow: true,
                answer: null,
                checkpointId: review.checkpointId,
              },
            ] as never,
          },
        });
      }
      if (options.extraRequestRule)
        await review.addRequest(options.extraRequestRule, true);
      await a.release(review.reservation);
      const [consumed] = await first.assessmentRootAdmissionRequest.findMany({
        where: { admittedRunId: review.reservation.runId },
      });
      expect(consumed.completedAt).not.toBeNull();
      if (options.consumedOnly) {
        return {
          review,
          consumed,
          failedTurn,
          advancedCheckpointId,
          reservation: { ...review.reservation, runId: randomUUID() },
        };
      }
      const commandId = randomUUID();
      const commandKey = `fixture-root-retry:${commandId}`;
      await first.outboxMessage.create({
        data: {
          id: commandId,
          aggregateType: OutboxAggregateType.ASSESSMENT,
          aggregateId: review.reservation.assessmentId,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          status: OutboxStatus.PUBLISHED,
          payload: {
            assessmentId: review.reservation.assessmentId,
            idempotencyKey: commandKey,
          },
        },
      });
      await first.assessmentRootAdmissionRequest.create({
        data: {
          commandId,
          assessmentId: review.reservation.assessmentId,
          requestedAt: options.staleDemand
            ? new Date(failedTurn.createdAt.getTime() + 1)
            : new Date(),
        },
      });
      return {
        review,
        consumed,
        failedTurn,
        advancedCheckpointId,
        reservation: { ...review.reservation, commandKey, runId: randomUUID() },
      };
    }

    it.each([
      { selected: false, blocked: false },
      { selected: true, blocked: false },
      { selected: false, blocked: true },
      { selected: true, blocked: true },
    ])(
      "admits a new failed-review command with both checkpoint identities (selected=$selected, blocked=$blocked)",
      async (options) => {
        const failed = await enqueueFailedHumanReview(options);
        const beforeRuntime = await first.assessmentRuntime.findUniqueOrThrow({
          where: { assessmentId: failed.reservation.assessmentId },
        });
        expect(await a.reserve(failed.reservation)).toMatchObject({
          admitted: true,
        });
        expect(
          await first.assessmentRuntime.findUniqueOrThrow({
            where: { assessmentId: failed.reservation.assessmentId },
          }),
        ).toEqual(beforeRuntime);
        expect(beforeRuntime.checkpointId).toBe(failed.advancedCheckpointId);
        expect(
          (
            await first.assessmentHumanRequest.findUniqueOrThrow({
              where: { requestId: failed.review.requestId },
            })
          ).checkpointId,
        ).toBe(failed.review.checkpointId);
        expect(failed.advancedCheckpointId).not.toBe(
          failed.review.checkpointId,
        );
        expect(
          await first.assessmentRootAdmissionRequest.findUniqueOrThrow({
            where: { commandId: failed.consumed.commandId },
          }),
        ).toEqual(failed.consumed);
      },
    );

    const invalidReviewReceipts: Array<
      [string, (proof: ReviewProof) => unknown]
    > = [
      ["missing grant", () => null],
      ["nonarray request list", (proof) => ({ ...proof, requests: {} })],
      [
        "wrong original checkpoint",
        (proof) => ({ ...proof, checkpointId: randomUUID() }),
      ],
      [
        "wrong request identity",
        (proof) => ({
          ...proof,
          requests: [{ requestId: randomUUID(), requestRevision: 1 }],
        }),
      ],
      [
        "wrong saved revision",
        (proof) => ({
          ...proof,
          requests: [{ ...proof.requests[0], requestRevision: 2 }],
        }),
      ],
      [
        "extra saved request",
        (proof) => ({
          ...proof,
          requests: [
            ...proof.requests,
            { requestId: randomUUID(), requestRevision: 1 },
          ],
        }),
      ],
    ];
    it.each(invalidReviewReceipts)(
      "rejects failed review with %s",
      async (_label, receipt) => {
        const failed = await enqueueFailedHumanReview({ receipt });
        expect(await a.reserve(failed.reservation)).toMatchObject({
          admitted: false,
          obsolete: true,
        });
        expect(
          await first.assessmentRootExecutionSlot.count({
            where: { releasedAt: null },
          }),
        ).toBe(0);
      },
    );

    const invalidFailedReviewStates: Array<
      [string, FailedReviewFixtureOptions]
    > = [
      ["wrong current advanced checkpoint", { wrongAdvancedCheckpoint: true }],
      ["changed latest UNKNOWN revision", { changedAnswerRevision: true }],
      [
        "new open scoped dependency",
        { extraRequestRule: "review-selected-rule" },
      ],
      ["stale request issued before failure", { staleDemand: true }],
      ["unreleased lease", { liveLease: true }],
      ["foreign blocked request", { blocked: true, foreignBlocker: true }],
      [
        "wrong selected audit",
        { selected: true, context: { auditRequestId: randomUUID() } },
      ],
      [
        "wrong selected checkpoint thread",
        { selected: true, context: { checkpointThreadId: randomUUID() } },
      ],
    ];
    it.each(invalidFailedReviewStates)(
      "rejects failed review with %s",
      async (_label, options) => {
        const failed = await enqueueFailedHumanReview(options);
        expect(await a.reserve(failed.reservation)).toMatchObject({
          admitted: false,
          obsolete: true,
        });
      },
    );

    it("never revives the consumed failed-review command even with a valid saved proof", async () => {
      const failed = await enqueueFailedHumanReview({ consumedOnly: true });
      expect(await a.reserve(failed.reservation)).toMatchObject({
        admitted: false,
        obsolete: true,
      });
      expect(
        await first.assessmentRootAdmissionRequest.findUniqueOrThrow({
          where: { commandId: failed.consumed.commandId },
        }),
      ).toEqual(failed.consumed);
    });

    it("keeps historical unselected requests outside the failed review receipt set", async () => {
      const failed = await enqueueFailedHumanReview({
        selected: true,
        extraRequestRule: "historical-unselected-rule",
      });
      expect(await a.reserve(failed.reservation)).toMatchObject({
        admitted: true,
      });
    });

    it("does not let a malformed failed-review receipt abort an independent customer's fair admission", async () => {
      const failed = await enqueueFailedHumanReview({
        receipt: (proof) => ({ ...proof, requests: {} }),
      });
      const independent = await enqueue(owners[1], 120);
      expect(await b.reserve(independent)).toMatchObject({ admitted: true });
      expect(await a.reserve(failed.reservation)).toMatchObject({
        admitted: false,
        obsolete: true,
      });
    });

    async function enqueueLargeBacklog() {
      const started = performance.now();
      const requestedAt = Date.now() - 60_000;
      const jobs = Array.from({ length: 10_001 }, (_, index) => {
        const assessmentId = randomUUID();
        return {
          assessmentId,
          commandKey: `root:${assessmentId}`,
          commandId: `fixture-command:${assessmentId}`,
          ownerId: owners[index === 10_000 ? 1 : 0],
          requestedAt: new Date(requestedAt + index),
          runId: randomUUID(),
          hostId: host,
          incarnationId,
        };
      });
      ids.push(...jobs.map((job) => job.assessmentId));
      process.stdout.write(
        `[capacity] identities settled ms=${Math.round(performance.now() - started)} rows=${jobs.length}\n`,
      );
      let insertsFinished = started;
      await timed("fixture-transaction", jobs.length, () =>
        first.$transaction(
          async (tx) => {
            await insertBatches(
              "insert-assessments",
              jobs.map((job) => ({
                id: job.assessmentId,
                ownerId: job.ownerId,
                name: "Provider-free backlog fixture",
                lifecycleState: AssessmentLifecycleState.ACTIVE,
                lifecycleRevision: 1,
              })),
              (data) => tx.assessment.createMany({ data }),
            );
            await insertBatches(
              "insert-runtimes",
              jobs.map((job) => ({
                assessmentId: job.assessmentId,
                threadId: randomUUID(),
                rootAgentVersion: "lcsp-assessment-root.v1",
                checkpointNamespace: job.assessmentId,
                executionState: AgentExecutionState.QUEUED,
              })),
              (data) => tx.assessmentRuntime.createMany({ data }),
            );
            await insertBatches(
              "insert-outbox",
              jobs.map((job) => ({
                id: job.commandId,
                aggregateType: OutboxAggregateType.ASSESSMENT,
                aggregateId: job.assessmentId,
                eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
                status: OutboxStatus.PUBLISHED,
                payload: {
                  assessmentId: job.assessmentId,
                  idempotencyKey: job.commandKey,
                },
                createdAt: job.requestedAt,
              })),
              (data) => tx.outboxMessage.createMany({ data }),
            );
            await insertBatches(
              "insert-admissions",
              jobs.map((job) => ({
                assessmentId: job.assessmentId,
                commandId: job.commandId,
                requestedAt: job.requestedAt,
              })),
              (data) => tx.assessmentRootAdmissionRequest.createMany({ data }),
            );
            insertsFinished = performance.now();
          },
          { timeout: 30_000 },
        ),
      );
      process.stdout.write(
        `[capacity] commit settled ms=${Math.round(performance.now() - insertsFinished)} rows=${jobs.length}\n`,
      );
      process.stdout.write(
        `[capacity] fixture-committed ms=${Math.round(performance.now() - started)} rows=${jobs.length}\n`,
      );
      const reservation = (job: (typeof jobs)[number]) => ({
        assessmentId: job.assessmentId,
        commandKey: job.commandKey,
        runId: job.runId,
        hostId: job.hostId,
        incarnationId: job.incarnationId,
      });
      return { head: reservation(jobs[0]), tail: reservation(jobs[10_000]) };
    }

    it("admits independent demand past an expired stop-requested turn", async () => {
      const stopped = await enqueue(owners[0], 3600);
      const next = await enqueue(owners[1]);
      const runtime = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: stopped.assessmentId },
      });
      const id = randomUUID();
      await first.assessmentRuntimeTurn.create({
        data: {
          id,
          assessmentId: stopped.assessmentId,
          threadId: runtime.threadId,
          boundary: ASSESSMENT_ROOT_BOUNDARY,
          logicalRunId: id,
          correlationId: randomUUID(),
          state: AssessmentRuntimeControlState.STOP_REQUESTED,
          contextJson: {},
        },
      });
      await first.assessmentRuntime.update({
        where: { assessmentId: stopped.assessmentId },
        data: {
          executionState: AgentExecutionState.RUNNING,
          currentExecutionId: id,
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date(Date.now() - 60_000),
        },
      });
      expect(await a.reserve(next)).toMatchObject({ admitted: true });
    });

    it("does not let a legacy completed failed command strand independent demand or a new continuation", async () => {
      const ended = await enqueue(owners[0], 3600);
      const next = await enqueue(owners[1]);
      const runtime = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: ended.assessmentId },
      });
      const executionId = randomUUID();
      const terminal = await first.assessmentRuntimeTurn.create({
        data: {
          id: executionId,
          assessmentId: ended.assessmentId,
          threadId: runtime.threadId,
          boundary: ASSESSMENT_ROOT_BOUNDARY,
          logicalRunId: executionId,
          correlationId: randomUUID(),
          state: AssessmentRuntimeControlState.COMPLETED,
          contextJson: { runtimeRunId: randomUUID() },
        },
      });
      await first.assessmentRuntime.update({
        where: { assessmentId: ended.assessmentId },
        data: {
          executionState: AgentExecutionState.FAILED,
          currentExecutionId: executionId,
        },
      });
      const before = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: ended.assessmentId },
      });
      expect((await a.reserve(next)).admitted).toBe(true);
      expect(await b.reserve(ended)).toMatchObject({
        admitted: false,
        obsolete: true,
      });
      expect(
        await first.assessmentRuntime.findUnique({
          where: { assessmentId: ended.assessmentId },
        }),
      ).toEqual(before);
      expect(
        (
          await first.assessmentRootAdmissionRequest.findUniqueOrThrow({
            where: { commandId: `fixture-command:${ended.assessmentId}` },
          })
        ).completedAt,
      ).toBeNull();

      // A new command may share millisecond resolution with the earlier failed turn.
      const continuedKey = `${ended.commandKey}:continued`;
      await first.outboxMessage.create({
        data: {
          id: randomUUID(),
          aggregateType: OutboxAggregateType.ASSESSMENT,
          aggregateId: ended.assessmentId,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          status: OutboxStatus.PUBLISHED,
          createdAt: terminal.createdAt,
          payload: {
            assessmentId: ended.assessmentId,
            idempotencyKey: continuedKey,
          },
        },
      });
      expect(
        (
          await b.reserve({
            ...ended,
            runId: randomUUID(),
            commandKey: continuedKey,
          })
        ).admitted,
      ).toBe(true);
      expect(
        (
          await first.assessmentRuntime.findUniqueOrThrow({
            where: { assessmentId: ended.assessmentId },
          })
        ).threadId,
      ).toBe(runtime.threadId);
    });

    it("keeps physical capacity and defers redelivery after a terminal callback until actual release", async () => {
      const running = await enqueue();
      expect((await a.reserve(running)).admitted).toBe(true);
      const runtime = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: running.assessmentId },
      });
      const executionId = randomUUID();
      await first.assessmentRuntimeTurn.create({
        data: {
          id: executionId,
          assessmentId: running.assessmentId,
          threadId: runtime.threadId,
          boundary: ASSESSMENT_ROOT_BOUNDARY,
          logicalRunId: executionId,
          correlationId: randomUUID(),
          state: AssessmentRuntimeControlState.COMPLETED,
          contextJson: { runtimeRunId: running.runId },
        },
      });
      await first.$transaction((tx) =>
        a.bindInTx(
          tx,
          running.assessmentId,
          running.runId,
          executionId,
          incarnationId,
        ),
      );
      await first.assessmentRuntime.update({
        where: { assessmentId: running.assessmentId },
        data: {
          currentExecutionId: executionId,
          executionState: AgentExecutionState.FAILED,
        },
      });
      const duplicate = await b.reserve({ ...running, runId: randomUUID() });
      expect(duplicate).toMatchObject({ admitted: false });
      expect(duplicate.obsolete).not.toBe(true);
      expect((await a.status()).active).toBe(1);
      const independent = await enqueue(owners[1]);
      expect((await b.reserve(independent)).admitted).toBe(true);
      expect((await a.status()).active).toBe(2);
      await a.release(running);
      expect((await a.status()).active).toBe(1);
    });

    it(
      "defers an eligible out-of-order command beyond 10000 candidates and later admits its owner",
      () =>
        backlogScenario(async () => {
          const { head, tail } = await enqueueLargeBacklog();
          expect(
            await timed("count-admissions", 10_001, () =>
              first.assessmentRootAdmissionRequest.count(),
            ),
          ).toBe(10_001);
          const deferred = await timed("reserve-tail-deferred", 10_001, () =>
            b.reserve(tail),
          );
          expect(deferred).not.toHaveProperty("obsolete", true);
          expect(deferred).toMatchObject({
            admitted: false,
            reason: Reasons.fairness,
          });
          expect(await first.assessmentRootExecutionSlot.count()).toBe(0);
          await report(a, {
            hostId: host,
            incarnationId,
            liveRunIds: [],
            metrics: metrics(),
          });
          expect(
            await timed("reserve-head", 10_001, () => a.reserve(head)),
          ).toMatchObject({ admitted: true });
          await timed("release-head", 10_001, () => a.release(head));
          expect(
            await timed("reserve-tail-admitted", 10_001, () => b.reserve(tail)),
          ).toMatchObject({ admitted: true });
          expect((await a.status()).active).toBe(1);
        }),
      120_000,
    );

    brokerIntegration(
      "preserves a delivery beyond 10000 candidates through real SDK HTTP and RabbitMQ retry settlement",
      () =>
        backlogScenario(async () => {
          const { tail } = await enqueueLargeBacklog();
          const address = app.getHttpServer().address();
          if (!address || typeof address === "string")
            throw new Error("Local worker HTTP server unavailable");
          const { stdout } = await execFileAsync(
            process.env.LCSP_TEST_PYTHON ?? "python",
            [
              "-m",
              "pytest",
              "-q",
              "-s",
              "tests/test_assessment_concurrency_rabbitmq.py::test_large_postgres_backlog_delivery_preserves_durable_retry",
            ],
            {
              cwd: fileURLToPath(
                new URL("../../../deepagents/", import.meta.url),
              ),
              timeout: 90_000,
              env: {
                ...process.env,
                NESTJS_API_BASE_URL: `http://127.0.0.1:${address.port}`,
                WORKER_API_KEY: workerKey,
                LCSP_TEST_CAPACITY_BACKLOG_RESERVATION: JSON.stringify(tail),
                LANGSMITH_TRACING: "false",
                LANGCHAIN_TRACING_V2: "false",
              },
            },
          ).catch(
            (error: { stdout?: string; stderr?: string; message?: string }) => {
              if (error.stdout) process.stdout.write(error.stdout);
              if (error.stderr) process.stderr.write(error.stderr);
              throw error;
            },
          );
          expect(stdout).toContain("LCSP364_BACKLOG_BROKER_PASS");
          process.stdout.write(stdout);
          expect(await first.assessmentRootExecutionSlot.count()).toBe(0);
          expect(
            await first.assessmentRootAdmissionRequest.findUniqueOrThrow({
              where: { commandId: `fixture-command:${tail.assessmentId}` },
            }),
          ).toMatchObject({ admittedRunId: null, completedAt: null });
          expect((await a.status()).admissionDeferrals).toBeGreaterThan(0);
        }),
      120_000,
    );

    it("serializes admissions from independent API pools without crossing the global cap", async () => {
      const jobs = await Promise.all(
        Array.from({ length: 8 }, (_, i) => enqueue(owners[i % 2], 120 - i)),
      );
      const accepted = new Set<string>();
      for (let wave = 0; wave < 4; wave++) {
        const results = await Promise.all(
          jobs.map((job, index) => (index % 2 ? a : b).reserve(job)),
        );
        results.forEach((result, index) => {
          if (result.admitted) accepted.add(jobs[index].assessmentId);
        });
        expect(
          await first.assessmentRootExecutionSlot.count({
            where: { releasedAt: null },
          }),
        ).toBeLessThanOrEqual(2);
      }
      expect(accepted.size).toBe(2);
      expect(
        new Set(
          (
            await first.assessmentRootExecutionSlot.findMany({
              where: { releasedAt: null },
            })
          ).map((s) => s.assessmentId),
        ).size,
      ).toBe(2);
    });

    it("rotates tenants beyond broker credit and progresses after out-of-order quiescence", async () => {
      const one = await enqueue(owners[0], 120),
        two = await enqueue(owners[0], 110),
        other = await enqueue(owners[1], 100);
      expect((await a.reserve(one)).admitted).toBe(true);
      expect(await b.reserve(two)).toMatchObject({
        admitted: false,
        reason: Reasons.fairness,
      });
      expect((await b.reserve(other)).admitted).toBe(true);
      expect(await a.reserve(two)).toMatchObject({
        admitted: false,
        reason: Reasons.full,
      });
      await b.release(other);
      expect((await a.reserve(two)).admitted).toBe(true);
      expect((await a.status()).active).toBe(2);
    });

    it("does not release expired leases or domain HITL/finish before physical quiescence", async () => {
      const one = await enqueue(),
        two = await enqueue(owners[1]);
      await a.reserve(one);
      await b.reserve(two);
      await first.assessmentRuntime.update({
        where: { assessmentId: one.assessmentId },
        data: {
          executionState: AgentExecutionState.RUNNING,
          currentExecutionId: randomUUID(),
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date(Date.now() - 100000),
        },
      });
      const third = await enqueue();
      expect(await b.reserve(third)).toMatchObject({
        admitted: false,
        reason: Reasons.full,
      });
      await first.assessment.update({
        where: { id: one.assessmentId },
        data: { lifecycleState: AssessmentLifecycleState.WAITING_FOR_HUMAN },
      });
      await first.assessmentRuntime.update({
        where: { assessmentId: one.assessmentId },
        data: {
          executionState: AgentExecutionState.INTERRUPTED,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
      expect(await b.reserve(third)).toMatchObject({
        admitted: false,
        reason: Reasons.full,
      });
      expect((await a.status()).active).toBe(2);
      await a.release(one);
      expect((await b.reserve(third)).admitted).toBe(true);
    });

    it("binds only the exact reserved native run and rejects cross-Assessment/stale IDs", async () => {
      const one = await enqueue(),
        other = await enqueue(owners[1]);
      await a.reserve(one);
      for (const missingOrStale of [undefined, randomUUID()])
        await expect(
          first.$transaction((tx) =>
            a.bindInTx(
              tx,
              one.assessmentId,
              one.runId,
              randomUUID(),
              missingOrStale,
            ),
          ),
        ).rejects.toThrow();
      await first.$transaction((tx) =>
        a.bindInTx(
          tx,
          one.assessmentId,
          one.runId,
          randomUUID(),
          incarnationId,
        ),
      );
      expect(
        (
          await first.assessmentRootExecutionSlot.findUniqueOrThrow({
            where: { runId: one.runId },
          })
        ).startedAt,
      ).not.toBeNull();
      await expect(
        first.$transaction((tx) =>
          a.bindInTx(
            tx,
            other.assessmentId,
            one.runId,
            randomUUID(),
            incarnationId,
          ),
        ),
      ).rejects.toThrow();
      await a.release(one);
      await expect(
        first.$transaction((tx) =>
          a.bindInTx(
            tx,
            one.assessmentId,
            one.runId,
            randomUUID(),
            incarnationId,
          ),
        ),
      ).rejects.toThrow();
    });

    it("fences old incarnations and retains live slots across server/controller restart", async () => {
      const one = await enqueue(),
        two = await enqueue(owners[1]);
      await a.reserve(one);
      await a.reserve(two);
      const executionId = randomUUID();
      const original = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: one.assessmentId },
      });
      await first.assessmentRuntimeTurn.create({
        data: {
          id: executionId,
          assessmentId: one.assessmentId,
          threadId: original.threadId,
          boundary: ASSESSMENT_ROOT_BOUNDARY,
          logicalRunId: executionId,
          correlationId: randomUUID(),
          state: AssessmentRuntimeControlState.RUNNING,
          contextJson: { runtimeRunId: one.runId },
        },
      });
      await first.assessmentRuntime.update({
        where: { assessmentId: one.assessmentId },
        data: {
          currentExecutionId: executionId,
          executionState: AgentExecutionState.RUNNING,
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date(Date.now() + 600000),
        },
      });
      const replacement = randomUUID();
      const delayed = {
        hostId: host,
        incarnationId: randomUUID(),
        liveRunIds: [],
        expectedVersion: (await a.registration()).version,
      };
      await b.register({
        hostId: host,
        incarnationId: replacement,
        liveRunIds: [one.runId],
        expectedVersion: delayed.expectedVersion,
      });
      expect((await b.status()).active).toBe(1);
      expect((await b.status()).effective).toBe(0);
      const fenced = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: one.assessmentId },
      });
      expect(fenced.leaseToken).toBeNull();
      expect(fenced.leaseExpiresAt).toBeNull();
      expect(fenced.threadId).toBe(original.threadId);
      expect(fenced.currentExecutionId).toBe(executionId);
      await expect(
        first.$transaction((tx) =>
          a.bindInTx(
            tx,
            one.assessmentId,
            one.runId,
            randomUUID(),
            incarnationId,
          ),
        ),
      ).rejects.toThrow();
      await first.$transaction((tx) =>
        a.bindInTx(tx, one.assessmentId, one.runId, randomUUID(), replacement),
      );
      await expect(a.release(one)).rejects.toThrow();
      await expect(a.reserve(await enqueue())).rejects.toThrow();
      await expect(
        report(a, {
          hostId: host,
          incarnationId,
          liveRunIds: [],
          metrics: metrics(),
        }),
      ).rejects.toThrow();
      expect(
        (
          await first.assessmentRootExecutionSlot.findUniqueOrThrow({
            where: { runId: one.runId },
          })
        ).incarnationId,
      ).toBe(replacement);
      await expect(a.register(delayed)).rejects.toThrow();
      expect((await b.registration()).incarnationId).toBe(replacement);
      await expect(
        a.register({
          hostId: "b".repeat(64),
          incarnationId: randomUUID(),
          liveRunIds: [],
          expectedVersion: (await a.registration()).version,
        }),
      ).rejects.toThrow();
    });

    it("rejects a delayed reconciliation snapshot after a newer admission", async () => {
      const expectedVersion = (await a.registration()).version;
      const one = await enqueue();
      expect((await b.reserve(one)).admitted).toBe(true);
      await expect(
        a.report({
          hostId: host,
          incarnationId,
          expectedVersion,
          liveRunIds: [],
          metrics: metrics(),
        }),
      ).rejects.toThrow();
      expect((await b.status()).active).toBe(1);
      expect(
        (
          await first.assessmentRootExecutionSlot.findUniqueOrThrow({
            where: { runId: one.runId },
          })
        ).releasedAt,
      ).toBeNull();
      await report(a, {
        hostId: host,
        incarnationId,
        liveRunIds: [one.runId],
        metrics: metrics(1),
      });
      expect((await b.status()).active).toBe(1);
    });

    it("uses the durable audited policy even if a later process has an invalid seed environment", async () => {
      const previous = process.env.LCSP_ROOT_CAPACITY_POLICY;
      try {
        process.env.LCSP_ROOT_CAPACITY_POLICY =
          "invalid seed must not override durable authority";
        expect((await b.status()).effective).toBe(2);
      } finally {
        if (previous === undefined)
          delete process.env.LCSP_ROOT_CAPACITY_POLICY;
        else process.env.LCSP_ROOT_CAPACITY_POLICY = previous;
      }
    });

    it("settles only the fenced selected audit whose current physical slot is already released", async () => {
      const source = await first.legalSourceVersion.create({
        data: {
          version: `capacity-source-${suffix}`,
          status: "ACTIVE",
          sourceManifest: {},
        },
      });
      // Use a real, completed preparation origin to satisfy the publication
      // constraint without bypassing it in the capacity-recovery fixture.
      const preparation = await first.ruleSetPreparationRun.create({
        data: {
          idempotencyKey: `capacity-preparation-${suffix}`,
          legalSourceVersionId: source.id,
          requestedBy: owners[0],
          correlationId: `capacity-preparation-${suffix}`,
          executionState: AgentExecutionState.SUCCEEDED,
          startedAt: new Date(),
          completedAt: new Date(),
        },
      });
      const ruleSet = await first.complianceRuleSetVersion.create({
        data: {
          version: `capacity-rules-${suffix}`,
          legalSourceVersionId: source.id,
          preparationRunId: preparation.id,
          lifecycleState: "ACTIVE",
          ruleSetDigest: "b".repeat(64),
          validationOutcome: "PASSED",
          validatedAt: new Date(),
          activatedAt: new Date(),
        },
      });
      await first.assessmentRule.create({
        data: {
          ruleSetVersionId: ruleSet.id,
          assessmentRuleId: "review-selected-rule",
          assessmentRuleVersion: "1",
          concept: "Fixture",
          legalIntent: "Fixture",
          applicabilityGuidance: "Fixture",
          criteria: [],
          contract: {},
          sourceFingerprint: "a".repeat(64),
          contentDigest: "b".repeat(64),
          ordinal: 0,
        },
      });
      const released = await enqueueHumanReview({
        selected: true,
        pinnedRuleSetId: ruleSet.id,
      });
      const running = await enqueueHumanReview({
        selected: true,
        answered: true,
        pinnedRuleSetId: ruleSet.id,
      });
      // Reproduce a lost /finish after physical release. A valid lease still protects
      // its turn, while an expired lease must be fenced without blocking other audits.
      const lost = await enqueueHumanReview({
        selected: true,
        pinnedRuleSetId: ruleSet.id,
      });
      for (const fixture of [released, running, lost]) {
        const { assessmentId, runId } = fixture.reservation;
        await first.assessment.update({
          where: { id: assessmentId },
          data: { lifecycleState: AssessmentLifecycleState.ACTIVE },
        });
        await first.assessmentRuntime.update({
          where: { assessmentId },
          data: {
            executionState: AgentExecutionState.RUNNING,
            leaseToken: fixture === lost ? randomUUID() : null,
            leaseExpiresAt:
              fixture === lost ? new Date(Date.now() + 600_000) : null,
          },
        });
        await first.assessmentCase.update({
          where: { assessmentId },
          data: { auditRequestRevision: 1 },
        });
        await first.assessmentRuleAuditRequest.update({
          where: { requestId: fixture.auditRequestId! },
          data: { status: RULE_AUDIT_STATUSES.RUNNING },
        });
        await first.assessmentRuntimeTurn.update({
          where: { id: fixture.turnId },
          data: {
            state: AssessmentRuntimeControlState.RUNNING,
            contextJson: { ...fixture.contextJson, runtimeRunId: runId },
          },
        });
        const command =
          await first.assessmentRootAdmissionRequest.findFirstOrThrow({
            where: { assessmentId },
            orderBy: { requestedAt: "desc" },
          });
        // Seed a coherent historical slot using one explicit instant.
        // The database default would otherwise admit after the precomputed
        // release timestamp and reject the fixture's chronology.
        const slotAt = new Date(
          Math.max(Date.now(), command.requestedAt.getTime()),
        );
        await first.assessmentRootExecutionSlot.create({
          data: {
            assessmentId,
            runId,
            incarnationId,
            commandId: command.commandId,
            requestedAt: command.requestedAt,
            admittedAt: slotAt,
            startedAt: slotAt,
            releasedAt: fixture === running ? null : slotAt,
          },
        });
      }

      await report(b, {
        hostId: host,
        incarnationId,
        liveRunIds: [running.reservation.runId],
        metrics: metrics(1),
      });

      const after = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: released.reservation.assessmentId },
      });
      expect(after.executionState).toBe(AgentExecutionState.FAILED);
      expect(after.checkpointId).toBe(released.checkpointId);
      expect(
        (
          await first.assessmentRuleAuditRequest.findUniqueOrThrow({
            where: { requestId: released.auditRequestId! },
          })
        ).status,
      ).toBe(RULE_AUDIT_STATUSES.FAILED);
      expect(
        (
          await first.assessmentRuntimeTurn.findUniqueOrThrow({
            where: { id: released.turnId },
          })
        ).state,
      ).toBe(AssessmentRuntimeControlState.COMPLETED);
      expect(
        (
          await first.assessmentRuleAuditRequest.findUniqueOrThrow({
            where: { requestId: running.auditRequestId! },
          })
        ).status,
      ).toBe(RULE_AUDIT_STATUSES.RUNNING);
      expect(
        await first.assessmentHumanRequest.count({
          where: { assessmentId: released.reservation.assessmentId },
        }),
      ).toBe(1);
      const lostId = lost.reservation.assessmentId;
      const before = await first.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId: lostId },
      });
      expect(before.executionState).toBe(AgentExecutionState.RUNNING);
      expect(before.leaseToken).not.toBeNull();
      const next = await enqueue(owners[0], 0);
      const admitted = await a.reserve(next);
      if (admitted.admitted) await a.release(next);
      await first.assessmentRuntime.update({
        where: { assessmentId: lostId },
        data: { leaseExpiresAt: new Date(Date.now() - 60_000) },
      });
      await report(b, {
        hostId: host,
        incarnationId,
        liveRunIds: [running.reservation.runId],
        metrics: metrics(1),
      });
      expect(
        await first.assessmentRuntime.findUniqueOrThrow({
          where: { assessmentId: lostId },
        }),
      ).toMatchObject({
        executionState: AgentExecutionState.FAILED,
        checkpointId: lost.checkpointId,
        leaseToken: null,
        leaseExpiresAt: null,
      });
      // The helper also seeds an older command. Only this turn's command may be retired.
      const closed =
        await first.assessmentRootAdmissionRequest.findUniqueOrThrow({
          where: { commandId: lost.commandId },
        });
      expect(closed.completedAt).not.toBeNull();
      expect(
        await first.assessmentRootAdmissionRequest.count({
          where: { assessmentId: lostId, completedAt: null },
        }),
      ).toBe(1);
      expect(admitted.admitted).toBe(true);
      await first.complianceRuleSetVersion.update({
        where: { id: ruleSet.id },
        data: { lifecycleState: "SUPERSEDED", supersededAt: new Date() },
      });
      await first.legalSourceVersion.update({
        where: { id: source.id },
        data: { status: "SUPERSEDED" },
      });
    });

    it("recovers a lost release receipt using the consistent live-run snapshot", async () => {
      const one = await enqueue();
      await a.reserve(one);
      await new Promise((resolve) => setTimeout(resolve, 2));
      await report(b, {
        hostId: host,
        incarnationId,
        liveRunIds: [],
        metrics: metrics(),
      });
      expect((await a.status()).active).toBe(0);
      expect((await a.status()).recoveredSlots).toBe(1);
    });

    it("idempotently reattaches a reserved run and ACKs consumed/superseded command duplicates", async () => {
      const one = await enqueue();
      expect((await a.reserve(one)).admitted).toBe(true);
      expect((await b.reserve(one)).admitted).toBe(true);
      expect((await a.status()).active).toBe(1);
      await first.$transaction((tx) =>
        a.bindInTx(
          tx,
          one.assessmentId,
          one.runId,
          randomUUID(),
          incarnationId,
        ),
      );
      await first.assessmentRuntime.update({
        where: { assessmentId: one.assessmentId },
        data: { executionState: AgentExecutionState.SUCCEEDED },
      });
      await a.release(one);
      expect(await b.reserve({ ...one, runId: randomUUID() })).toMatchObject({
        admitted: false,
        obsolete: true,
      });
      const nextKey = `${one.commandKey}:continue`;
      await first.outboxMessage.create({
        data: {
          id: randomUUID(),
          aggregateType: OutboxAggregateType.ASSESSMENT,
          aggregateId: one.assessmentId,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          payload: { idempotencyKey: nextKey },
        },
      });
      expect(await b.reserve({ ...one, runId: randomUUID() })).toMatchObject({
        admitted: false,
        obsolete: true,
      });
      expect(
        (await b.reserve({ ...one, runId: randomUUID(), commandKey: nextKey }))
          .admitted,
      ).toBe(true);
    });

    it("retains durable retry eligibility after an unsettled execution crashes", async () => {
      const one = await enqueue();
      await a.reserve(one);
      await first.$transaction((tx) =>
        a.bindInTx(
          tx,
          one.assessmentId,
          one.runId,
          randomUUID(),
          incarnationId,
        ),
      );
      await first.assessmentRuntime.update({
        where: { assessmentId: one.assessmentId },
        data: {
          executionState: AgentExecutionState.RUNNING,
          currentExecutionId: randomUUID(),
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date(Date.now() - 100000),
        },
      });
      await a.release(one);
      const retried = { ...one, runId: randomUUID() };
      expect((await b.reserve(retried)).admitted).toBe(true);
      expect((await a.status()).active).toBe(1);
      expect(
        (
          await first.assessmentRootAdmissionRequest.findUniqueOrThrow({
            where: { commandId: `fixture-command:${one.assessmentId}` },
          })
        ).completedAt,
      ).toBeNull();
    });

    it("re-admits expired human-interrupt recovery only after physical termination", async () => {
      const one = await enqueue();
      await a.reserve(one);
      await first.$transaction((tx) =>
        a.bindInTx(
          tx,
          one.assessmentId,
          one.runId,
          randomUUID(),
          incarnationId,
        ),
      );
      await first.assessment.update({
        where: { id: one.assessmentId },
        data: { lifecycleState: AssessmentLifecycleState.WAITING_FOR_HUMAN },
      });
      await first.assessmentRuntime.update({
        where: { assessmentId: one.assessmentId },
        data: {
          executionState: AgentExecutionState.RUNNING,
          currentExecutionId: randomUUID(),
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date(Date.now() - 100000),
        },
      });
      const recovery = { ...one, runId: randomUUID() };
      expect(await b.reserve(recovery)).toMatchObject({
        admitted: false,
        reason: Reasons.held,
      });
      await a.release(one);
      expect((await b.reserve(recovery)).admitted).toBe(true);
    });

    it("evaluates freshness after slow database measurements without treating their sample as future-dated", async () => {
      const instrumented = a as unknown as {
        measurements: (
          tx: Prisma.TransactionClient,
          runtime: RootCapacityRuntimeMetrics,
        ) => Promise<RootCapacityDatabaseMetrics>;
      };
      const measure = instrumented.measurements.bind(
        a,
      ) as typeof instrumented.measurements;
      instrumented.measurements = async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, 6000));
        return measure(...args);
      };
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        const result = await report(a, {
          hostId: host,
          incarnationId,
          liveRunIds: [],
          metrics: metrics(),
        });
        expect(result.effective).toBe(2);
        expect(result.reason).not.toBe(Reasons.stale);
        expect((await b.reserve(await enqueue())).admitted).toBe(true);
      } finally {
        instrumented.measurements = measure;
      }
    });

    it("withholds admission on stale telemetry and preserves audited versioned manual rollback", async () => {
      const one = await enqueue();
      const current = await a.status();
      await a.control(
        {
          expectedVersion: current.version,
          policy: { ...policy, emergencyDisabled: true },
          reason: "Emergency integration control",
        },
        owners[0],
      );
      expect((await a.status()).effective).toBe(0);
      expect((await b.reserve(one)).admitted).toBe(false);
      await expect(
        b.control(
          {
            expectedVersion: current.version,
            policy,
            reason: "Conflicting old operator state",
          },
          owners[0],
        ),
      ).rejects.toThrow();
      const emergency = await a.status();
      await b.control(
        {
          expectedVersion: emergency.version,
          policy,
          reason: "Return to known bounded two",
        },
        owners[0],
      );
      await new Promise((resolve) => setTimeout(resolve, 2));
      await report(a, {
        hostId: host,
        incarnationId,
        liveRunIds: [],
        metrics: metrics(),
      });
      expect((await a.status()).effective).toBe(2);
      await first.assessmentRootCapacity.update({
        where: { id: ROOT_CAPACITY_ID },
        data: { reportedAt: new Date(Date.now() - 120000) },
      });
      expect(await b.reserve(one)).toMatchObject({
        admitted: false,
        reason: Reasons.stale,
      });
      expect(
        (await a.status()).history.some(
          (h) => h.operatorReason === "Return to known bounded two",
        ),
      ).toBe(true);
    });

    it("authenticates/validates the real HTTP protocol and keeps problem HTTP status consistent", async () => {
      const server = app.getHttpServer();
      const missing = await request(server)
        .post("/internal/assessment-root-capacity/reserve")
        .send({});
      expect(missing.status).toBe(401);
      expect(missing.body).toMatchObject({
        ok: false,
        problem: { status: 401 },
      });
      const invalid = await request(server)
        .post("/internal/assessment-root-capacity/reserve")
        .set("x-worker-api-key", workerKey)
        .send({});
      expect(invalid.status).toBe(422);
      expect(invalid.body).toMatchObject({
        ok: false,
        problem: { status: 422 },
      });
      const one = await enqueue();
      const response = await request(server)
        .post("/internal/assessment-root-capacity/reserve")
        .set("x-worker-api-key", workerKey)
        .send(one);
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        ok: true,
        data: { admitted: true },
      });
    });
  },
);
