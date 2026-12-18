import { afterAll, describe, expect, it } from "@jest/globals";
import { randomUUID } from "node:crypto";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITORING_ERROR_CODES,
  createComplianceMonitorRequestSchema,
  type CreateComplianceMonitorRequest,
} from "@lcsp/contracts/compliance-monitoring";
import type { HttpException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { incrementalReassessmentPostgresFixture } from "../../../../test/support/incremental-reassessment-postgres.js";
import {
  toPrismaComplianceChangeEventKind,
  toPrismaComplianceChangeEventState,
} from "../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../infrastructure/prisma/prisma.service.js";
import { CreateComplianceMonitorCommand } from "./commands/create-compliance-monitor/create-compliance-monitor.command.js";
import { CreateComplianceMonitorHandler } from "./commands/create-compliance-monitor/create-compliance-monitor.handler.js";
import { PauseComplianceMonitorCommand } from "./commands/pause-compliance-monitor/pause-compliance-monitor.command.js";
import { PauseComplianceMonitorHandler } from "./commands/pause-compliance-monitor/pause-compliance-monitor.handler.js";
import { ResumeComplianceMonitorCommand } from "./commands/resume-compliance-monitor/resume-compliance-monitor.command.js";
import { ResumeComplianceMonitorHandler } from "./commands/resume-compliance-monitor/resume-compliance-monitor.handler.js";
import { UpdateComplianceMonitorCommand } from "./commands/update-compliance-monitor/update-compliance-monitor.command.js";
import { UpdateComplianceMonitorHandler } from "./commands/update-compliance-monitor/update-compliance-monitor.handler.js";
import { FreshnessProjectorService } from "./services/freshness-projector.service.js";
import { GetComplianceMonitorHandler } from "./queries/get-compliance-monitor/get-compliance-monitor.handler.js";
import { GetComplianceMonitorQuery } from "./queries/get-compliance-monitor/get-compliance-monitor.query.js";
import { ListComplianceMonitorsHandler } from "./queries/list-compliance-monitors/list-compliance-monitors.handler.js";
import { ListComplianceMonitorsQuery } from "./queries/list-compliance-monitors/list-compliance-monitors.query.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
const disposable =
  url.hostname === "127.0.0.1" &&
  url.username === "postgres" &&
  url.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  url.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/u.test(url.pathname);

async function problemOf(
  work: Promise<unknown>,
): Promise<{ status: number; code: string }> {
  try {
    await work;
  } catch (error: unknown) {
    const exception = error as HttpException;
    const body = exception.getResponse() as { problem: { code: string } };
    return { status: exception.getStatus(), code: body.problem.code };
  }
  throw new Error("expected the call to fail");
}

(disposable ? describe : describe.skip)(
  "compliance monitor subscription on PostgreSQL",
  () => {
    const prisma = new PrismaService();
    afterAll(async () => prisma.$disconnect());

    const create = (
      ownerId: string,
      baselineAssessmentId: string,
      request: Partial<CreateComplianceMonitorRequest> = {},
    ) =>
      new CreateComplianceMonitorHandler(prisma).execute(
        new CreateComplianceMonitorCommand(
          ownerId,
          createComplianceMonitorRequestSchema.parse({
            baselineAssessmentId,
            repositories: [{ repositoryKey: "repo", branch: "main" }],
            ...request,
          }),
          randomUUID(),
        ),
      );

    it("creates a monitor with its repository, enforces one monitor per baseline and isolates tenants", async () => {
      const fixture = await incrementalReassessmentPostgresFixture(prisma);
      const intruder = randomUUID();
      await prisma.user.create({
        data: {
          id: intruder,
          email: `${intruder}@example.test`,
          passwordHash: "x",
          emailVerified: true,
          failedLoginCount: 0,
        },
      });

      const monitor = await create(fixture.ownerId, fixture.baseId);
      expect(monitor).toMatchObject({
        baselineAssessmentId: fixture.baseId,
        executionPolicy: COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY,
        freshness: { status: COMPLIANCE_FRESHNESS_STATUSES.CURRENT },
        repositories: [
          expect.objectContaining({
            repositoryKey: "repo",
            repositoryFullName: "fixture/repo",
            branch: "main",
            baselineCommit: "a".repeat(40),
          }),
        ],
      });

      // A second monitor for the same baseline is refused.
      await expect(
        problemOf(create(fixture.ownerId, fixture.baseId)),
      ).resolves.toEqual({
        status: 409,
        code: COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_ALREADY_EXISTS,
      });
      expect(
        await prisma.complianceMonitor.count({
          where: { baselineAssessmentId: fixture.baseId },
        }),
      ).toBe(1);

      // Another tenant can neither attach to the assessment nor read the monitor.
      await expect(
        problemOf(create(intruder, fixture.baseId)),
      ).resolves.toEqual({
        status: 404,
        code: ASSESSMENT_ERROR_CODES.notFound,
      });
      await expect(
        problemOf(
          new GetComplianceMonitorHandler(prisma).execute(
            new GetComplianceMonitorQuery(intruder, monitor.id, randomUUID()),
          ),
        ),
      ).resolves.toMatchObject({ status: 404 });
      const theirs = await new ListComplianceMonitorsHandler(prisma).execute(
        new ListComplianceMonitorsQuery(intruder, { limit: 50, offset: 0 }),
      );
      expect(theirs).toMatchObject({ items: [], total: 0 });
      const mine = await new ListComplianceMonitorsHandler(prisma).execute(
        new ListComplianceMonitorsQuery(fixture.ownerId, {
          limit: 50,
          offset: 0,
        }),
      );
      expect(mine.items.map((item) => item.id)).toEqual([monitor.id]);
    });

    it("lets exactly one of two simultaneous subscriptions win", async () => {
      const fixture = await incrementalReassessmentPostgresFixture(prisma);
      const racing = await Promise.allSettled([
        create(fixture.ownerId, fixture.baseId),
        create(fixture.ownerId, fixture.baseId),
      ]);
      expect(racing.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const failed = racing.find((r) => r.status === "rejected");
      expect((failed as PromiseRejectedResult).reason).toMatchObject({
        status: 409,
      });
      expect(
        await prisma.complianceMonitor.count({
          where: { baselineAssessmentId: fixture.baseId },
        }),
      ).toBe(1);
    });

    it("needs an explicit branch when the baseline snapshot has none", async () => {
      const fixture = await incrementalReassessmentPostgresFixture(prisma);
      await expect(
        problemOf(
          create(fixture.ownerId, fixture.baseId, { repositories: undefined }),
        ),
      ).resolves.toEqual({
        status: 422,
        code: COMPLIANCE_MONITORING_ERROR_CODES.BRANCH_REQUIRED,
      });
      await expect(
        problemOf(
          create(fixture.ownerId, fixture.baseId, {
            repositories: [{ repositoryKey: "elsewhere", branch: "main" }],
          }),
        ),
      ).resolves.toEqual({
        status: 422,
        code: COMPLIANCE_MONITORING_ERROR_CODES.REPOSITORY_NOT_IN_BASELINE,
      });
    });

    it("updates with optimistic concurrency and pauses and resumes idempotently", async () => {
      const fixture = await incrementalReassessmentPostgresFixture(prisma);
      const monitor = await create(fixture.ownerId, fixture.baseId);
      const update = (input: {
        updatedAt: string;
        monitorGitChanges: boolean;
      }) =>
        new UpdateComplianceMonitorHandler(prisma).execute(
          new UpdateComplianceMonitorCommand(
            fixture.ownerId,
            monitor.id,
            input,
            randomUUID(),
          ),
        );

      const updated = await update({
        updatedAt: monitor.updatedAt,
        monitorGitChanges: false,
      });
      expect(updated.monitorGitChanges).toBe(false);
      await expect(
        problemOf(
          update({ updatedAt: monitor.updatedAt, monitorGitChanges: true }),
        ),
      ).resolves.toEqual({
        status: 409,
        code: COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_STALE,
      });

      const pause = () =>
        new PauseComplianceMonitorHandler(prisma).execute(
          new PauseComplianceMonitorCommand(
            fixture.ownerId,
            monitor.id,
            randomUUID(),
          ),
        );
      const resume = () =>
        new ResumeComplianceMonitorHandler(
          prisma,
          new FreshnessProjectorService(),
        ).execute(
          new ResumeComplianceMonitorCommand(
            fixture.ownerId,
            monitor.id,
            randomUUID(),
          ),
        );
      const paused = await pause();
      expect(paused).toMatchObject({
        enabled: false,
        pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.USER,
      });
      expect(await pause()).toEqual(paused);
      const resumed = await resume();
      expect(resumed).toMatchObject({ enabled: true, pausedReason: null });
      expect(await resume()).toEqual(resumed);
    });

    it("keeps at most one open event per kind and ties every event to the monitor's owner", async () => {
      const fixture = await incrementalReassessmentPostgresFixture(prisma);
      const monitor = await create(fixture.ownerId, fixture.baseId);
      const kind = toPrismaComplianceChangeEventKind(
        COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
      );
      const event = (
        state: (typeof COMPLIANCE_CHANGE_EVENT_STATES)[keyof typeof COMPLIANCE_CHANGE_EVENT_STATES],
        dedupeKey: string,
        ownerId = fixture.ownerId,
      ) =>
        prisma.complianceChangeEvent.create({
          data: {
            monitorId: monitor.id,
            ownerId,
            kind,
            state: toPrismaComplianceChangeEventState(state),
            dedupeKey,
            payload: {},
          },
        });

      await event(COMPLIANCE_CHANGE_EVENT_STATES.COALESCING, "k1");
      // A second open event of the same kind is refused by the partial unique index.
      await expect(
        event(COMPLIANCE_CHANGE_EVENT_STATES.READY, "k2"),
      ).rejects.toMatchObject({ code: "P2002" });
      // Settled events do not count as open, so history can accumulate.
      await event(COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED, "k3");
      await event(COMPLIANCE_CHANGE_EVENT_STATES.DISMISSED, "k4");
      // The same dedupe key can be recorded once per monitor.
      await expect(
        event(COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED, "k3"),
      ).rejects.toMatchObject({ code: "P2002" });
      // An event cannot claim a different owner than its monitor's.
      await expect(
        event(COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED, "k5", randomUUID()),
      ).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    });
  },
);
