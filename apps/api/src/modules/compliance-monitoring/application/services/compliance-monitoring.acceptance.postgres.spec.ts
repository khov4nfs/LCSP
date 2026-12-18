import { RuleSetActivatedConsumer } from "../../infrastructure/messaging/rule-set-activated.consumer.js";
import { LegalChangeSweeperService } from "./legal-change-sweeper.service.js";
import { REASSESSMENT_EXECUTION_MODES } from "@lcsp/contracts/assessment-domain";
import { afterAll, describe, expect, it, jest } from "@jest/globals";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import {
  ArtifactLifecycleState,
  ComplianceChangeEventKind,
  ComplianceChangeEventState,
  LegalDiscoveryCandidateStatus,
  GithubWebhookDeliveryOutcome,
} from "@prisma/client";
import { createComplianceMonitorRequestSchema } from "@lcsp/contracts/compliance-monitoring";

import { fakeComplianceOutbox } from "../../../../../test/support/compliance-outbox-fake.js";
import { incrementalReassessmentPostgresFixture } from "../../../../../test/support/incremental-reassessment-postgres.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { httpBodyParser } from "../../../../platform/http/middlewares/http-body-parser.middleware.js";
import { DevelopmentStaticKeyEncryptionKeyProvider } from "../../../github-integration/infrastructure/security/development-static-key-encryption-key.provider.js";
import { EnvelopeEncryptionService } from "../../../github-integration/infrastructure/security/envelope-encryption.service.js";
import { CreateComplianceMonitorCommand } from "../commands/create-compliance-monitor/create-compliance-monitor.command.js";
import { CreateComplianceMonitorHandler } from "../commands/create-compliance-monitor/create-compliance-monitor.handler.js";
import { GithubWebhookIngress } from "../../infrastructure/security/github-webhook-ingress.js";
import { WebhookRateLimiter } from "../../infrastructure/security/webhook-rate-limiter.js";
import { MonitorPollRunner } from "../../infrastructure/scheduling/monitor-poll.runner.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";
import { RepositoryHeadObserverService } from "./repository-head-observer.service.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
const disposable =
  url.hostname === "127.0.0.1" &&
  url.username === "postgres" &&
  url.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  url.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/u.test(url.pathname);
const options = {
  enabled: true,
  pollIntervalMs: 900_000,
  settleMs: 600_000,
  batchSize: 20,
  failureThreshold: 5,
};

