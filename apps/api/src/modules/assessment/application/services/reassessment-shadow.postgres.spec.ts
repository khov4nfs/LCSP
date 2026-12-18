import { afterAll, describe, expect, it } from "@jest/globals";
import { randomBytes } from "node:crypto";
import {
  ASSESSMENT_LIFECYCLE_STATES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
} from "@lcsp/contracts/assessment";
import {
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  DECISION_REUSE_OUTCOMES,
  REASSESSMENT_EXECUTION_MODES,
  SHADOW_COMPARED_FIELDS,
  type CodeReuseMode,
} from "@lcsp/contracts/assessment-domain";
import {
  CodeRuleVerdict as PrismaCodeRuleVerdict,
  ReassessmentRuleAction as PrismaReassessmentRuleAction,
  ShadowOutcome as PrismaShadowOutcome,
} from "@prisma/client";
import { incrementalReassessmentPostgresFixture } from "../../../../../test/support/incremental-reassessment-postgres.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  COMPARE_FILE_STATUSES,
  COMPARE_STATUSES,
  normalizeComparePages,
} from "../../../github-integration/domain/repository-change-set.js";
import { ReassessmentShadowService } from "./reassessment-shadow.service.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
const disposable =
  url.hostname === "127.0.0.1" &&
  url.username === "postgres" &&
  url.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  url.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/u.test(url.pathname);

