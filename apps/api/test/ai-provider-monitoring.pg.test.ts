import { OutboxRepository } from "../src/platform/outbox/outbox.repository.js";
import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaService } from "../src/infrastructure/prisma/prisma.service.js";
import { AiProviderMonitoringRepository } from "../src/modules/ai-configuration/infrastructure/persistence/ai-provider-monitoring.repository.js";
import { AiProviderEvidenceRepository } from "../src/modules/ai-configuration/infrastructure/persistence/ai-provider-evidence.repository.js";
import {
  AI_CONFIGURATION_ID,
  AI_PROVIDER_MONITORING_ID,
} from "@lcsp/contracts/shared";

// A fixed disposable target prevents this integration test from ever touching lcsp_local or production.
const expected =
  "postgresql://postgres:postgres@127.0.0.1:5441/lcsp_provider_monitoring_e2e?schema=public";
void test("provider monitoring and outbox use real PostgreSQL atomic leases", async (t) => {
  assert.equal(
    process.env.DATABASE_URL,
    expected,
    "Run only against the owned disposable provider-monitoring database",
  );
  const prisma = new PrismaService();
  const first = new AiProviderMonitoringRepository(prisma);
  const second = new AiProviderMonitoringRepository(prisma);
  try {
    // This exact disposable target owns only these fixture ids; repeated runs never touch application databases.
    await prisma.outboxMessage.deleteMany({
      where: { id: { in: ["quota-alert", "retry-alert"] } },
    });
    await prisma.auditEvent.deleteMany({ where: { id: "evidence" } });
    await prisma.aiConfiguration.deleteMany({
      where: {
        id: {
          in: [AI_CONFIGURATION_ID, `${AI_PROVIDER_MONITORING_ID}:connection`],
        },
      },
    });
    await prisma.aiConfiguration.create({
      data: { id: AI_CONFIGURATION_ID, version: 1, data: {} },
    });
    await first.change("connection", 1, (state) => ({
      ...state,
      settings: { ...state.settings, enabled: true },
    }));
    await t.test(
      "only one concurrent instance wins a monitoring lease",
      async () => {
        const claim = (repo: AiProviderMonitoringRepository, lease: string) =>
          repo.change("connection", 1, (state) =>
            state.lease
              ? null
              : {
                  ...state,
                  lease,
                  leaseUntil: new Date(Date.now() + 60_000).toISOString(),
                },
          );
        const results = await Promise.all([
          claim(first, "first"),
          claim(second, "second"),
        ]);
        assert.equal(results.filter(Boolean).length, 1);
        assert.equal(
          (
            await prisma.aiConfiguration.findUniqueOrThrow({
              where: { id: AI_CONFIGURATION_ID },
            })
          ).version,
          1,
        );
      },
    );
    await t.test(
      "expired lease can be reclaimed, but an old owner cannot finish",
      async () => {
        await first.change("connection", 1, (state) => ({
          ...state,
          leaseUntil: new Date(0).toISOString(),
        }));
        const next = await second.change("connection", 1, (state) =>
          state.leaseUntil && Date.parse(state.leaseUntil) < Date.now()
            ? { ...state, lease: "replacement" }
            : null,
        );
        assert.equal(next?.lease, "replacement");
        const stale = await first.change("connection", 1, (state) =>
          state.lease === "first" || state.lease === "second"
            ? { ...state, lease: null }
            : null,
        );
        assert.equal(stale, null);
      },
    );
    await t.test(
      "key/configuration rotation rejects stale snapshot acceptance",
      async () => {
        await prisma.aiConfiguration.update({
          where: { id: AI_CONFIGURATION_ID },
          data: { version: 2 },
        });
        const stale = await first.change("connection", 1, (state) => ({
          ...state,
          lastCheckedAt: new Date().toISOString(),
        }));
        assert.equal(stale, null);
        assert.equal((await first.read("connection")).lastCheckedAt, null);
      },
    );
    await t.test(
      "alert state and outbox enqueue commit atomically and one sender claims it",
      async () => {
        await first.change(
          "connection",
          2,
          (state) => ({ ...state, alertId: "quota-alert", alerted: true }),
          { id: "quota-alert", payload: { test: true } },
        );
        assert.equal(await prisma.outboxMessage.count(), 1);
        // A local-only email must remain invisible to the ordinary RabbitMQ publisher, even while PENDING.
        const brokerBatch = await new OutboxRepository(prisma).withPendingBatch(
          10,
          (messages) => Promise.resolve(messages.length),
        );
        assert.equal(brokerBatch, null);
        const claims = await Promise.all([
          first.claimAlerts(),
          second.claimAlerts(),
        ]);
        const rows = claims.flat();
        assert.equal(rows.length, 1);
        await first.finishAlert(rows[0], true);
        const row = await prisma.outboxMessage.findUniqueOrThrow({
          where: { id: "quota-alert" },
        });
        assert.equal(row.status, "PUBLISHED");
        assert.ok(row.publishedAt);
        assert.equal(
          (await first.delivery("connection", "quota-alert"))?.status,
          "PUBLISHED",
        );
        assert.equal(
          await first.delivery("other-connection", "quota-alert"),
          null,
        );
        assert.equal((await first.claimAlerts()).length, 0);
      },
    );
    await t.test(
      "transaction failure cannot commit partial monitoring state or an email",
      async () => {
        const before = await first.read("connection");
        await assert.rejects(
          first.change(
            "connection",
            2,
            () => {
              throw new Error("rollback test");
            },
            { id: "rollback-alert", payload: { test: true } },
          ),
        );
        assert.deepEqual(await first.read("connection"), before);
        assert.equal(await prisma.outboxMessage.count(), 1);
      },
    );
    await t.test(
      "SMTP failures retry and enter DLQ after five attempts",
      async () => {
        await first.change(
          "connection",
          2,
          (state) => ({ ...state, alertId: "retry-alert" }),
          { id: "retry-alert", payload: { test: true } },
        );
        for (let attempt = 1; attempt <= 5; attempt++) {
          const rows = await first.claimAlerts();
          assert.equal(rows.length, 1);
          await first.finishAlert(rows[0], false);
          const row = await prisma.outboxMessage.findUniqueOrThrow({
            where: { id: "retry-alert" },
          });
          assert.equal(row.attempts, attempt);
          assert.equal(row.status, attempt === 5 ? "DLQ" : "FAILED");
          if (attempt < 5)
            await prisma.outboxMessage.update({
              where: { id: "retry-alert" },
              data: { nextAttemptAt: new Date(0) },
            });
        }
        assert.equal((await first.claimAlerts()).length, 0);
      },
    );
    await t.test(
      "evidence archive is fenced by configuration version and never creates billing rows",
      async () => {
        const evidence = new AiProviderEvidenceRepository(prisma);
        const input = {
          id: "evidence",
          actorId: null,
          caseId: "case",
          correlationId: "test-correlation",
          configurationVersion: 1,
          payload: { requestId: "request", invocationId: "physical-call" },
        };
        assert.equal(await evidence.record(input), false);
        assert.equal(await prisma.auditEvent.count(), 0);
        assert.equal(
          await evidence.record({ ...input, configurationVersion: 2 }),
          true,
        );
        assert.equal(await prisma.auditEvent.count(), 1);
        assert.equal(await prisma.creditLedgerEntry.count(), 0);
        assert.equal(await prisma.modelUsageReceipt.count(), 0);
        assert.equal(
          (
            await prisma.aiConfiguration.findUniqueOrThrow({
              where: { id: `${AI_PROVIDER_MONITORING_ID}:connection` },
            })
          ).id,
          `${AI_PROVIDER_MONITORING_ID}:connection`,
        );
      },
    );
  } finally {
    await prisma.$disconnect();
  }
});
