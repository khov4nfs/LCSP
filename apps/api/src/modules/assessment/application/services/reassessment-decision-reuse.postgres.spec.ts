import { afterAll, describe, expect, it } from "@jest/globals";
import { randomBytes, randomUUID } from "node:crypto";
import {
  DECISION_RESOLUTION_STATES,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_EVIDENCE_TYPES,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  DECISION_EXECUTION_METHODS,
  DECISION_REUSE_OUTCOMES,
  REASSESSMENT_EXECUTION_MODES,
} from "@lcsp/contracts/assessment-domain";
import { incrementalReassessmentPostgresFixture } from "../../../../../test/support/incremental-reassessment-postgres.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  COMPARE_FILE_STATUSES,
  COMPARE_STATUSES,
  normalizeComparePages,
} from "../../../github-integration/domain/repository-change-set.js";
import { PrismaRepositoryConnectionRepository } from "../../../github-integration/infrastructure/persistence/prisma-github-integration.repository.js";
import { deterministicUuid, sha256Hex } from "../../domain/domain-ids.js";
import { excerptSha256 } from "../../domain/evidence-rebinder.js";
import { pythonSplitlines } from "../../domain/python-splitlines.js";
import {
  assessmentEvidenceId,
  sourceEvidenceRecord,
} from "../commands/accept-assessment-evidence/evidence-identity.js";
import { EvidenceRevalidationService } from "./evidence-revalidation.service.js";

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

    it("rebinds a source excerpt moved by comment lines onto the target commit and reuses the decision in ENFORCED", async () => {
      const baseCommit = "a".repeat(40);
      const targetCommit = randomBytes(20).toString("hex");
      const code = [
        "export function verify(token: string) {",
        "  if (!token) {",
        "    throw new Error('missing');",
        "  }",
        "  return check(token);",
        "}",
        "",
        "export const verified = true;",
      ];
      const files = new Map([
        [baseCommit, code.join("\n")],
        // Only comment lines were added above the cited excerpt.
        [targetCommit, ["// one", "// two", "// three", ...code].join("\n")],
      ]);
      const excerpt = excerptSha256(pythonSplitlines(code.join("\n")), 1, 8);
      const reads: string[] = [];
      const revisions = {
        withConnectionLease: (
          _context: unknown,
          work: (provider: unknown, lease: unknown) => Promise<unknown>,
        ) =>
          work(
            {
              readTextFile: (
                _lease: unknown,
                _repository: string,
                commit: string,
                path: string,
              ) => {
                reads.push(`${commit}:${path}`);
                const text = path === "src/index.ts" && files.get(commit);
                return text
                  ? Promise.resolve(text)
                  : Promise.reject(new Error("not found"));
              },
            },
            { token: "lease" },
          ),
      };
      const revalidation = new EvidenceRevalidationService(
        revisions as never,
        new PrismaRepositoryConnectionRepository(prisma),
      );
      const fixture = await incrementalReassessmentPostgresFixture(prisma, {
        sourceEvidence: {
          path: "src/index.ts",
          startLine: 1,
          endLine: 8,
          excerptSha256: excerpt,
        },
        // The search looked elsewhere, so no changed file touches it and it is carried as-is.
        searchScope: "lib/",
        revalidation,
      });
      const baseChecksum = async () =>
        sha256Hex(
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
      expect(changeSet.complete).toBe(true);
      const target = await fixture.createTarget(
        REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
        {
          changeSet,
          reuseMode: CODE_REUSE_MODES.ENFORCED,
          verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
        },
      );
      await target.seed();
      // A replay never reads files again: the receipt is the fence.
      await target.seed();
      expect(reads).toEqual([`${targetCommit}:src/index.ts`]);
      const request = await target.submit();

      const rebound = sourceEvidenceRecord({
        path: "src/index.ts",
        startLine: 4,
        endLine: 11,
        excerptSha256: excerpt,
      });
      const reboundId = assessmentEvidenceId({
        assessmentId: target.id,
        repositoryKey: "repo",
        repositoryCommit: targetCommit,
        identity: rebound.identity,
        repositoryCount: 1,
      });
      const baseCoverage = await prisma.assessmentEvidence.findFirstOrThrow({
        where: {
          assessmentId: fixture.baseId,
          type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
        },
      });
      const targetEvidence = await prisma.assessmentEvidence.findMany({
        where: { assessmentId: target.id },
      });
      // The composite pin foreign key (assessmentId, repositoryKey, repositoryCommit) resolved on every insert.
      expect(targetEvidence).toHaveLength(2);
      expect(targetEvidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            evidenceId: reboundId,
            type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
            repositoryKey: "repo",
            repositoryCommit: targetCommit,
            contentSha256: excerpt,
            payload: rebound.payload,
          }),
          expect.objectContaining({
            evidenceId: deterministicUuid(
              `${target.id}:${baseCoverage.evidenceId}`,
            ),
            type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
            repositoryKey: "repo",
            repositoryCommit: targetCommit,
            contentSha256: baseCoverage.contentSha256,
            payload: baseCoverage.payload,
          }),
        ]),
      );
      const targetDecision =
        await prisma.assessmentRuleDecision.findFirstOrThrow({
          where: { assessmentId: target.id },
        });
      expect(targetDecision).toMatchObject({
        state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
        executionMethod: DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
        derivedFromDecisionId: fixture.baseDecision.decisionId,
      });
      const decision = ruleDecisionSchema.parse(targetDecision.decision);
      expect(decision.repositoryCommit).toBe(targetCommit);
      expect(decision.references).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ evidenceId: reboundId }),
        ]),
      );
      expect(
        await prisma.assessmentRuleAuditItem.findFirst({
          where: { requestId: request.requestId },
        }),
      ).toMatchObject({ reusedDecisionId: targetDecision.decisionId });
      expect(
        await prisma.assessmentDecisionReuseReceipt.findMany({
          where: { reassessmentId: target.lineage.id },
        }),
      ).toEqual([
        expect.objectContaining({
          receiptId: targetDecision.validationReceiptId,
          outcome: DECISION_REUSE_OUTCOMES.ACCEPTED,
          checks: expect.arrayContaining([
            expect.objectContaining({
              evidenceRebinding: [
                expect.objectContaining({
                  targetEvidenceId: reboundId,
                  startLine: 4,
                  endLine: 11,
                }),
              ],
            }),
          ]),
        }),
      ]);
      expect(await baseChecksum()).toBe(original);
    }, 30_000);
  },
);
