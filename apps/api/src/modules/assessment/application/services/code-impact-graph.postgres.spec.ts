import { afterAll, describe, expect, it } from "@jest/globals";
import { randomUUID } from "node:crypto";
import {
  CODE_IMPACT_ANALYSIS_STATUSES,
  CODE_IMPACT_GRAPH_COMMAND,
  CODE_IMPACT_GRAPH_FAILURE_CODES,
  CODE_IMPACT_GRAPH_OUTCOMES,
  GRAPH_IMPACT_STATUSES,
} from "@lcsp/contracts/assessment-domain";

import {
  BASE_COMMIT,
  CODE_IMPACT_SOURCE,
  codeImpactChangeSet,
} from "../../../../../test/support/code-impact-graph-fakes.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { CodeImpactGraphService } from "./code-impact-graph.service.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
const disposable =
  url.hostname === "127.0.0.1" &&
  url.username === "postgres" &&
  url.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  url.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/u.test(url.pathname);

(disposable ? describe : describe.skip)(
  "code impact graph cache on PostgreSQL",
  () => {
    const prisma = new PrismaService();
    const service = new CodeImpactGraphService(
      prisma,
      new OutboxRepository(prisma),
    );
    const owners: string[] = [];
    const request = (ownerId: string) => ({
      ownerId,
      ...CODE_IMPACT_SOURCE,
      assessmentId: `assessment-${ownerId}`,
      changeSet: codeImpactChangeSet(),
      sourcePathPrefix: null,
      correlationId: randomUUID(),
    });
    const outboxFor = (ownerId: string) =>
      prisma.outboxMessage.findMany({
        where: {
          eventType: CODE_IMPACT_GRAPH_COMMAND,
          aggregateId: `assessment-${ownerId}`,
        },
      });

    afterAll(async () => {
      for (const ownerId of owners) {
        await prisma.outboxMessage.deleteMany({
          where: {
            eventType: CODE_IMPACT_GRAPH_COMMAND,
            aggregateId: `assessment-${ownerId}`,
          },
        });
        await prisma.codeImpactAnalysis.deleteMany({ where: { ownerId } });
      }
      await prisma.$disconnect();
    });

    it("keeps one row and one command per range key across sequential and concurrent requests", async () => {
      const ownerId = randomUUID();
      owners.push(ownerId);

      const [left, right] = await Promise.all([
        service.requestOrGet(request(ownerId)),
        service.requestOrGet(request(ownerId)),
      ]);
      const again = await service.requestOrGet(request(ownerId));

      expect(left.status).toBe(GRAPH_IMPACT_STATUSES.PENDING);
      expect(right.analysisId).toBe(left.analysisId);
      expect(again.analysisId).toBe(left.analysisId);
      expect(
        await prisma.codeImpactAnalysis.count({ where: { ownerId } }),
      ).toBe(1);
      const commands = await outboxFor(ownerId);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.payload).toMatchObject({
        analysisId: left.analysisId,
        ownerId,
        base: { commitSha: BASE_COMMIT },
      });
      expect(
        await prisma.codeImpactAnalysis.findUniqueOrThrow({
          where: { id: left.analysisId },
        }),
      ).toMatchObject({
        connectionId: CODE_IMPACT_SOURCE.connectionId,
        repositoryFullName: CODE_IMPACT_SOURCE.repositoryFullName,
      });
    });

    it("stores a failed worker run as UNRESOLVED and serves it from the cache afterwards", async () => {
      const ownerId = randomUUID();
      owners.push(ownerId);
      const { analysisId } = await service.requestOrGet(request(ownerId));

      await service.recordResult({
        analysisId,
        correlationId: randomUUID(),
        body: {
          ownerId,
          outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
          failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.GRAPH_EXTRACTION_FAILED,
        },
      });
      const cached = await service.requestOrGet(request(ownerId));

      expect(
        await prisma.codeImpactAnalysis.findUniqueOrThrow({
          where: { id: analysisId },
        }),
      ).toMatchObject({ status: CODE_IMPACT_ANALYSIS_STATUSES.UNRESOLVED });
      expect(cached).toMatchObject({
        analysisId,
        status: GRAPH_IMPACT_STATUSES.UNRESOLVED,
        failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.GRAPH_EXTRACTION_FAILED,
      });
      expect(await outboxFor(ownerId)).toHaveLength(1);
    });
  },
);