(disposable ? describe : describe.skip)(
  "compliance monitoring acceptance",
  () => {
    const prisma = new PrismaService();
    afterAll(async () => prisma.$disconnect());

    it("keeps signed hints idempotent and tenant-scoped, then coalesces the provider's authoritative branch heads", async () => {
      const now = new Date("2026-12-18T10:00:00Z");
      const future = new Date("2099-01-01T00:00:00Z");
      await prisma.complianceMonitorRepository.updateMany({
        data: { nextCheckAt: future },
      });
      const ownerA = await incrementalReassessmentPostgresFixture(prisma);
      const ownerB = await incrementalReassessmentPostgresFixture(prisma);
      const create = new CreateComplianceMonitorHandler(prisma);
      const subscribe = (fixture: typeof ownerA) =>
        create.execute(
          new CreateComplianceMonitorCommand(
            fixture.ownerId,
            createComplianceMonitorRequestSchema.parse({
              baselineAssessmentId: fixture.baseId,
              repositories: [{ repositoryKey: "repo", branch: "main" }],
            }),
            randomUUID(),
          ),
        );
      const [a, b] = await Promise.all([subscribe(ownerA), subscribe(ownerB)]);
      await prisma.complianceMonitorRepository.updateMany({
        where: { monitorId: { in: [a.id, b.id] } },
        data: { nextCheckAt: future },
      });
      const repo = await prisma.complianceMonitorRepository.findFirstOrThrow({
        where: { monitorId: a.id },
      });
      const encryption = new EnvelopeEncryptionService(
        new DevelopmentStaticKeyEncryptionKeyProvider(
          "test",
          new Map([["test", randomBytes(32)]]),
        ),
      );
      const ingress = new GithubWebhookIngress(
        prisma,
        encryption,
        new WebhookRateLimiter(options),
        options,
      );
      await expect(
        ingress.rotateSecret({
          monitorId: a.id,
          ownerId: ownerB.ownerId,
          correlationId: randomUUID(),
        }),
      ).rejects.toMatchObject({ status: 404 });
      const issueSecret = (monitorId: string, ownerId: string) =>
        ingress.rotateSecret({
          monitorId,
          ownerId,
          correlationId: randomUUID(),
        });
      const [{ secret }, { secret: otherSecret }] = await Promise.all([
        issueSecret(a.id, ownerA.ownerId),
        issueSecret(b.id, ownerB.ownerId),
      ]);

      // Exercise the production HTTP parser with whitespace in signed bytes. The fixture
      // HTTP route isolates the parser and real ingress from authentication setup.
      const app = express();
      app.use(httpBodyParser());
      app.post("/integrations/github/webhooks/:monitorId", async (req, res) => {
        const outcome = await ingress.receive({
          monitorId: req.params.monitorId,
          rawBody: req.body as Buffer,
          deliveryId: req.get("x-github-delivery") ?? "",
          event: "push",
          signature: req.get("x-hub-signature-256"),
          sourceIp: "127.0.0.1",
          correlationId: randomUUID(),
          now,
        });
        res.json({ outcome });
      });
      const delivery = randomUUID();
      const body = (branch: string) =>
        `{ "repository": { "full_name": ${JSON.stringify(repo.repositoryFullName)} }, "ref": "refs/heads/${branch}", "after": "${"e".repeat(40)}" }`;
      const send = (raw: string, key: string, id: string) =>
        request(app)
          .post(`/integrations/github/webhooks/${a.id}`)
          .set("Content-Type", "application/json")
          .set("x-github-delivery", id)
          .set(
            "x-hub-signature-256",
            `sha256=${createHmac("sha256", key).update(raw).digest("hex")}`,
          )
          .send(raw);

      await send(body("untracked"), secret, randomUUID()).expect(200, {
        outcome: GithubWebhookDeliveryOutcome.IGNORED,
      });
      await expect(
        ingress.receive({
          monitorId: a.id,
          rawBody: Buffer.from(body("main")),
          event: "push",
          deliveryId: randomUUID(),
          signature: `sha256=${createHmac("sha256", otherSecret).update(body("main")).digest("hex")}`,
          sourceIp: "127.0.0.1",
          correlationId: randomUUID(),
          now,
        }),
      ).rejects.toMatchObject({ status: 401 });

      await send(body("main"), secret, delivery).expect(200, {
        outcome: GithubWebhookDeliveryOutcome.ACCEPTED,
      });
      await send(body("main"), secret, delivery).expect(200, {
        outcome: GithubWebhookDeliveryOutcome.DUPLICATE,
      });
      await expect(
        prisma.complianceMonitorRepository.findFirstOrThrow({
          where: { monitorId: b.id },
        }),
      ).resolves.toMatchObject({ nextCheckAt: future });
      expect(
        await prisma.complianceChangeEvent.count({
          where: { monitorId: a.id },
        }),
      ).toBe(0);

      const resolveForReassessment =
        jest.fn<() => Promise<{ commitSha: string }>>();
      const observed = ["b".repeat(40), "c".repeat(40)];
      resolveForReassessment
        .mockResolvedValueOnce({ commitSha: observed[0] })
        .mockResolvedValueOnce({ commitSha: observed[1] });
      const observer = new RepositoryHeadObserverService(
        prisma,
        { resolveForReassessment } as never,
        new FreshnessProjectorService(),
        fakeComplianceOutbox().notifier,
        options,
      );
      const runner = new MonitorPollRunner(
        prisma,
        observer,
        options,
        { plan: jest.fn() } as never,
        { reconcile: jest.fn() } as never,
        { sweep: jest.fn() } as never,
      );
      const firstClaim = (await runner.claimDue(now)).find(
        ({ monitorId }) => monitorId === a.id,
      );
      if (!firstClaim)
        throw new Error("The webhook should make the owner's repository due");
      await observer.observe(firstClaim, now);

      // Another push before the quiet window settles replaces the exact target commit.
      const followUp = new Date(now.getTime() + 1_000);
      await observer.observe(firstClaim, followUp);
      await runner.promoteSettledEvents(
        new Date(followUp.getTime() + options.settleMs),
      );
      await expect(
        prisma.complianceChangeEvent.findMany({ where: { monitorId: a.id } }),
      ).resolves.toEqual([
        expect.objectContaining({
          state: ComplianceChangeEventState.READY,
          payload: {
            repositories: {
              repo: {
                baseCommit: repo.baselineCommit,
                targetCommit: observed[1],
              },
            },
          },
        }),
      ]);
      expect(
        await prisma.complianceMonitorRun.count({ where: { monitorId: a.id } }),
      ).toBe(0);
    });

    it("ignores a discovery candidate and records a change only after a Rule Set is published", async () => {
      const now = new Date("2026-12-18T10:00:00Z");
      const future = new Date("2099-01-01T00:00:00Z");
      await prisma.complianceMonitor.updateMany({
        data: { nextLegalCheckAt: future, monitorLegalChanges: false },
      });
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
      const activeRuleSet = target.lineage.targetRuleSetVersionId;
      const analyze = jest.fn(() =>
        Promise.resolve({
          changes: [
            {
              documentId: "doc",
              locator: "Article 1",
              affectedRuleIds: ["rule"],
            },
          ],
          uncoveredNewProvisions: [],
        }),
      );
      const sweeper = new LegalChangeSweeperService(
        prisma,
        { analyze } as never,
        {} as never,
        new FreshnessProjectorService(),
        options,
      );
      await prisma.legalDiscoveryCandidate.create({
        data: {
          candidateKey: randomUUID(),
          status: LegalDiscoveryCandidateStatus.PENDING_REVIEW,
          title: "Discovered fixture",
          importUrl: "https://example.test/law.pdf",
          sourceRefs: [],
          matchedReasons: [],
          relevanceScore: 1,
        },
      });
      await prisma.complianceMonitor.update({
        where: { id: monitor.id },
        data: { nextLegalCheckAt: now },
      });

      await sweeper.sweep(now);
      expect(analyze).not.toHaveBeenCalled();
      expect(
        await prisma.complianceChangeEvent.count({
          where: { monitorId: monitor.id },
        }),
      ).toBe(0);
      expect(
        await prisma.complianceMonitorRun.count({
          where: { monitorId: monitor.id },
        }),
      ).toBe(0);

      // Republish the fixture through its established lifecycle. The broker only wakes the sweep.
      await prisma.complianceRuleSetVersion.update({
        where: { id: activeRuleSet },
        data: {
          lifecycleState: ArtifactLifecycleState.ACTIVE,
          supersededAt: null,
          activatedAt: now,
        },
      });
      const consumer = new RuleSetActivatedConsumer(
        {} as never,
        prisma,
        options,
      );
      await consumer.wake(
        { ruleSetVersionRef: `compliance-rule-set:${activeRuleSet}` },
        now,
      );
      await sweeper.sweep(now);
      await consumer.wake(
        { ruleSetVersionRef: `compliance-rule-set:${activeRuleSet}` },
        now,
      );
      await sweeper.sweep(now);

      await expect(
        prisma.complianceChangeEvent.findMany({
          where: { monitorId: monitor.id },
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          kind: ComplianceChangeEventKind.LEGAL_RULE_SET_ACTIVATED,
          state: ComplianceChangeEventState.READY,
          payload: expect.objectContaining({
            targetRuleSetVersionId: activeRuleSet,
          }),
        }),
      ]);
      expect(
        await prisma.complianceMonitorRun.count({
          where: { monitorId: monitor.id },
        }),
      ).toBe(0);
    });
  },
);