(disposable ? describe : describe.skip)(
  "shadow evaluation of code reuse on PostgreSQL",
  () => {
    const prisma = new PrismaService();
    afterAll(async () => prisma.$disconnect());

    /** A base decision at the old commit, a target at a new commit and the reassessment between them. */
    async function scenario(reuseMode: CodeReuseMode) {
      const baseCommit = "a".repeat(40);
      const targetCommit = randomBytes(20).toString("hex");
      const fixture = await incrementalReassessmentPostgresFixture(prisma, {
        // The search looked elsewhere, so no changed file touches the coverage.
        searchScope: "lib/",
      });
      const changeSet = normalizeComparePages({
        repositoryKey: "repo",
        baseCommit,
        targetCommit,
        sourcePathPrefix: null,
        fileLimit: 300,
        pages: [
          {
            status: COMPARE_STATUSES.ahead,
            mergeBaseSha: baseCommit,
            totalCommits: 1,
            files: [
              {
                filename: "src/index.ts",
                status: COMPARE_FILE_STATUSES.modified,
                additions: 3,
                deletions: 0,
                changes: 3,
                patch: "@@ -0,0 +1,3 @@\n+// one\n+// two\n+// three",
              },
            ],
          },
        ],
      });
      const target = await fixture.createTarget(
        REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
        {
          changeSet,
          reuseMode,
          verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
        },
      );
      const shadow = new ReassessmentShadowService(prisma, fixture.reuse);
      const input = {
        reassessmentId: target.lineage.id,
        ownerId: fixture.ownerId,
        correlationId: fixture.correlationId,
      };
      const rows = () =>
        prisma.reassessmentShadowVerdict.findMany({
          where: { reassessmentId: target.lineage.id },
        });
      return { fixture, target, shadow, input, rows };
    }

    it("records the would-reuse rule once, seeds nothing, and keeps the row unique per rule", async () => {
      const { fixture, target, shadow, input, rows } = await scenario(
        CODE_REUSE_MODES.SHADOW,
      );

      await expect(shadow.recordWouldReuse(input)).resolves.toBe(1);
      await expect(shadow.recordWouldReuse(input)).resolves.toBe(0);

      expect(await rows()).toEqual([
        expect.objectContaining({
          assessmentRuleId: "R-1",
          wouldReuse: true,
          codeVerdict: PrismaCodeRuleVerdict.REBIND_REQUIRED,
          legalAction: PrismaReassessmentRuleAction.REVALIDATE,
          baseDecisionId: fixture.baseDecision.decisionId,
          shadowOutcome: null,
          comparedDecisionId: null,
          mismatchFields: null,
        }),
      ]);
      // The database rejects a second row for the same rule of a reassessment.
      await expect(
        prisma.reassessmentShadowVerdict.create({
          data: {
            reassessmentId: target.lineage.id,
            assessmentRuleId: "R-1",
            wouldReuse: true,
            codeVerdict: PrismaCodeRuleVerdict.CLEAN,
            legalAction: PrismaReassessmentRuleAction.REVALIDATE,
            baseDecisionId: fixture.baseDecision.decisionId,
          },
        }),
      ).rejects.toMatchObject({ code: "P2002" });

      // Nothing is carried before the audit: Root still runs every rule.
      expect(
        await prisma.assessmentRuleDecision.count({
          where: { assessmentId: target.id },
        }),
      ).toBe(0);
      await target.seed();
      expect(
        await prisma.assessmentRuleDecision.count({
          where: { assessmentId: target.id },
        }),
      ).toBe(0);
      expect(
        await prisma.assessmentEvidence.count({
          where: { assessmentId: target.id },
        }),
      ).toBe(0);
      expect(
        await prisma.assessmentDecisionReuseReceipt.findMany({
          where: { reassessmentId: target.lineage.id },
        }),
      ).toEqual([
        expect.objectContaining({ outcome: DECISION_REUSE_OUTCOMES.REJECTED }),
      ]);
    }, 30_000);

    it("writes no row in ENFORCED mode", async () => {
      const { shadow, input, rows } = await scenario(CODE_REUSE_MODES.ENFORCED);
      await expect(shadow.recordWouldReuse(input)).resolves.toBe(0);
      expect(await rows()).toHaveLength(0);
    }, 30_000);

    it("writes no row in OFF mode", async () => {
      const { shadow, input, rows } = await scenario(CODE_REUSE_MODES.OFF);
      await expect(shadow.recordWouldReuse(input)).resolves.toBe(0);
      expect(await rows()).toHaveLength(0);
    }, 30_000);

    it("compares with the real decision after the audit: MATCH, then idempotent, and metrics see it", async () => {
      const { target, shadow, input, rows } = await scenario(
        CODE_REUSE_MODES.SHADOW,
      );
      await shadow.recordWouldReuse(input);
      const request = await target.submit();
      const real = await target.fakeRoot(request.requestId);

      // The real audit has not finished: nothing is compared yet.
      await expect(
        shadow.compareShadowVerdicts(target.lineage.id),
      ).resolves.toEqual({ compared: 0 });
      expect((await rows())[0]?.shadowOutcome).toBeNull();

      await prisma.assessment.update({
        where: { id: target.id },
        data: { lifecycleState: ASSESSMENT_LIFECYCLE_STATES.COMPLETE },
      });
      await expect(
        shadow.compareShadowVerdicts(target.lineage.id),
      ).resolves.toEqual({ compared: 1 });
      await expect(
        shadow.compareShadowVerdicts(target.lineage.id),
      ).resolves.toEqual({ compared: 0 });
      expect(await rows()).toEqual([
        expect.objectContaining({
          shadowOutcome: PrismaShadowOutcome.MATCH,
          comparedDecisionId: real.decisionId,
          mismatchFields: null,
        }),
      ]);

      const metrics = await shadow.getMetrics();
      expect(metrics.match).toBeGreaterThanOrEqual(1);
      expect(metrics.decisionAccuracy).not.toBeNull();
      expect(metrics.byCodeVerdict).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
          }),
        ]),
      );
      // This scenario's plan is a SHADOW incremental reassessment with a changed repository, so it is observed.
      expect(metrics.observedReassessments).toBeGreaterThanOrEqual(1);
      expect(metrics.observedPlanRules).toBeGreaterThanOrEqual(1);
      expect(metrics.rulesWouldReuseFraction).not.toBeNull();
    }, 30_000);

    it("stores MISMATCH with the differing fields when the real run reached another conclusion", async () => {
      const { fixture, target, shadow, input, rows } = await scenario(
        CODE_REUSE_MODES.SHADOW,
      );
      await shadow.recordWouldReuse(input);
      const request = await target.submit();
      // The real run found the changed code non-compliant.
      const base = fixture.baseDecision.decision;
      const real = await target.fakeRoot(request.requestId, {
        ...base,
        compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
        criteria: base.criteria.map((criterion) => ({
          ...criterion,
          outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
        })),
      } as typeof base);
      await prisma.assessment.update({
        where: { id: target.id },
        data: { lifecycleState: ASSESSMENT_LIFECYCLE_STATES.COMPLETE },
      });

      await shadow.compareShadowVerdicts(target.lineage.id);

      expect(await rows()).toEqual([
        expect.objectContaining({
          shadowOutcome: PrismaShadowOutcome.MISMATCH,
          comparedDecisionId: real.decisionId,
          mismatchFields: {
            fields: [
              SHADOW_COMPARED_FIELDS.COMPLIANCE,
              SHADOW_COMPARED_FIELDS.CRITERIA,
            ],
            criterionIds: ["C-1"],
          },
        }),
      ]);
    }, 30_000);

    it("stores NOT_COMPARABLE when the real audit ended without deciding the rule", async () => {
      const { target, shadow, input, rows } = await scenario(
        CODE_REUSE_MODES.SHADOW,
      );
      await shadow.recordWouldReuse(input);
      await prisma.assessment.update({
        where: { id: target.id },
        data: { lifecycleState: ASSESSMENT_LIFECYCLE_STATES.FAILED },
      });

      await shadow.compareShadowVerdicts(target.lineage.id);

      expect(await rows()).toEqual([
        expect.objectContaining({
          shadowOutcome: PrismaShadowOutcome.NOT_COMPARABLE,
          comparedDecisionId: null,
        }),
      ]);
    }, 30_000);
  },
);
