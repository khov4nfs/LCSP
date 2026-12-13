import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
  CHANGE_FACTORS as F,
  REVIEW_DECISIONS,
  RULE_COMPARISON_VERDICTS as V,
  RULE_LINEAGE_RELATIONSHIPS as R,
  RULE_LINEAGE_VERIFICATION_STATES as S,
  RULE_NOT_COMPARABLE_REASONS as N,
  RULE_TRANSITIONS as T,
  type RuleComparisonVerdict,
} from "@lcsp/contracts/assessment-domain";
import {
  ArtifactLifecycleState as A,
  AssessmentArtifactKind,
  ComplianceRuleSetValidationOutcome,
  LegalRequirementCoverageState,
  LegalSourceLifecycleStatus,
  type Prisma,
} from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AssessmentRuleLineageService } from "../../../compliance-rule-set/application/services/assessment-rule-lineage.service.js";
import { RuleSetRuleInputsLoader } from "../../../compliance-rule-set/infrastructure/persistence/rule-set-rule-inputs.loader.js";
import { sha256Hex } from "../../domain/domain-ids.js";
import { AssessmentComparisonSnapshotLoader } from "../../infrastructure/persistence/assessment-comparison-snapshot.loader.js";
import type { AssessmentReportLoader } from "../../infrastructure/persistence/assessment-report.loader.js";
import { AssessmentComparisonService } from "./assessment-comparison.service.js";

const databaseUrl = new URL(
  process.env.DATABASE_URL ?? "postgresql://invalid/invalid",
);
const isDisposable =
  databaseUrl.hostname === "127.0.0.1" &&
  ["55432", "55434", "55435"].includes(databaseUrl.port) &&
  databaseUrl.pathname.startsWith("/lcsp_api");

