import { afterAll, describe, expect, it } from "@jest/globals";
import { randomBytes } from "node:crypto";
import {
  DECISION_RESOLUTION_STATES,
  AGENT_EXECUTION_STATES,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_EVIDENCE_TYPES,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  DECISION_EXECUTION_METHODS,
  DECISION_REUSE_FAILURE_CODES,
  DECISION_REUSE_OUTCOMES,
  REASSESSMENT_EXECUTION_MODES,
  RULE_AUDIT_PROGRESS_STATES,
  RULE_AUDIT_STATUSES,
  type CodeReuseMode,
  type CodeRuleVerdict,
} from "@lcsp/contracts/assessment-domain";
import { incrementalReassessmentPostgresFixture } from "../../../../../test/support/incremental-reassessment-postgres.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  COMPARE_FILE_STATUSES,
  COMPARE_STATUSES,
  normalizeComparePages,
} from "../../../github-integration/domain/repository-change-set.js";
import { PrismaRepositoryConnectionRepository } from "../../../github-integration/infrastructure/persistence/prisma-github-integration.repository.js";
import { sha256Hex } from "../../domain/domain-ids.js";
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

const FILE = "src/index.ts";
const BASE_COMMIT = "a".repeat(40);
const CODE = [
  "export function verify(token: string) {",
  "  if (!token) {",
  "    throw new Error('missing');",
  "  }",
  "  return check(token);",
  "}",
  "",
  "export const verified = true;",
];
// Lines 1-8 of the base file are the cited excerpt.
const EXCERPT = excerptSha256(pythonSplitlines(CODE.join("\n")), 1, 8);
const COMMENTS = ["// one", "// two", "// three"];

