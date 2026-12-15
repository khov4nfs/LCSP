import { afterAll, describe, expect, it } from "@jest/globals";
import { randomUUID } from "node:crypto";
import {
  DECISION_RESOLUTION_STATES,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  DECISION_EXECUTION_METHODS,
  DECISION_REUSE_OUTCOMES,
  REASSESSMENT_EXECUTION_MODES,
} from "@lcsp/contracts/assessment-domain";
import { incrementalReassessmentPostgresFixture } from "../../../../../test/support/incremental-reassessment-postgres.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { deterministicUuid, sha256Hex } from "../../domain/domain-ids.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
const disposable =
  url.hostname === "127.0.0.1" &&
  url.username === "postgres" &&
  url.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  url.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/u.test(url.pathname);

(disposable ? describe : describe.skip)(
  "incremental decision reuse on PostgreSQL",
  () => {
    const prisma = new PrismaService();
    afterAll(async () => prisma.$disconnect());

    it("records target provenance, links reused audit coverage, and leaves all base rows unchanged", async () => {
      const fixture = await incrementalReassessmentPostgresFixture(prisma);
      const baseChecksum = async () =>
        sha256Hex(
          // JSON serialization includes Prisma Date values, so timestamp mutations change the checksum too.
          JSON.stringify(
            await Promise.all([
              prisma.assessmentRuleDecision.findMany({
                where: { assessmentId: fixture.baseId },
                orderBy: { decisionId: "asc" },
              }),
              prisma.assessmentEvidence.findMany({
                where: { assessmentId: fixture.baseId },
                orderBy: { evidenceId: "asc" },
              }),
              prisma.assessmentDecisionCoverage.findMany({
                where: { assessmentId: fixture.baseId },
                orderBy: { assessmentRuleId: "asc" },
              }),
            ]),
          ),
        );
      const original = await baseChecksum();
      const target = await fixture.createTarget(
        REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
      );
      await target.seed(randomUUID());
      expect(
        await prisma.assessmentDecisionReuseReceipt.count({
          where: { reassessmentId: target.lineage.id },
        }),
      ).toBe(0);
      await target.seed();
      await target.seed();
      const request = await target.submit();
      fixture.changeLegalProjection();
      // The first audit is already durable even though the lineage still says READY_FOR_AUDIT.
      await expect(target.seed()).resolves.toBeUndefined();
      const targetDecision =
        await prisma.assessmentRuleDecision.findFirstOrThrow({
          where: { assessmentId: target.id },
        });
      expect(targetDecision).toMatchObject({
        state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
        executionMethod: DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
        derivedFromDecisionId: fixture.baseDecision.decisionId,
        ruleSetVersionId: target.targetRuleSet.id,
      });
      const decision = ruleDecisionSchema.parse(targetDecision.decision);
      expect(decision.repositorySnapshotId).toBe(
        target.pin.repositorySnapshotId,
      );
      expect(decision.legalContextRefs).toEqual(
        fixture.baseDecision.decision.legalContextRefs,
      );
      const baseEvidence = await prisma.assessmentEvidence.findMany({
        where: { assessmentId: fixture.baseId },
      });
      const targetEvidence = await prisma.assessmentEvidence.findMany({
        where: { assessmentId: target.id },
      });
      expect(targetEvidence.map(({ evidenceId }) => evidenceId).sort()).toEqual(
        baseEvidence
          .map(({ evidenceId }) =>
            deterministicUuid(`${target.id}:${evidenceId}`),
          )
          .sort(),
      );
      expect(
        await prisma.assessmentDecisionCoverage.findFirst({
          where: { assessmentId: target.id },
        }),
      ).toMatchObject({
        resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
        currentDecisionId: targetDecision.decisionId,
      });
      expect(
        await prisma.assessmentRuleAuditItem.findFirst({
          where: { requestId: request.requestId },
        }),
      ).toMatchObject({
        reusedDecisionId: targetDecision.decisionId,
      });
      expect(
        await prisma.assessmentDecisionReuseReceipt.findMany({
          where: { reassessmentId: target.lineage.id },
        }),
      ).toEqual([
        expect.objectContaining({
          receiptId: targetDecision.validationReceiptId,
          outcome: DECISION_REUSE_OUTCOMES.ACCEPTED,
        }),
      ]);
      expect(await baseChecksum()).toBe(original);
    }, 30_000);
  },
);
