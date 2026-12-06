import { ASSESSMENT_EVENT_TYPES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DISCOVERY_COMMAND_TYPES,
  ASSESSMENT_ROOT_COMMAND_TYPES,
} from "@lcsp/contracts/assessment-domain";
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_STATUSES,
} from "@lcsp/contracts/outbox";
import { randomUUID } from "node:crypto";
import {
  AssessmentDiscoveryRunStatus,
  AssessmentLifecycleState,
  type Prisma,
} from "@prisma/client";

import { PrismaService } from "../src/infrastructure/prisma/prisma.service.js";
import { OutboxRepository } from "../src/platform/outbox/outbox.repository.js";
import {
  TEST_DATABASE_URL,
  pushPrismaSchema,
} from "./support/auth-workspace-test-helpers.js";

describe("OutboxRepository (e2e, real Postgres)", () => {
  let prisma: PrismaService;
  let repository: OutboxRepository;

  beforeAll(() => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    pushPrismaSchema();
    prisma = new PrismaService();
    repository = new OutboxRepository(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.outboxMessage.deleteMany();
  });

  function seed(
    overrides: Partial<
      Parameters<typeof prisma.outboxMessage.create>[0]["data"]
    > = {},
  ) {
    return prisma.outboxMessage.create({
      data: {
        id: randomUUID(),
        aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
        aggregateId: randomUUID(),
        eventType: ASSESSMENT_EVENT_TYPES.createdOutbox,
        payload: { foo: "bar" },
        ...overrides,
      },
    });
  }

  it("T07: excludes dlq, published, and not-yet-due failed rows from the pending batch", async () => {
    const pending = await seed();
    await seed({ status: OUTBOX_STATUSES.dlq });
    await seed({ status: OUTBOX_STATUSES.published, publishedAt: new Date() });
    await seed({
      status: OUTBOX_STATUSES.failed,
      nextAttemptAt: new Date(Date.now() + 60_000),
    });

    const ids = await repository.withPendingBatch(10, (messages) =>
      Promise.resolve(messages.map((m) => m.id)),
    );

    expect(ids).toEqual([pending.id]);
  });

  it("does not publish a future UTC retry under a non-UTC database session timezone", async () => {
    await seed({
      status: OUTBOX_STATUSES.failed,
      nextAttemptAt: new Date(Date.now() + 60 * 60_000),
    });

    // Reproduce production-like non-UTC PostgreSQL connection configuration.
    // The transaction wrapper applies SET LOCAL on the same DB connection
    // before the outbox repository makes its eligibility query.
    const timezonePrisma = {
      $transaction: async <T>(
        callback: (tx: Prisma.TransactionClient) => Promise<T>,
      ): Promise<T> =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'Pacific/Auckland'");
          return callback(tx);
        }),
    } as unknown as PrismaService;
    const timezoneRepository = new OutboxRepository(timezonePrisma);

    const ids = await timezoneRepository.withPendingBatch(10, (messages) =>
      Promise.resolve(messages.map((message) => message.id)),
    );

    expect(ids).toBeNull();
  });

  it("recovers the latest published Root and retries it independently of Discovery", async () => {
    const ownerId = randomUUID();
    const assessmentId = randomUUID();
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `${ownerId}@example.test`,
        passwordHash: "fixture",
        emailVerified: true,
        failedLoginCount: 0,
      },
    });
    try {
      await prisma.assessment.create({
        data: {
          id: assessmentId,
          name: "Discovery delivery fixture",
          ownerId,
          lifecycleState: AssessmentLifecycleState.ACTIVE,
          domainCase: { create: {} },
        },
      });
      const publishedAt = new Date(Date.now() - 10 * 60_000);
      const runId = randomUUID();
      await prisma.assessmentDiscoveryRun.create({
        data: {
          runId,
          assessmentId,
          requestedBy: ownerId,
          idempotencyKey: runId,
          requestDigest: "fixture",
          repositorySnapshotId: "snapshot",
          repositoryId: "repository",
          repositoryCommit: "a".repeat(40),
          repositoryScanJobId: "scan",
          threadId: runId,
        },
      });
      const discovery = {
        aggregateId: assessmentId,
        eventType: ASSESSMENT_DISCOVERY_COMMAND_TYPES.DISCOVERY_REQUESTED,
        status: OUTBOX_STATUSES.published,
        publishedAt,
        payload: { assessmentId, runId },
      };
      const command = await seed(discovery);
      // A confirmed Root publication may still lack any physical admission receipt.
      const root = await seed({
        ...discovery,
        eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
        publishedAt: new Date(Date.now() - 6_000),
      });
      await prisma.assessmentRootAdmissionRequest.create({
        data: { commandId: root.id, assessmentId },
      });
      const admittedRoot = await seed({
        ...discovery,
        eventType: root.eventType,
        // A newer Root command supersedes an older one regardless of its admission receipt.
        createdAt: new Date(root.createdAt.getTime() - 1000),
      });
      await prisma.assessmentRootAdmissionRequest.create({
        data: {
          commandId: admittedRoot.id,
          assessmentId,
          admittedRunId: randomUUID(),
        },
      });
      await seed({ ...discovery, publishedAt: new Date() });
      await seed({ ...discovery, aggregateId: randomUUID() });
      const ids = await repository.withPendingBatch(
        10,
        async (messages, tx) => {
          for (const message of messages) {
            await repository.markPublished(tx, message.id, new Date(), true);
          }
          return messages.map((message) => message.id);
        },
      );
      expect(ids?.sort()).toEqual([command.id, root.id].sort());
      expect(
        await repository.withPendingBatch(10, (messages) =>
          Promise.resolve(messages),
        ),
      ).toBeNull();

      // Both confirmations are old again; only Root can retry after its one-minute delay.
      await prisma.outboxMessage.updateMany({
        where: { id: { in: [command.id, root.id] } },
        data: { publishedAt },
      });
      expect(
        await repository.withPendingBatch(10, (messages) =>
          Promise.resolve(messages.map((message) => message.id)),
        ),
      ).toEqual([root.id]);

      await prisma.assessmentDiscoveryRun.update({
        where: { runId },
        data: {
          status: AssessmentDiscoveryRunStatus.RUNNING,
          startedAt: new Date(),
        },
      });
      await seed(discovery);
      // Cancellation leaves no authority to recover an unadmitted audit.
      await prisma.assessment.update({
        where: { id: assessmentId },
        data: { lifecycleState: AssessmentLifecycleState.CANCELLED },
      });
      const cancelledRoot = await seed({
        ...discovery,
        eventType: root.eventType,
      });
      await prisma.assessmentRootAdmissionRequest.create({
        data: { commandId: cancelledRoot.id, assessmentId },
      });
      expect(
        await repository.withPendingBatch(10, (messages) =>
          Promise.resolve(messages),
        ),
      ).toBeNull();
    } finally {
      await prisma.assessment.deleteMany({ where: { id: assessmentId } });
      await prisma.user.delete({ where: { id: ownerId } });
    }
  });

  it("retries a failed row once its scheduled retry time is due", async () => {
    const dueRetry = await seed({
      status: OUTBOX_STATUSES.failed,
      attempts: 1,
      lastAttemptAt: new Date(Date.now() - 2_000),
      nextAttemptAt: new Date(Date.now() - 1_000),
    });

    const ids = await repository.withPendingBatch(10, (messages) =>
      Promise.resolve(messages.map((message) => message.id)),
    );

    expect(ids).toEqual([dueRetry.id]);
  });

  it("orders pending rows by createdAt ascending", async () => {
    const older = await seed({ createdAt: new Date("2026-01-01T00:00:00Z") });
    const newer = await seed({ createdAt: new Date("2026-01-02T00:00:00Z") });

    const ids = await repository.withPendingBatch(10, (messages) =>
      Promise.resolve(messages.map((m) => m.id)),
    );

    expect(ids).toEqual([older.id, newer.id]);
  });

  it("T05: SKIP LOCKED prevents two concurrent batches from claiming the same row", async () => {
    const message = await seed();

    let lockAcquired!: () => void;
    const lockAcquiredPromise = new Promise<void>((resolve) => {
      lockAcquired = resolve;
    });

    const claimAndHold = (delayMs: number, onAcquired?: () => void) =>
      repository.withPendingBatch(1, async (messages) => {
        if (onAcquired) onAcquired();
        const claimedIds = messages.map((m) => m.id);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return claimedIds;
      });

    const firstPromise = claimAndHold(300, lockAcquired);

    // Wait until the first transaction has definitively acquired the row lock
    await lockAcquiredPromise;

    const secondPromise = claimAndHold(0);

    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    const claimedByFirst = first ?? [];
    const claimedBySecond = second ?? [];

    // Exactly one of the two concurrent transactions should have claimed the row;
    // the other must see it as locked (skip) and get nothing.
    const totalClaims = claimedByFirst.length + claimedBySecond.length;
    expect(totalClaims).toBe(1);
    expect([...claimedByFirst, ...claimedBySecond]).toEqual([message.id]);
  });
});
