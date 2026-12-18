import { afterAll, describe, expect, it } from "@jest/globals";
import { REASSESSMENT_EXECUTION_MODES } from "@lcsp/contracts/assessment-domain";
import { createComplianceMonitorRequestSchema } from "@lcsp/contracts/compliance-monitoring";
import {
  AssessmentLifecycleState,
  ComplianceChangeEventKind,
  ComplianceChangeEventState,
  ComplianceFreshnessStatus,
  ComplianceMonitorRunStatus,
  ReassessmentStatus,
} from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";

import { fakeComplianceOutbox } from "../../../../../test/support/compliance-outbox-fake.js";
import { incrementalReassessmentPostgresFixture } from "../../../../../test/support/incremental-reassessment-postgres.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { ReassessmentShadowService } from "../../../assessment/application/services/reassessment-shadow.service.js";
import { CreateComplianceMonitorCommand } from "../commands/create-compliance-monitor/create-compliance-monitor.command.js";
import { CreateComplianceMonitorHandler } from "../commands/create-compliance-monitor/create-compliance-monitor.handler.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";
import { MonitorReconcilerService } from "./monitor-reconciler.service.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
const disposable =
  url.hostname === "127.0.0.1" &&
  url.username === "postgres" &&
  url.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  url.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/u.test(url.pathname);

(disposable ? describe : describe.skip)(
  "monitor reconciliation on PostgreSQL",
  () => {
    const prisma = new PrismaService();
    afterAll(async () => prisma.$disconnect());

    it("settles once across concurrent pollers, keeps the earlier assessment intact and projects a newer push", async () => {
      const fixture = await incrementalReassessmentPostgresFixture(prisma);
      const monitor = await new CreateComplianceMonitorHandler(prisma).execute(
        new CreateComplianceMonitorCommand(
          fixture.ownerId,
          createComplianceMonitorRequestSchema.parse({
            baselineAssessmentId: fixture.baseId,
            repositories: [{ repositoryKey: "repo", branch: "main" }],
          }),
          randomUUID(),
        ),
      );
      const target = await fixture.createTarget(
        REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
      );
      const targetId = target.lineage.targetAssessmentId;
      if (!targetId)
        throw new Error("The fixture must pin a target assessment");
      await prisma.assessment.update({
        where: { id: targetId },
        data: { lifecycleState: AssessmentLifecycleState.COMPLETE },
      });
      await prisma.assessmentReassessment.update({
        where: { id: target.lineage.id },
        data: { status: ReassessmentStatus.AUDIT_SUBMITTED },
      });

      // The code event is newer than the running legal reassessment. Completing the run
      // must leave the new event actionable and retain the latest observed head.
      const runningEvent = await prisma.complianceChangeEvent.create({
        data: {
          monitorId: monitor.id,
          ownerId: fixture.ownerId,
          kind: ComplianceChangeEventKind.LEGAL_RULE_SET_ACTIVATED,
          state: ComplianceChangeEventState.EXECUTING,
          reassessmentId: target.lineage.id,
          dedupeKey: "running-legal",
          payload: {},
        },
      });
      const newerEvent = await prisma.complianceChangeEvent.create({
        data: {
          monitorId: monitor.id,
          ownerId: fixture.ownerId,
          kind: ComplianceChangeEventKind.REPOSITORY_VERSION_CHANGED,
          state: ComplianceChangeEventState.READY,
          dedupeKey: "newer-code",
          payload: {},
        },
      });
      const observed = "b".repeat(40);
      await prisma.complianceMonitorRepository.updateMany({
        where: { monitorId: monitor.id },
        data: { lastObservedCommit: observed },
      });
      const run = await prisma.complianceMonitorRun.create({
        data: {
          monitorId: monitor.id,
          changeEventId: runningEvent.id,
          reassessmentId: target.lineage.id,
          estimatedCredits: 1,
        },
      });

      // Hash the earlier assessment and its decision across the real write transaction.
      const baselineHash = async () => {
        const snapshot = await Promise.all([
          prisma.assessment.findUniqueOrThrow({
            where: { id: fixture.baseId },
          }),
          prisma.assessmentRuleDecision.findMany({
            where: { assessmentId: fixture.baseId },
            orderBy: { decisionId: "asc" },
          }),
        ]);
        return createHash("sha256")
          .update(
            JSON.stringify(snapshot, (_key, value: unknown) =>
              typeof value === "bigint" ? value.toString() : value,
            ),
          )
          .digest("hex");
      };
      const before = await baselineHash();
      const reconcile = new MonitorReconcilerService(
        prisma,
        new FreshnessProjectorService(),
        fakeComplianceOutbox().notifier,
        new ReassessmentShadowService(prisma, fixture.reuse),
        {
          enabled: true,
          pollIntervalMs: 900_000,
          settleMs: 600_000,
          batchSize: 20,
          failureThreshold: 5,
        },
      );
      const finishedAt = new Date();
      await Promise.all([
        reconcile.reconcile(finishedAt),
        reconcile.reconcile(finishedAt),
      ]);
      await reconcile.reconcile(new Date(finishedAt.getTime() + 1000));

      await expect(
        prisma.complianceMonitor.findUniqueOrThrow({
          where: { id: monitor.id },
        }),
      ).resolves.toMatchObject({
        baselineAssessmentId: targetId,
        consecutiveFailures: 0,
        freshnessStatus: ComplianceFreshnessStatus.CODE_OUTDATED,
      });
      await expect(
        prisma.complianceMonitorRepository.findMany({
          where: { monitorId: monitor.id },
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          baselineCommit: "a".repeat(40),
          lastObservedCommit: observed,
        }),
      ]);
      await expect(
        prisma.complianceMonitorRun.findUniqueOrThrow({
          where: { id: run.id },
        }),
      ).resolves.toMatchObject({
        status: ComplianceMonitorRunStatus.COMPLETED,
        completedAt: finishedAt,
      });
      await expect(
        prisma.complianceChangeEvent.findUniqueOrThrow({
          where: { id: runningEvent.id },
        }),
      ).resolves.toMatchObject({
        state: ComplianceChangeEventState.COMPLETED,
      });
      await expect(
        prisma.complianceChangeEvent.findUniqueOrThrow({
          where: { id: newerEvent.id },
        }),
      ).resolves.toMatchObject({
        state: ComplianceChangeEventState.READY,
      });
      expect(await baselineHash()).toBe(before);
    });
  },
);
