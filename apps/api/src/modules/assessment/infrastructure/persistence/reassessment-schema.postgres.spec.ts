import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import {
  ArtifactLifecycleState,
  ReassessmentExecutionMode,
  ReassessmentPlanStatus,
  ReassessmentSelectorType,
  ReassessmentStatus,
  ReassessmentTriggerType,
} from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";

const databaseUrl = new URL(
  process.env.DATABASE_URL ?? "postgresql://invalid/invalid",
);
// Writes rows, so it runs only against the designated disposable local database.
const runDatabaseTest =
  ["127.0.0.1", "[::1]"].includes(databaseUrl.hostname) &&
  ["55432", "55434", "55435"].includes(databaseUrl.port) &&
  databaseUrl.pathname.startsWith("/lcsp_api");

(runDatabaseTest ? describe : describe.skip)(
  "manual reassessment schema",
  () => {
    const prisma = new PrismaService();
    const userId = `reassess-user-${randomUUID()}`;
    const baseId = randomUUID();
    const targetId = randomUUID();
    let legalSourceVersionId = "";
    let ruleSetId = "";

    const plan = async () => {
      const id = randomUUID();
      const planDigest = `sha256:${"a".repeat(64)}`;
      await prisma.reassessmentPlan.create({
        data: {
          id,
          baseAssessmentId: baseId,
          ownerId: userId,
          planDigest,
          payload: {},
          status: ReassessmentPlanStatus.OPEN,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      return { id, planDigest };
    };

    const lineage = (
      input: { id: string; planDigest: string },
      overrides: Record<string, unknown> = {},
    ) =>
      prisma.assessmentReassessment.create({
        data: {
          baseAssessmentId: baseId,
          targetAssessmentId: targetId,
          planId: input.id,
          planDigest: input.planDigest,
          triggerType: ReassessmentTriggerType.MANUAL_RERUN,
          executionMode: ReassessmentExecutionMode.FULL,
          baseRuleSetVersionId: ruleSetId,
          targetRuleSetVersionId: ruleSetId,
          baseRepositoryDigest: `sha256:${"b".repeat(64)}`,
          legalEvaluationDate: new Date("2026-12-13"),
          historicalLegalBasis: false,
          idempotencyKey: randomUUID(),
          status: ReassessmentStatus.PREPARING,
          ...overrides,
        },
      });

    beforeAll(async () => {
      await prisma.$connect();
      // Only one rule set may be ACTIVE at a time, and the fixtures below must walk through ACTIVE. Earlier runs, or
      // other suites sharing this disposable database, may have left one ACTIVE; hand the slot back first. Rule sets are
      // immutable history, so this supersedes rather than deletes, and it only runs against the guarded test database.
      await prisma.complianceRuleSetVersion.updateMany({
        where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
        data: {
          lifecycleState: ArtifactLifecycleState.SUPERSEDED,
          supersededAt: new Date(),
        },
      });
      await prisma.user.create({
        data: {
          id: userId,
          email: `${userId}@example.test`,
          passwordHash: "x",
          emailVerified: true,
          failedLoginCount: 0,
        },
      });
      for (const id of [baseId, targetId]) {
        await prisma.assessment.create({
          data: { id, ownerId: userId, name: `reassessment-${id}` },
        });
      }
      const source = await prisma.legalSourceVersion.create({
        // INVALID avoids the single-DRAFT uniqueness rule, so repeated runs on one database do not collide.
        data: {
          version: `reassess-${randomUUID()}`,
          sourceManifest: {},
          status: "INVALID",
        },
      });
      legalSourceVersionId = source.id;
      const ruleSet = await prisma.complianceRuleSetVersion.create({
        data: {
          version: `reassess-rs-${randomUUID()}`,
          legalSourceVersionId,
          ruleSetDigest: "digest",
          // The publication-origin check needs a preparation run or a non-empty selected-results array.
          selectedPreparationResults: [{ fixture: true }],
        },
      });
      ruleSetId = ruleSet.id;
    });

    afterAll(async () => {
      await prisma.assessment.deleteMany({
        where: { id: { in: [baseId, targetId, ...pinnedAssessments] } },
      });
      // Rule sets are immutable history (the database refuses deletes), so the disposable fixtures stay.
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
    });

    it("refuses a BUILDING rule-set pin even when the transaction opts into historical admission", async () => {
      const assessmentId = randomUUID();
      await prisma.assessment.create({
        data: { id: assessmentId, ownerId: userId, name: "guard" },
      });
      try {
        await expect(
          prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT set_config('lcsp.rule_set_admission', 'HISTORICAL', true)`;
            await tx.assessmentCase.create({
              data: { assessmentId, ruleSetVersionId: ruleSetId },
            });
          }),
        ).rejects.toThrow(/can only pin an ACTIVE compliance rule set/u);
        const rule = await prisma.complianceRuleSetVersion.findUniqueOrThrow({
          where: { id: ruleSetId },
        });
        expect(rule.lifecycleState).toBe(ArtifactLifecycleState.BUILDING);
      } finally {
        await prisma.assessment.delete({ where: { id: assessmentId } });
      }
    });

    /** Walks a rule set through its legal lifecycle so the guard sees realistic states. */
    const ruleSetIn = async (
      target: "ACTIVE" | "SUPERSEDED" | "INVALID",
      outcome: "PASSED" | "FAILED" = "PASSED",
    ) => {
      const row = await prisma.complianceRuleSetVersion.create({
        data: {
          version: `reassess-rs-${randomUUID()}`,
          legalSourceVersionId,
          ruleSetDigest: "digest",
          selectedPreparationResults: [{ fixture: true }],
        },
      });
      const next =
        target === "INVALID"
          ? [ArtifactLifecycleState.INVALID]
          : target === "ACTIVE"
            ? [ArtifactLifecycleState.ACTIVE]
            : [
                ArtifactLifecycleState.ACTIVE,
                ArtifactLifecycleState.SUPERSEDED,
              ];
      for (const [index, lifecycleState] of next.entries()) {
        await prisma.complianceRuleSetVersion.update({
          where: { id: row.id },
          // The state-consistency check demands these timestamps with ACTIVE and SUPERSEDED.
          data:
            index === 0
              ? {
                  lifecycleState,
                  validationOutcome: outcome,
                  ...(lifecycleState === ArtifactLifecycleState.ACTIVE
                    ? { activatedAt: new Date() }
                    : {}),
                }
              : { lifecycleState, supersededAt: new Date() },
        });
      }
      return row.id;
    };

    const pinnedAssessments: string[] = [];
    const pinWith = async (
      ruleSetVersionId: string,
      optIn: boolean,
    ): Promise<string> => {
      const assessmentId = randomUUID();
      await prisma.assessment.create({
        data: { id: assessmentId, ownerId: userId, name: "pin" },
      });
      pinnedAssessments.push(assessmentId);
      await prisma.$transaction(async (tx) => {
        if (optIn) {
          await tx.$executeRaw`SELECT set_config('lcsp.rule_set_admission', 'HISTORICAL', true)`;
        }
        await tx.assessmentCase.create({
          data: { assessmentId, ruleSetVersionId },
        });
      });
      return assessmentId;
    };

    it("pins an ACTIVE rule set normally and a SUPERSEDED PASSED one only with the opt-in", async () => {
      const id = await ruleSetIn("SUPERSEDED");
      await expect(pinWith(id, false)).rejects.toThrow(
        /can only pin an ACTIVE compliance rule set/u,
      );
      const pinned = await pinWith(id, true);
      const row = await prisma.assessmentCase.findUniqueOrThrow({
        where: { assessmentId: pinned },
      });
      expect(row.ruleSetVersionId).toBe(id);
      expect(row.pinnedAt).not.toBeNull();
    });

    it("keeps the pre-existing behaviour for an ACTIVE rule set without any opt-in", async () => {
      const id = await ruleSetIn("ACTIVE");
      await expect(pinWith(id, false)).resolves.toEqual(expect.any(String));
      // Only one rule set may be ACTIVE at a time; hand the slot back for the next fixtures.
      await prisma.complianceRuleSetVersion.update({
        where: { id },
        data: {
          lifecycleState: ArtifactLifecycleState.SUPERSEDED,
          supersededAt: new Date(),
        },
      });
    });

    it("never pins an INVALID rule set, even with the opt-in", async () => {
      for (const outcome of ["PASSED", "FAILED"] as const) {
        await expect(
          pinWith(await ruleSetIn("INVALID", outcome), true),
        ).rejects.toThrow(/can only pin an ACTIVE compliance rule set/u);
      }
    });

    it("keeps a pinned rule set immutable even for a historical opt-in", async () => {
      const first = await ruleSetIn("SUPERSEDED");
      const second = await ruleSetIn("SUPERSEDED");
      const assessmentId = await pinWith(first, true);
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('lcsp.rule_set_admission', 'HISTORICAL', true)`;
          await tx.assessmentCase.update({
            where: { assessmentId },
            data: { ruleSetVersionId: second },
          });
        }),
      ).rejects.toThrow(/pin is immutable/u);
    });

    it("refuses a non-ACTIVE rule-set pin without the opt-in", async () => {
      const assessmentId = randomUUID();
      await prisma.assessment.create({
        data: { id: assessmentId, ownerId: userId, name: "guard-default" },
      });
      try {
        await expect(
          prisma.assessmentCase.create({
            data: { assessmentId, ruleSetVersionId: ruleSetId },
          }),
        ).rejects.toThrow(/can only pin an ACTIVE compliance rule set/u);
      } finally {
        await prisma.assessment.delete({ where: { id: assessmentId } });
      }
    });

    it("allows one lineage row per (base, idempotencyKey) and per target", async () => {
      const first = await plan();
      const key = randomUUID();
      await lineage(first, { idempotencyKey: key });
      const second = await plan();
      await expect(
        lineage(second, { idempotencyKey: key, targetAssessmentId: null }),
      ).rejects.toMatchObject({ code: "P2002" });
      const third = await plan();
      await expect(lineage(third)).rejects.toMatchObject({ code: "P2002" });
    });

    it("stores one pin row per repository and rejects a duplicate repository key", async () => {
      const input = await plan();
      const row = await lineage(input, { targetAssessmentId: null });
      await prisma.assessmentReassessmentRepository.create({
        data: {
          reassessmentId: row.id,
          ordinal: 0,
          repositoryKey: "backend",
          baseSnapshotId: randomUUID(),
          previousCommit: "a".repeat(40),
          targetCommit: "a".repeat(40),
          selectorType: ReassessmentSelectorType.SAME_COMMIT,
          changed: false,
        },
      });
      await expect(
        prisma.assessmentReassessmentRepository.create({
          data: {
            reassessmentId: row.id,
            ordinal: 1,
            repositoryKey: "backend",
            baseSnapshotId: randomUUID(),
            previousCommit: "a".repeat(40),
            targetCommit: "b".repeat(40),
            selectorType: ReassessmentSelectorType.BRANCH,
            changed: true,
          },
        }),
      ).rejects.toMatchObject({ code: "P2002" });
    });

    it("lets exactly one of two concurrent confirms claim an open plan", async () => {
      const input = await plan();
      const claim = () =>
        prisma.reassessmentPlan.updateMany({
          where: {
            id: input.id,
            planDigest: input.planDigest,
            status: ReassessmentPlanStatus.OPEN,
          },
          data: { status: ReassessmentPlanStatus.CONSUMED },
        });
      const results = await Promise.all([claim(), claim(), claim()]);
      expect(results.map((result) => result.count).sort()).toEqual([0, 0, 1]);
    });

    it("keeps one re-confirmation hint per source fact and removes hints with their reassessment", async () => {
      const input = await plan();
      const row = await lineage(input, { targetAssessmentId: null });
      const baseFactId = randomUUID();
      const data = {
        reassessmentId: row.id,
        targetAssessmentId: targetId,
        baseFactId,
        kind: "USE_CASE" as const,
        statement: "We rank applicants with a model.",
        useCaseId: "uc-1",
        question: null,
      };
      await prisma.assessmentReassessmentContextCandidate.create({ data });
      await expect(
        prisma.assessmentReassessmentContextCandidate.create({ data }),
      ).rejects.toMatchObject({ code: "P2002" });
      await prisma.assessmentReassessment.delete({ where: { id: row.id } });
      expect(
        await prisma.assessmentReassessmentContextCandidate.count({
          where: { reassessmentId: row.id },
        }),
      ).toBe(0);
    });

    it("cascades lineage and plan when the base is deleted without touching the target", async () => {
      const otherBase = randomUUID();
      const otherTarget = randomUUID();
      for (const id of [otherBase, otherTarget]) {
        await prisma.assessment.create({
          data: { id, ownerId: userId, name: `cascade-${id}` },
        });
      }
      const planId = randomUUID();
      const planDigest = `sha256:${"c".repeat(64)}`;
      await prisma.reassessmentPlan.create({
        data: {
          id: planId,
          baseAssessmentId: otherBase,
          ownerId: userId,
          planDigest,
          payload: {},
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      await lineage(
        { id: planId, planDigest },
        { baseAssessmentId: otherBase, targetAssessmentId: otherTarget },
      );
      await prisma.assessment.delete({ where: { id: otherBase } });
      expect(
        await prisma.assessmentReassessment.count({
          where: { planId },
        }),
      ).toBe(0);
      expect(
        await prisma.assessment.findUnique({ where: { id: otherTarget } }),
      ).not.toBeNull();
      await prisma.assessment.delete({ where: { id: otherTarget } });
    });
  },
);