(disposable ? describe : describe.skip)(
  "git incremental reassessment acceptance on PostgreSQL",
  () => {
    const prisma = new PrismaService();
    afterAll(async () => prisma.$disconnect());

    /**
     * Business purpose: Stand up one reassessment whose repository moved from the base commit to a new commit, with the
     * real provider-facing re-binder, the stored change set and the plan's verdict for the rule.
     * Business rules:
     * - The target file text is what the (fake) provider serves at the target commit; reads are recorded so a test can
     *   prove whether files were read at all.
     * Execution flow:
     * 1. Build the fixture with a real excerpt hash, the change set from the real normalizer and the lineage.
     * Failure cases:
     * - None; test scaffolding.
     * Side effects:
     * - Writes a disposable owner, two assessments, a plan and lineage to the guarded test database.
     */
    async function scenario(options: {
      targetCode: string[];
      reuseMode: CodeReuseMode;
      verdict: CodeRuleVerdict;
      executionMode?: (typeof REASSESSMENT_EXECUTION_MODES)[keyof typeof REASSESSMENT_EXECUTION_MODES];
      searchScope?: string;
    }) {
      const targetCommit = randomBytes(20).toString("hex");
      const files = new Map([
        [BASE_COMMIT, CODE.join("\n")],
        [targetCommit, options.targetCode.join("\n")],
      ]);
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
                const text = path === FILE && files.get(commit);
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
          path: FILE,
          startLine: 1,
          endLine: 8,
          excerptSha256: EXCERPT,
        },
        // The search looked elsewhere unless a test says otherwise, so no changed file touches it.
        searchScope: options.searchScope ?? "lib/",
        revalidation,
      });
      const changeSet = normalizeComparePages({
        repositoryKey: "repo",
        baseCommit: BASE_COMMIT,
        targetCommit,
        sourcePathPrefix: null,
        fileLimit: 300,
        pages: [
          {
            status: COMPARE_STATUSES.ahead,
            mergeBaseSha: BASE_COMMIT,
            totalCommits: 1,
            files: [
              {
                filename: FILE,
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
        options.executionMode ?? REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
        { changeSet, reuseMode: options.reuseMode, verdict: options.verdict },
      );
      return { fixture, target, reads, targetCommit, changeSet };
    }

    const receiptsOf = (reassessmentId: string) =>
      prisma.assessmentDecisionReuseReceipt.findMany({
        where: { reassessmentId },
      });
    const baseChecksum = async (baseId: string) =>
      sha256Hex(
        JSON.stringify(
          await Promise.all([
            prisma.assessmentRuleDecision.findMany({
              where: { assessmentId: baseId },
              orderBy: { decisionId: "asc" },
            }),
            prisma.assessmentEvidence.findMany({
              where: { assessmentId: baseId },
              orderBy: { evidenceId: "asc" },
            }),
            prisma.assessmentDecisionCoverage.findMany({
              where: { assessmentId: baseId },
              orderBy: { assessmentRuleId: "asc" },
            }),
          ]),
        ),
      );
    // The decision a customer sees, without ids and pins that legitimately differ between executions.
    const projection = (decision: unknown) => {
      const {
        assessmentRuleId,
        applicability,
        compliance,
        rationale,
        criteria,
      } = ruleDecisionSchema.parse(decision);
      return {
        assessmentRuleId,
        applicability,
        compliance,
        rationale,
        criteria: criteria.map(({ criterionId, outcome, rationale: why }) => ({
          criterionId,
          outcome,
          rationale: why,
        })),
      };
    };

    it("row 1: comments above the cited lines are re-bound onto the target commit and the decision is reused", async () => {
      const { fixture, target, reads, targetCommit } = await scenario({
        targetCode: [...COMMENTS, ...CODE],
        reuseMode: CODE_REUSE_MODES.ENFORCED,
        verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
      });
      const original = await baseChecksum(fixture.baseId);
      await target.seed();
      const request = await target.submit();

      const moved = sourceEvidenceRecord({
        path: FILE,
        startLine: 4,
        endLine: 11,
        excerptSha256: EXCERPT,
      });
      const reboundId = assessmentEvidenceId({
        assessmentId: target.id,
        repositoryKey: "repo",
        repositoryCommit: targetCommit,
        identity: moved.identity,
        repositoryCount: 1,
      });
      expect(reads).toEqual([`${targetCommit}:${FILE}`]);
      expect(
        await prisma.assessmentEvidence.findFirst({
          where: {
            assessmentId: target.id,
            type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
          },
        }),
      ).toMatchObject({
        evidenceId: reboundId,
        repositoryCommit: targetCommit,
        contentSha256: EXCERPT,
        payload: moved.payload,
      });
      const decision = await prisma.assessmentRuleDecision.findFirstOrThrow({
        where: { assessmentId: target.id },
      });
      expect(decision).toMatchObject({
        state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
        executionMethod: DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
        derivedFromDecisionId: fixture.baseDecision.decisionId,
      });
      expect(
        await prisma.assessmentDecisionCoverage.findFirst({
          where: { assessmentId: target.id },
        }),
      ).toMatchObject({
        resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
        currentDecisionId: decision.decisionId,
      });
      expect(
        await prisma.assessmentRuleAuditItem.findFirst({
          where: { requestId: request.requestId },
        }),
      ).toMatchObject({ reusedDecisionId: decision.decisionId });
      // Receipt: accepted, with the proof of where the excerpt moved.
      expect(await receiptsOf(target.lineage.id)).toEqual([
        expect.objectContaining({
          outcome: DECISION_REUSE_OUTCOMES.ACCEPTED,
          checks: expect.arrayContaining([
            expect.objectContaining({
              evidenceRebinding: [
                expect.objectContaining({
                  targetEvidenceId: reboundId,
                  path: FILE,
                  startLine: 4,
                  endLine: 11,
                }),
              ],
            }),
          ]),
        }),
      ]);
      expect(await baseChecksum(fixture.baseId)).toBe(original);
    }, 30_000);

    it("row 2: a cited function that really changed is never carried, even if the verdict wrongly said cosmetic", async () => {
      const edited = CODE.map((line) =>
        line.includes("check(token)") ? "  return checkStrict(token);" : line,
      );
      const { fixture, target, reads } = await scenario({
        targetCode: [...COMMENTS, ...edited],
        reuseMode: CODE_REUSE_MODES.ENFORCED,
        // The defence in depth under test: the excerpt hash no longer matches anywhere in the target file.
        verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
      });
      const original = await baseChecksum(fixture.baseId);
      await target.seed();
      const request = await target.submit();

      expect(reads).toEqual([expect.stringContaining(FILE)]);
      expect(await receiptsOf(target.lineage.id)).toEqual([
        expect.objectContaining({
          outcome: DECISION_REUSE_OUTCOMES.REJECTED,
          failureCodes: [DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED],
        }),
      ]);
      expect(
        await prisma.assessmentEvidence.count({
          where: { assessmentId: target.id },
        }),
      ).toBe(0);
      expect(
        await prisma.assessmentRuleDecision.count({
          where: { assessmentId: target.id },
        }),
      ).toBe(0);
      expect(
        await prisma.assessmentRuleAuditItem.findFirst({
          where: { requestId: request.requestId },
        }),
      ).toMatchObject({ reusedDecisionId: null });
      expect(await baseChecksum(fixture.baseId)).toBe(original);
    }, 30_000);

    it.each([
      [CODE_RULE_VERDICTS.IMPACTED, DECISION_REUSE_FAILURE_CODES.CODE_IMPACTED],
      [
        CODE_RULE_VERDICTS.UNKNOWN,
        DECISION_REUSE_FAILURE_CODES.CODE_IMPACT_UNKNOWN,
      ],
    ] as const)(
      "rows 3-6, 8: a %s verdict is rejected with %s, without reading any file and with nothing carried",
      async (verdict, failure) => {
        const { target, reads } = await scenario({
          targetCode: [...COMMENTS, ...CODE],
          reuseMode: CODE_REUSE_MODES.ENFORCED,
          verdict,
        });
        await target.seed();
        const request = await target.submit();
        expect(reads).toEqual([]);
        const [receipt] = await receiptsOf(target.lineage.id);
        expect(receipt).toMatchObject({
          outcome: DECISION_REUSE_OUTCOMES.REJECTED,
        });
        expect(receipt.failureCodes).toContain(failure);
        expect(
          await prisma.assessmentEvidence.count({
            where: { assessmentId: target.id },
          }),
        ).toBe(0);
        expect(
          await prisma.assessmentRuleAuditItem.findFirst({
            where: { requestId: request.requestId },
          }),
        ).toMatchObject({ reusedDecisionId: null });
      },
      30_000,
    );

    it("rows 3-6: SHADOW mode records the would-be code change but carries nothing and reads nothing", async () => {
      const { target, reads } = await scenario({
        targetCode: [...COMMENTS, ...CODE],
        reuseMode: CODE_REUSE_MODES.SHADOW,
        verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
      });
      await target.seed();
      const request = await target.submit();
      expect(reads).toEqual([]);
      const [receipt] = await receiptsOf(target.lineage.id);
      expect(receipt).toMatchObject({
        outcome: DECISION_REUSE_OUTCOMES.REJECTED,
      });
      expect(receipt.failureCodes).toContain(
        DECISION_REUSE_FAILURE_CODES.CODE_CHANGED,
      );
      expect(
        await prisma.assessmentRuleDecision.count({
          where: { assessmentId: target.id },
        }),
      ).toBe(0);
      expect(
        await prisma.assessmentRuleAuditItem.findFirst({
          where: { requestId: request.requestId },
        }),
      ).toMatchObject({ reusedDecisionId: null });
    }, 30_000);

    it("row 9: a missing stored change set (D5) rejects every rule with CODE_IMPACT_UNKNOWN and reads nothing", async () => {
      const { target, reads, changeSet } = await scenario({
        targetCode: [...COMMENTS, ...CODE],
        reuseMode: CODE_REUSE_MODES.ENFORCED,
        verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
      });
      await prisma.repositoryChangeSet.delete({
        where: { digest: changeSet.digest },
      });
      await target.seed();
      expect(reads).toEqual([]);
      const [receipt] = await receiptsOf(target.lineage.id);
      expect(receipt).toMatchObject({
        outcome: DECISION_REUSE_OUTCOMES.REJECTED,
      });
      expect(receipt.failureCodes).toContain(
        DECISION_REUSE_FAILURE_CODES.CODE_IMPACT_UNKNOWN,
      );
    }, 30_000);

    it("row 1 (coverage overlap) and row 11: coverage that already covers a changed file is not carried and the rule goes to Root", async () => {
      const { target, reads } = await scenario({
        targetCode: [...COMMENTS, ...CODE],
        reuseMode: CODE_REUSE_MODES.ENFORCED,
        verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
        // The search looked in the directory of the changed file.
        searchScope: "src/",
      });
      await target.seed();
      expect(reads).toEqual([]);
      const [receipt] = await receiptsOf(target.lineage.id);
      expect(receipt).toMatchObject({
        outcome: DECISION_REUSE_OUTCOMES.REJECTED,
      });
      expect(receipt.failureCodes).toContain(
        DECISION_REUSE_FAILURE_CODES.COVERAGE_SCOPE_CHANGED,
      );
    }, 30_000);

    it("receipts: a target whose coverage is no longer pending is rejected at the gate and leaves no partial write", async () => {
      const { target, targetCommit } = await scenario({
        targetCode: [...COMMENTS, ...CODE],
        reuseMode: CODE_REUSE_MODES.ENFORCED,
        verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
      });
      // Another writer already moved the rule out of PENDING before the seed transaction ran.
      await prisma.assessmentDecisionCoverage.updateMany({
        where: { assessmentId: target.id },
        data: { resolutionState: DECISION_RESOLUTION_STATES.INVESTIGATING },
      });
      await target.seed();
      expect(await receiptsOf(target.lineage.id)).toEqual([
        expect.objectContaining({
          outcome: DECISION_REUSE_OUTCOMES.REJECTED,
          failureCodes: [DECISION_REUSE_FAILURE_CODES.GATE_REJECTED],
        }),
      ]);
      expect(
        await prisma.assessmentEvidence.count({
          where: { assessmentId: target.id, repositoryCommit: targetCommit },
        }),
      ).toBe(0);
      expect(
        await prisma.assessmentRuleDecision.count({
          where: { assessmentId: target.id },
        }),
      ).toBe(0);
    }, 30_000);

    it("FULL: executes every rule in Root, seeds nothing, and produces the same decision as the re-bound reuse", async () => {
      const code = [...COMMENTS, ...CODE];
      const full = await scenario({
        targetCode: code,
        reuseMode: CODE_REUSE_MODES.ENFORCED,
        verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
        executionMode: REASSESSMENT_EXECUTION_MODES.FULL,
      });
      await full.target.seed();
      expect(full.reads).toEqual([]);
      expect(await receiptsOf(full.target.lineage.id)).toEqual([]);
      const fullRequest = await full.target.submit();
      expect(
        await prisma.assessmentRuleAuditItem.findFirst({
          where: { requestId: fullRequest.requestId },
        }),
      ).toMatchObject({ reusedDecisionId: null });
      await full.target.fakeRoot(fullRequest.requestId);

      const incremental = await scenario({
        targetCode: code,
        reuseMode: CODE_REUSE_MODES.ENFORCED,
        verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
      });
      await incremental.target.seed();
      await incremental.target.submit();

      const [fullRow, incrementalRow] = await Promise.all([
        prisma.assessmentRuleDecision.findFirstOrThrow({
          where: {
            assessmentId: full.target.id,
            state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
          },
        }),
        prisma.assessmentRuleDecision.findFirstOrThrow({
          where: {
            assessmentId: incremental.target.id,
            state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
          },
        }),
      ]);
      // Byte-equal canonical projection of what the customer receives from either execution mode.
      expect(JSON.stringify(projection(incrementalRow.decision))).toBe(
        JSON.stringify(projection(fullRow.decision)),
      );
      expect(fullRow.executionMethod).not.toBe(
        DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
      );
      expect(incrementalRow.executionMethod).toBe(
        DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
      );
    }, 60_000);

    describe("row 12: the model gateway fails during the Root run", () => {
      /**
       * Business purpose: Record a Root run that died at the model gateway, the way the runtime leaves the request.
       * Business rules:
       * - The request and the runtime are FAILED, no lease is held and no decision was written by the run.
       * Execution flow:
       * 1. Mark the request and the runtime failed.
       * Failure cases:
       * - None; test scaffolding.
       * Side effects:
       * - Updates the request and the runtime rows of the disposable database.
       */
      async function failRoot(assessmentId: string, requestId: string) {
        await prisma.assessmentRuleAuditRequest.update({
          where: { requestId },
          data: { status: RULE_AUDIT_STATUSES.FAILED },
        });
        await prisma.assessmentRuntime.update({
          where: { assessmentId },
          data: { executionState: AGENT_EXECUTION_STATES.FAILED },
        });
      }

      it("keeps the re-bound decision RESOLVED across the failure and the retry, so no rule is left to run", async () => {
        const { fixture, target } = await scenario({
          targetCode: [...COMMENTS, ...CODE],
          reuseMode: CODE_REUSE_MODES.ENFORCED,
          verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
        });
        const original = await baseChecksum(fixture.baseId);
        await target.seed();
        const request = await target.submit();
        const before = await prisma.assessmentRuleDecision.findFirstOrThrow({
          where: { assessmentId: target.id },
        });
        await failRoot(target.id, request.requestId);

        await target.retryAudit(request.requestId);
        const view = await target.auditView(request.requestId);

        expect(view.status).toBe(RULE_AUDIT_STATUSES.QUEUED);
        expect(
          view.rules.filter(
            ({ progress }) =>
              progress !== RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
          ),
        ).toEqual([]);
        expect(
          await prisma.assessmentDecisionCoverage.findFirst({
            where: { assessmentId: target.id },
          }),
        ).toMatchObject({
          resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
          currentDecisionId: before.decisionId,
        });
        expect(
          await prisma.assessmentRuleDecision.findMany({
            where: { assessmentId: target.id },
          }),
        ).toEqual([before]);
        expect(await receiptsOf(target.lineage.id)).toHaveLength(1);
        expect(await baseChecksum(fixture.baseId)).toBe(original);
      }, 30_000);

      it("re-runs only the unresolved rule after the failure", async () => {
        const { target } = await scenario({
          targetCode: [...COMMENTS, ...CODE],
          reuseMode: CODE_REUSE_MODES.ENFORCED,
          // The rule was impacted, so nothing was carried and Root has to decide it.
          verdict: CODE_RULE_VERDICTS.IMPACTED,
        });
        await target.seed();
        const request = await target.submit();
        await failRoot(target.id, request.requestId);

        await target.retryAudit(request.requestId);
        const view = await target.auditView(request.requestId);

        expect(view.status).toBe(RULE_AUDIT_STATUSES.QUEUED);
        expect(
          view.rules
            .filter(
              ({ progress }) =>
                progress !== RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
            )
            .map(({ assessmentRuleId }) => assessmentRuleId),
        ).toEqual(["R-1"]);
        expect(
          await prisma.assessmentDecisionCoverage.findFirst({
            where: { assessmentId: target.id },
          }),
        ).toMatchObject({
          resolutionState: DECISION_RESOLUTION_STATES.PENDING,
          currentDecisionId: null,
        });
        expect(
          await prisma.assessmentRuleDecision.count({
            where: { assessmentId: target.id },
          }),
        ).toBe(0);
        // The retried Root run completes the one unresolved rule.
        await target.fakeRoot(request.requestId);
        expect(
          (await target.auditView(request.requestId)).rules.map(
            ({ progress }) => progress,
          ),
        ).toEqual([RULE_AUDIT_PROGRESS_STATES.RESULT_READY]);
      }, 30_000);
    });
  },
);