(isDisposable ? describe : describe.skip)(
  "comparison acceptance on PostgreSQL",
  () => {
    const prisma = new PrismaService();
    const inputs = new RuleSetRuleInputsLoader(prisma);
    const lineage = new AssessmentRuleLineageService(prisma, inputs);
    const projections = new Map<
      string,
      {
        sourceArtifactSha256: string;
        comparisonReport: {
          ruleSetVersionId: string;
          ruleSetVersion: string;
          ruleSetDigest: string;
          legalSourceVersionId: string;
          repositoryCommit: string;
          businessFactsDigest: string;
          verdicts: Map<string, RuleComparisonVerdict>;
        };
      }
    >();
    // This suite exercises real persistence and the snapshot assembly. The report loader's verified source projection is supplied at its storage seam.
    const reports = {
      load: ({ artifactId }: { artifactId: string }) => {
        const projection = projections.get(artifactId);
        if (!projection) throw new Error("missing report fixture");
        return Promise.resolve(projection);
      },
    } as unknown as AssessmentReportLoader;
    const service = new AssessmentComparisonService(
      new AssessmentComparisonSnapshotLoader(prisma, reports, inputs),
      lineage,
    );

    const ownerId = randomUUID();
    const foreignOwner = randomUUID();
    const commit = "a".repeat(40);
    let baseSet: string;
    let targetSet: string;
    let base: string;
    let rerun: string;
    let target: string;
    let foreign: string;

    const request = (targetAssessmentId: string, owner = ownerId) => ({
      baseAssessmentId: base,
      targetAssessmentId,
      ownerId: owner,
      correlationId: "comparison-acceptance",
    });

    async function createRuleSet(
      sourceId: string,
      rules: Array<[id: string, legalId: string]>,
    ) {
      const version = randomUUID();
      const ruleSet = await prisma.complianceRuleSetVersion.create({
        data: {
          legalSourceVersionId: sourceId,
          version,
          ruleSetDigest: sha256Hex(version),
          selectedPreparationResults: [{ fixture: true }],
        },
      });
      const requirements = new Map<string, string>();
      for (const [ordinal, [id, legalId]] of rules.entries()) {
        let requirementId = requirements.get(legalId);
        if (!requirementId) {
          const requirement = await prisma.legalRequirement.create({
            data: {
              ruleSetVersionId: ruleSet.id,
              legalRequirementId: legalId,
              title: legalId,
              proposition: legalId,
              applicabilityConditions: [],
              qualifiers: [],
              exceptions: [],
              nonRepositoryDuty: false,
              coverageState:
                LegalRequirementCoverageState.COVERED_BY_ASSESSMENT_RULES,
              contentDigest: sha256Hex(legalId),
              ordinal,
            },
          });
          requirementId = requirement.id;
          requirements.set(legalId, requirementId);
        }
        const rule = await prisma.assessmentRule.create({
          data: {
            ruleSetVersionId: ruleSet.id,
            assessmentRuleId: id,
            assessmentRuleVersion: "1",
            concept: id,
            legalIntent: id,
            applicabilityGuidance: id,
            criteria: [],
            contract: {},
            sourceFingerprint: sha256Hex(id),
            contentDigest: sha256Hex(id),
            ordinal,
          },
        });
        await prisma.assessmentRuleLegalRequirement.create({
          data: {
            ruleSetVersionId: ruleSet.id,
            assessmentRuleRowId: rule.id,
            legalRequirementRowId: requirementId,
          },
        });
      }
      return prisma.complianceRuleSetVersion.update({
        where: { id: ruleSet.id },
        data: {
          lifecycleState: A.ACTIVE,
          validationOutcome: ComplianceRuleSetValidationOutcome.PASSED,
          activatedAt: new Date(),
        },
      });
    }

    async function createAssessment(
      userId: string,
      set: Awaited<ReturnType<typeof createRuleSet>>,
      verdicts: Array<[string, RuleComparisonVerdict]>,
      repositoryCommit = commit,
    ) {
      const assessmentId = randomUUID();
      const artifactId = randomUUID();
      const digest = sha256Hex(assessmentId);
      await prisma.assessment.create({
        data: {
          id: assessmentId,
          ownerId: userId,
          name: "Comparison assessment",
        },
      });
      await prisma.assessmentCase.create({
        data: { assessmentId, ruleSetVersionId: set.id },
      });
      await prisma.assessmentArtifact.create({
        data: {
          artifactId,
          assessmentId,
          ruleSetVersionId: set.id,
          lifecycleState: A.BUILDING,
          kind: AssessmentArtifactKind.FINAL_REPORT,
          repositoryCommit,
          repositorySnapshotId: randomUUID(),
          caseRevision: 0,
          schemaVersion: ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
          contentSha256: "sha256:" + digest,
          sizeBytes: 2,
          storageRef: "comparison-test-verified-source",
        },
      });
      await prisma.assessmentArtifact.update({
        where: { artifactId },
        data: { lifecycleState: A.ACTIVE, activatedAt: new Date() },
      });
      projections.set(artifactId, {
        sourceArtifactSha256: digest,
        comparisonReport: {
          ruleSetVersionId: set.id,
          ruleSetVersion: set.version,
          ruleSetDigest: set.ruleSetDigest,
          legalSourceVersionId: set.legalSourceVersionId,
          repositoryCommit,
          businessFactsDigest: sha256Hex("same facts"),
          verdicts: new Map(verdicts),
        },
      });
      return assessmentId;
    }

    beforeAll(async () => {
      await prisma.$connect();
      // The one-ACTIVE invariant applies here too. Only mutate the disposable database guarded above.
      await prisma.complianceRuleSetVersion.updateMany({
        where: { lifecycleState: A.ACTIVE },
        data: { lifecycleState: A.SUPERSEDED, supersededAt: new Date() },
      });
      await prisma.user.createMany({
        data: [ownerId, foreignOwner].map((id) => ({
          id,
          email: id + "@example.test",
          passwordHash: "fixture",
          emailVerified: true,
          failedLoginCount: 0,
        })),
      });
      const source = await prisma.legalSourceVersion.create({
        data: {
          version: randomUUID(),
          sourceManifest: {},
          status: LegalSourceLifecycleStatus.INVALID,
        },
      });
      const previous = await createRuleSet(source.id, [
        ["same", "Q1"],
        ["old", "Q2"],
        ["split", "Q3"],
        ["unrun", "Q4"],
      ]);
      baseSet = previous.id;
      base = await createAssessment(ownerId, previous, [
        ["same", V.NON_COMPLIANT],
        ["old", V.NON_COMPLIANT],
        ["split", V.COMPLIANT],
      ]);
      rerun = await createAssessment(ownerId, previous, [
        ["same", V.COMPLIANT],
        ["old", V.NON_COMPLIANT],
        ["split", V.COMPLIANT],
        ["unrun", V.COMPLIANT],
      ]);
      await prisma.complianceRuleSetVersion.update({
        where: { id: previous.id },
        data: { lifecycleState: A.SUPERSEDED, supersededAt: new Date() },
      });
      const current = await createRuleSet(source.id, [
        ["same", "Q1"],
        ["replacement", "Q2"],
        ["part-a", "Q3"],
        ["part-b", "Q3"],
        ["new", "Q5"],
      ]);
      targetSet = current.id;
      target = await createAssessment(
        ownerId,
        current,
        [
          ["same", V.COMPLIANT],
          ["replacement", V.COMPLIANT],
          ["part-a", V.COMPLIANT],
          ["part-b", V.NON_COMPLIANT],
        ],
        "b".repeat(40),
      );
      foreign = await createAssessment(foreignOwner, current, []);
    });

    afterAll(async () => {
      await prisma.assessment.deleteMany({
        where: { ownerId: { in: [ownerId, foreignOwner] } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [ownerId, foreignOwner] } },
      });
      await prisma.$disconnect();
    });

    it("rejects cross-tenant and mixed pairs before creating lineage", async () => {
      const before = await prisma.assessmentRuleLineage.count({
        where: {
          sourceRuleSetVersionId: baseSet,
          targetRuleSetVersionId: targetSet,
        },
      });
      const missing = {
        response: {
          problem: { code: ASSESSMENT_ERROR_CODES.notFound, status: 404 },
        },
      };
      await expect(
        service.compare(request(target, foreignOwner)),
      ).rejects.toMatchObject(missing);
      await expect(service.compare(request(foreign))).rejects.toMatchObject(
        missing,
      );
      expect(
        await prisma.assessmentRuleLineage.count({
          where: {
            sourceRuleSetVersionId: baseSet,
            targetRuleSetVersionId: targetSet,
          },
        }),
      ).toBe(before);
    });

    it("pairs exact same-set IDs without materializing lineage rows", async () => {
      const result = await service.compare(request(rerun));
      expect(
        result.rules.every((row) => row.previousRuleId === row.currentRuleId),
      ).toBe(true);
      expect(result.lineage.digest).toBe(
        (await service.compare(request(rerun))).lineage.digest,
      );
      expect(
        await prisma.assessmentRuleLineage.count({
          where: {
            sourceRuleSetVersionId: baseSet,
            targetRuleSetVersionId: baseSet,
          },
        }),
      ).toBe(0);
    });

    it("creates replacement candidates once and pairs a renamed rule only after review", async () => {
      const pending = await service.compare(request(target));
      expect(
        pending.rules.filter((row) => row.lineageRelationship === R.REPLACED),
      ).toEqual(
        Array(2).fill(
          expect.objectContaining({
            transition: T.NOT_COMPARABLE,
            notComparableReason: N.LINEAGE_UNVERIFIED,
          }),
        ),
      );
      const list = await lineage.listForPair(baseSet, targetSet, "trace");
      expect(await lineage.ensure(baseSet, targetSet)).toEqual(list);
      expect(list.map((edge) => edge.relationship)).toEqual(
        expect.arrayContaining([R.UNCHANGED, R.REPLACED, R.NEW]),
      );
      const replacement = list.find(
        (edge) => edge.relationship === R.REPLACED,
      )!;
      await lineage.review({
        targetRuleSetVersionId: targetSet,
        adminId: "fixture-admin",
        correlationId: "trace",
        request: {
          baseRuleSetVersionId: baseSet,
          groupId: null,
          edgeKey: replacement.edgeKey,
          decision: REVIEW_DECISIONS.VERIFY,
        },
      });
      const verified = await service.compare(request(target));
      expect(verified.rules).toContainEqual(
        expect.objectContaining({
          previousRuleId: "old",
          currentRuleId: "replacement",
          transition: T.IMPROVED,
        }),
      );
      expect(verified.comparisonDigest).not.toBe(pending.comparisonDigest);
    });

    it("reviews a split atomically and never pairs individual members", async () => {
      const edges = await lineage.ensure(baseSet, targetSet);
      const split = edges.find((edge) => edge.relationship === R.SPLIT)!;
      const reviewed = await lineage.review({
        targetRuleSetVersionId: targetSet,
        adminId: "fixture-admin",
        correlationId: "trace",
        request: {
          baseRuleSetVersionId: baseSet,
          groupId: split.groupId,
          edgeKey: null,
          decision: REVIEW_DECISIONS.VERIFY,
        },
      });
      expect(reviewed.map((edge) => edge.verificationState)).toEqual([
        S.ADMIN_VERIFIED,
        S.ADMIN_VERIFIED,
      ]);
      const result = await service.compare(request(target));
      const rows = result.rules.filter(
        (row) => row.lineageGroupId === split.groupId,
      );
      expect(rows).toHaveLength(3);
      expect(
        rows.every(
          (row) =>
            row.notComparableReason === N.SPLIT_OR_MERGED &&
            Boolean(row.previousRuleId) !== Boolean(row.currentRuleId),
        ),
      ).toBe(true);
    });

    it("identifies a scope change across the same rule set", async () => {
      expect((await service.compare(request(rerun))).scope).toMatchObject({
        equivalent: false,
        onlyInTargetScope: ["unrun"],
      });
    });

    it("does not count a rule with no accepted decision as compliant", async () => {
      const result = await service.compare(request(rerun));
      expect(result.rules).toContainEqual(
        expect.objectContaining({
          previousRuleId: "unrun",
          previousVerdict: V.NOT_RUN,
          notComparableReason: N.NOT_RUN_BASE,
        }),
      );
      expect(result.summary).toMatchObject({
        commonRuleCount: 3,
        base: { compliant: 1 },
        target: { compliant: 2 },
      });
    });

    it("shows several changed factors without asserting cause", async () => {
      expect(
        (await service.compare(request(target))).attribution,
      ).toMatchObject({
        changedFactors: [F.REPOSITORY, F.RULE_SET],
        soleCandidate: null,
        causeEstablished: false,
      });
    });

    it("reads and exports the original report digests without changing either artifact", async () => {
      const query = {
        where: { assessmentId: { in: [base, target] } },
        orderBy: { assessmentId: "asc" },
      } satisfies Prisma.AssessmentArtifactFindManyArgs;
      const before = await prisma.assessmentArtifact.findMany(query);
      const comparison = await service.compare(request(target));
      await service.exportComparison(request(target));
      expect(comparison.base.reportDigest).toBe(
        before
          .find((row) => row.assessmentId === base)
          ?.contentSha256?.slice(7),
      );
      expect(comparison.target.reportDigest).toBe(
        before
          .find((row) => row.assessmentId === target)
          ?.contentSha256?.slice(7),
      );
      expect(await prisma.assessmentArtifact.findMany(query)).toEqual(before);
    });

    it("enforces one-sided edge shape and ordered-pair uniqueness in PostgreSQL", async () => {
      const edge = {
        sourceRuleSetVersionId: baseSet,
        targetRuleSetVersionId: targetSet,
        edgeKey: "invalid",
        sourceRuleId: "same",
        relationship: R.NEW,
        verificationState: S.AUTO_VERIFIED,
      };
      await expect(
        prisma.assessmentRuleLineage.create({ data: edge }),
      ).rejects.toThrow(/AssessmentRuleLineage_shape_check/u);
      const [candidate] = await lineage.ensure(baseSet, targetSet);
      expect(candidate).toBeDefined();
      await expect(
        prisma.assessmentRuleLineage.create({
          data: {
            sourceRuleSetVersionId: baseSet,
            targetRuleSetVersionId: targetSet,
            sourceRuleId: candidate.sourceRuleId,
            targetRuleId: candidate.targetRuleId,
            edgeKey: candidate.edgeKey,
            relationship: candidate.relationship,
            verificationState: candidate.verificationState,
          },
        }),
      ).rejects.toMatchObject({ code: "P2002" });
    });
  },
);
