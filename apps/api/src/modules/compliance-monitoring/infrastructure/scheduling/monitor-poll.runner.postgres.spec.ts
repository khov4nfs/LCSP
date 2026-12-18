import { fakeComplianceOutbox } from "../../../../../test/support/compliance-outbox-fake.js";
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "node:crypto";
import { REASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  createComplianceMonitorRequestSchema,
} from "@lcsp/contracts/compliance-monitoring";

import { incrementalReassessmentPostgresFixture } from "../../../../../test/support/incremental-reassessment-postgres.js";
import {
  toPrismaComplianceChangeEventKind,
  toPrismaComplianceChangeEventState,
  toPrismaComplianceFreshnessStatus,
  toPrismaComplianceMonitorPauseReason,
  toPrismaComplianceMonitorRepositoryState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { CreateComplianceMonitorCommand } from "../../application/commands/create-compliance-monitor/create-compliance-monitor.command.js";
import { CreateComplianceMonitorHandler } from "../../application/commands/create-compliance-monitor/create-compliance-monitor.handler.js";
import type { ChangeEventPlannerService } from "../../application/services/change-event-planner.service.js";
import { FreshnessProjectorService } from "../../application/services/freshness-projector.service.js";
import {
  OBSERVATION_OUTCOMES,
  RepositoryHeadObserverService,
} from "../../application/services/repository-head-observer.service.js";
import type { RepositoryRevisionResolver } from "../../../github-integration/application/services/repository-revision-resolver.service.js";
import type { ComplianceMonitoringOptions } from "../../config/compliance-monitoring.config.js";
import { MonitorPollRunner } from "./monitor-poll.runner.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
const disposable =
  url.hostname === "127.0.0.1" &&
  url.username === "postgres" &&
  url.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  url.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/u.test(url.pathname);

const POLL_MS = 15 * 60 * 1000;
const NOW = new Date("2026-12-18T10:00:00.000Z");
const FAR_FUTURE = new Date("2099-01-01T00:00:00.000Z");
const OPTIONS: ComplianceMonitoringOptions = {
  enabled: true,
  pollIntervalMs: POLL_MS,
  settleMs: 10 * 60 * 1000,
  batchSize: 20,
  failureThreshold: 5,
};

(disposable ? describe : describe.skip)(
  "monitor poll claim on PostgreSQL",
  () => {
    const prisma = new PrismaService();
    const observer = {
      observe: jest.fn(),
    } as unknown as RepositoryHeadObserverService;
    // Planning is covered by the planner specs; these tests only exercise claiming and promotion.
    const planner = {
      plan: jest.fn(),
    } as unknown as ChangeEventPlannerService;
    const runner = (options: Partial<ComplianceMonitoringOptions> = {}) =>
      new MonitorPollRunner(
        prisma,
        observer,
        { ...OPTIONS, ...options },
        planner,
        // Claim and coalescing tests seed no reassessment runs.
        { reconcile: jest.fn() } as never,
        { sweep: jest.fn() } as never,
      );

    beforeAll(async () => {
      // Park monitors left by other specs so only the rows created here can be due.
      await prisma.complianceMonitorRepository.updateMany({
        data: { nextCheckAt: FAR_FUTURE },
      });
    });
    afterAll(async () => prisma.$disconnect());

    /** Creates a monitor on a fresh baseline and returns its id with its single repository key. */
    async function monitor(): Promise<{ id: string; ownerId: string }> {
      const fixture = await incrementalReassessmentPostgresFixture(prisma);
      const created = await new CreateComplianceMonitorHandler(prisma).execute(
        new CreateComplianceMonitorCommand(
          fixture.ownerId,
          createComplianceMonitorRequestSchema.parse({
            baselineAssessmentId: fixture.baseId,
            repositories: [{ repositoryKey: "repo", branch: "main" }],
          }),
          randomUUID(),
        ),
      );
      return { id: created.id, ownerId: fixture.ownerId };
    }
    const due = (monitorId: string, nextCheckAt: Date) =>
      prisma.complianceMonitorRepository.updateMany({
        where: { monitorId },
        data: { nextCheckAt },
      });

    it("never hands the same repository to two runners that claim at the same time", async () => {
      const monitors = await Promise.all([monitor(), monitor(), monitor()]);
      for (const [index, { id }] of monitors.entries()) {
        await due(id, new Date(NOW.getTime() - (index + 1) * 1000));
      }
      const ids = new Set(monitors.map((m) => m.id));

      const [a, b] = await Promise.all([
        runner({ batchSize: 2 }).claimDue(NOW),
        runner({ batchSize: 2 }).claimDue(NOW),
      ]);

      const claimed = [...a, ...b].filter((row) => ids.has(row.monitorId));
      expect(new Set(claimed.map((row) => row.monitorId)).size).toBe(
        claimed.length,
      );
      expect(claimed.length).toBeGreaterThanOrEqual(2);
      expect(claimed.length).toBeLessThanOrEqual(3);
      expect(a.length).toBeLessThanOrEqual(2);
      expect(b.length).toBeLessThanOrEqual(2);

      // A follow-up claim picks up whatever the first two left, and only that.
      const rest = (await runner().claimDue(NOW)).filter((row) =>
        ids.has(row.monitorId),
      );
      expect(
        new Set([...claimed, ...rest].map((row) => row.monitorId)),
      ).toEqual(ids);
      expect(claimed.length + rest.length).toBe(3);
    });

    it("claims the oldest due rows first, within the batch size, and leases them for one poll interval", async () => {
      const [oldest, middle, newest] = await Promise.all([
        monitor(),
        monitor(),
        monitor(),
      ]);
      await due(oldest.id, new Date(NOW.getTime() - 3000));
      await due(middle.id, new Date(NOW.getTime() - 2000));
      await due(newest.id, new Date(NOW.getTime() - 1000));

      const claimed = await runner({ batchSize: 2 }).claimDue(NOW);

      expect(claimed.map((row) => row.monitorId)).toEqual([
        oldest.id,
        middle.id,
      ]);
      expect(claimed[0]).toMatchObject({
        ownerId: oldest.ownerId,
        repositoryKey: "repo",
        branch: "main",
        repositoryFullName: "fixture/repo",
        baselineCommit: "a".repeat(40),
      });
      const leased = await prisma.complianceMonitorRepository.findFirstOrThrow({
        where: { monitorId: oldest.id },
      });
      expect(leased.nextCheckAt).toEqual(new Date(NOW.getTime() + POLL_MS));
      // The row left behind is still due.
      const stillDue =
        await prisma.complianceMonitorRepository.findFirstOrThrow({
          where: { monitorId: newest.id },
        });
      expect(stillDue.nextCheckAt.getTime()).toBeLessThan(NOW.getTime());
      await due(newest.id, FAR_FUTURE);
    });

    it("ignores disabled, paused, git-unwatching, inactive and not-yet-due rows", async () => {
      const [disabled, paused, unwatching, inactive, early, eligible] =
        await Promise.all([
          monitor(),
          monitor(),
          monitor(),
          monitor(),
          monitor(),
          monitor(),
        ]);
      const past = new Date(NOW.getTime() - 1000);
      for (const m of [disabled, paused, unwatching, inactive, eligible]) {
        await due(m.id, past);
      }
      await due(early.id, new Date(NOW.getTime() + 1000));
      await prisma.complianceMonitor.update({
        where: { id: disabled.id },
        data: { enabled: false },
      });
      await prisma.complianceMonitor.update({
        where: { id: paused.id },
        data: {
          pausedReason: toPrismaComplianceMonitorPauseReason(
            COMPLIANCE_MONITOR_PAUSE_REASONS.CIRCUIT_OPEN,
          ),
        },
      });
      await prisma.complianceMonitor.update({
        where: { id: unwatching.id },
        data: { monitorGitChanges: false },
      });
      await prisma.complianceMonitorRepository.updateMany({
        where: { monitorId: inactive.id },
        data: {
          state: toPrismaComplianceMonitorRepositoryState(
            COMPLIANCE_MONITOR_REPOSITORY_STATES.ACCESS_LOST,
          ),
        },
      });
      const mine = new Set(
        [disabled, paused, unwatching, inactive, early, eligible].map(
          (m) => m.id,
        ),
      );

      const claimed = (await runner().claimDue(NOW)).filter((row) =>
        mine.has(row.monitorId),
      );

      expect(claimed.map((row) => row.monitorId)).toEqual([eligible.id]);
    });

    it("records a change, settles it and pauses on lost access against the real tables", async () => {
      const m = await monitor();
      const head = "b".repeat(40);
      const resolveForReassessment =
        jest.fn<(input: unknown) => Promise<{ commitSha: string }>>();
      resolveForReassessment.mockResolvedValue({ commitSha: head });
      const real = new RepositoryHeadObserverService(
        prisma,
        { resolveForReassessment } as unknown as RepositoryRevisionResolver,
        new FreshnessProjectorService(),
        // Keep notification delivery in memory while exercising the real enqueuer.
        fakeComplianceOutbox().notifier,
        OPTIONS,
      );
      await due(m.id, new Date(NOW.getTime() - 1000));
      const [claim] = (await runner().claimDue(NOW)).filter(
        (row) => row.monitorId === m.id,
      );
      if (!claim) throw new Error("expected the monitor to be claimed");

      await expect(real.observe(claim, NOW)).resolves.toBe(
        OBSERVATION_OUTCOMES.CHANGE_RECORDED,
      );
      const created = await prisma.complianceChangeEvent.findFirstOrThrow({
        where: { monitorId: m.id },
      });
      expect(created).toMatchObject({
        ownerId: m.ownerId,
        state: toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
        ),
        payload: {
          repositories: {
            repo: { baseCommit: "a".repeat(40), targetCommit: head },
          },
        },
      });
      const afterChange = await prisma.complianceMonitor.findFirstOrThrow({
        where: { id: m.id },
      });
      expect(afterChange.freshnessStatus).toBe(
        toPrismaComplianceFreshnessStatus(
          COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED,
        ),
      );

      const settledAt = new Date(NOW.getTime() + OPTIONS.settleMs);
      await expect(real.observe(claim, settledAt)).resolves.toBe(
        OBSERVATION_OUTCOMES.CHANGE_SETTLED,
      );
      expect(
        (
          await prisma.complianceChangeEvent.findFirstOrThrow({
            where: { monitorId: m.id },
          })
        ).state,
      ).toBe(
        toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.READY,
        ),
      );

      resolveForReassessment.mockRejectedValueOnce(
        problemException(
          REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST,
          "cid",
          { status: 409 },
        ),
      );
      await expect(real.observe(claim, settledAt)).resolves.toBe(
        OBSERVATION_OUTCOMES.ACCESS_LOST,
      );
      const paused = await prisma.complianceMonitor.findFirstOrThrow({
        where: { id: m.id },
        include: { repositories: true },
      });
      expect(paused).toMatchObject({
        enabled: false,
        pausedReason: toPrismaComplianceMonitorPauseReason(
          COMPLIANCE_MONITOR_PAUSE_REASONS.REPOSITORY_ACCESS_LOST,
        ),
        freshnessStatus: toPrismaComplianceFreshnessStatus(
          COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE,
        ),
      });
      expect(paused.repositories[0]?.state).toBe(
        toPrismaComplianceMonitorRepositoryState(
          COMPLIANCE_MONITOR_REPOSITORY_STATES.ACCESS_LOST,
        ),
      );
    });

    it("promotes only settled COALESCING events of monitors that are still watching", async () => {
      const [settled, open, disabled] = await Promise.all([
        monitor(),
        monitor(),
        monitor(),
      ]);
      await prisma.complianceMonitor.update({
        where: { id: disabled.id },
        data: { enabled: false },
      });
      const event = (m: { id: string; ownerId: string }, settleAt: Date) =>
        prisma.complianceChangeEvent.create({
          data: {
            monitorId: m.id,
            ownerId: m.ownerId,
            kind: toPrismaComplianceChangeEventKind(
              COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
            ),
            state: toPrismaComplianceChangeEventState(
              COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
            ),
            dedupeKey: `k:${m.id}`,
            payload: { repositories: {} },
            settleAt,
          },
        });
      const settledEvent = await event(settled, new Date(NOW.getTime() - 1));
      const openEvent = await event(open, new Date(NOW.getTime() + 1000));
      const disabledEvent = await event(disabled, new Date(NOW.getTime() - 1));

      const promoted = await runner().promoteSettledEvents(NOW);

      expect(promoted).toBeGreaterThanOrEqual(1);
      const states = await prisma.complianceChangeEvent.findMany({
        where: {
          id: { in: [settledEvent.id, openEvent.id, disabledEvent.id] },
        },
        select: { id: true, state: true },
      });
      const stateOf = (id: string) => states.find((s) => s.id === id)?.state;
      expect(stateOf(settledEvent.id)).toBe(
        toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.READY,
        ),
      );
      expect(stateOf(openEvent.id)).toBe(
        toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
        ),
      );
      expect(stateOf(disabledEvent.id)).toBe(
        toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
        ),
      );
    });
  },
);
