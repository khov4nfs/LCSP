import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { HttpStatus } from "@nestjs/common";
import { ruleDecisionSchema } from "@lcsp/contracts/assessment";
import {
  CODE_REUSE_MODES,
  LEGAL_CHANGE_TYPES,
  LEGAL_DEPENDENCY_COMPLETENESS,
  DECISION_REUSE_FAILURE_CODES,
  REASSESSMENT_BUSINESS_CONTEXT_MODES,
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_NEW_RULE_SCOPES,
  REASSESSMENT_PLAN_REASONS,
  REASSESSMENT_RULE_ACTIONS,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  REVIEW_DECISIONS,
  type LegalDependencyManifest,
  type ReassessmentExecutionMode,
  type ReassessmentNewRuleScope,
  type ReassessmentPreviewResponse,
} from "@lcsp/contracts/assessment-domain";
import {
  LEGAL_EFFECTIVE_PROVISION_ISSUES,
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
} from "@lcsp/contracts/legal-source";
import {
  ArtifactLifecycleState,
  AssessmentAuditMode,
  AssessmentLifecycleState,
  AssessmentDecisionRecordState,
  AssessmentRuleLineageRelationship,
  AssessmentRuleLineageVerificationState,
  AssessmentRuleAuditScopeMode,
  AssessmentRuleAuditStatus,
  ComplianceRuleSetValidationOutcome,
  DecisionExecutionMethod,
  DecisionReuseOutcome,
  LegalSourceLifecycleStatus,
  ReassessmentPlanStatus,
  RepositoryScanJobStatus,
  RepositoryScanTriggerSource,
  type Prisma,
} from "@prisma/client";

import { incrementalReassessmentPostgresFixture } from "../../../../../test/support/incremental-reassessment-postgres.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AssessmentRuleLineageService } from "../../../compliance-rule-set/application/services/assessment-rule-lineage.service.js";
import { LegalChangeAnalyzerService } from "../../../compliance-rule-set/application/services/legal-change-analyzer.service.js";
import {
  computeLegalDependencyDigest,
  digestLegalDependency,
  EFFECT_POLICY_REVISION,
} from "../../../compliance-rule-set/domain/legal-dependency-manifest.js";
import { RuleSetRuleInputsLoader } from "../../../compliance-rule-set/infrastructure/persistence/rule-set-rule-inputs.loader.js";
import { ReassessmentConfirmService } from "./reassessment-confirm.service.js";
import { ReassessmentDecisionReuseService } from "./reassessment-decision-reuse.service.js";
import { ReassessmentLegalImpactService } from "./reassessment-legal-impact.service.js";
import { ReassessmentPlanService } from "./reassessment-plan.service.js";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
const runOnDisposablePostgres =
  url.hostname === "127.0.0.1" &&
  url.username === "postgres" &&
  url.port === process.env.LCSP_TEST_POSTGRES_PORT &&
  url.pathname === `/${process.env.LCSP_TEST_POSTGRES_DB}` &&
  /^\/lcsp_api_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/u.test(url.pathname);

const now = new Date("2026-12-14T08:00:00.000Z");
const commit = "a".repeat(40);
const actions = REASSESSMENT_RULE_ACTIONS;
const reasons = REASSESSMENT_PLAN_REASONS;
const modes = REASSESSMENT_EXECUTION_MODES;
const newScopes = REASSESSMENT_NEW_RULE_SCOPES;
const baseRules = [
  "unchanged",
  "threshold",
  "definition",
  "exception",
  "blocked",
  "repealed",
  "legacy",
  "later-review",
];
const targetRules = [
  ...baseRules.filter((id) => id !== "repealed"),
  "new-obligation",
];

// Model one reviewed change per obligation. The separate loader integration suite derives the same projection from graph rows.
function manifest(
  assessmentRuleId: string,
  changes: Partial<Omit<LegalDependencyManifest, "dependencyDigest">> = {},
): LegalDependencyManifest {
  const input = {
    assessmentRuleId,
    primaryProvisions: [
      {
        documentId: "law",
        locator: assessmentRuleId,
        contentSha256: digestLegalDependency(assessmentRuleId),
      },
    ],
    definitions: [],
    exceptions: [],
    exceptionTextDigests: [],
    applicabilityConditions: [],
    semanticClaimIds: [],
    effectDependencies: [],
    incomingRelations: [],
    effectiveDate: "2026-12-14",
    effectPolicyRevision: EFFECT_POLICY_REVISION,
    semanticClosureDigest: digestLegalDependency([]),
    effectiveContentDigest: digestLegalDependency(assessmentRuleId),
    incomingRelationsDigest: digestLegalDependency([]),
    ruleContentDigest: digestLegalDependency([assessmentRuleId, "v1"]),
    completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
    incompleteReasons: [],
    ...changes,
  };
  return { ...input, dependencyDigest: computeLegalDependencyDigest(input) };
}

const incomingAmendment = {
  matchKey: "amendment-exception",
  kind: LEGAL_RELATION_KINDS.AMENDS,
  fromDocumentId: "amending-law",
  reviewState: LEGAL_RELATION_REVIEW_STATES.CONFIRMED,
  evidenceSha256: digestLegalDependency("Adds a conditional exception"),
};

(runOnDisposablePostgres ? describe : describe.skip)(
  "incremental reassessment acceptance matrix",
  () => {
    const prisma = new PrismaService();
    const ownerId = randomUUID();
    const baseAssessmentId = randomUUID();
    const snapshotId = randomUUID();
    const baseRuleSetId = randomUUID();
    const targetRuleSetId = randomUUID();
    const targetSourceId = randomUUID();
    const pendingChange = manifest("blocked", {
      completeness: LEGAL_DEPENDENCY_COMPLETENESS.UNRESOLVED,
      effectDependencies: [
        {
          relationId: "pending",
          issue: LEGAL_EFFECTIVE_PROVISION_ISSUES.NOT_CONFIRMED,
        },
      ],
    });
    const targetManifests = new Map(
      targetRules.map((id) => [id, manifest(id)]),
    );
    targetManifests.set(
      "threshold",
      manifest("threshold", {
        effectiveContentDigest: digestLegalDependency("60 days"),
      }),
    );
    targetManifests.set(
      "definition",
      manifest("definition", {
        definitions: [
          {
            documentId: "law",
            locator: "definition-of-covered-system",
            contentSha256: digestLegalDependency("New definition"),
          },
        ],
      }),
    );
    targetManifests.set(
      "exception",
      manifest("exception", {
        incomingRelations: [incomingAmendment],
        incomingRelationsDigest: digestLegalDependency([incomingAmendment]),
      }),
    );
    targetManifests.set("blocked", pendingChange);
    targetManifests.set(
      "later-review",
      manifest("later-review", {
        effectiveContentDigest: digestLegalDependency(
          "Amendment confirmed after the base audit",
        ),
      }),
    );

    // This boundary fixture exposes only the live law. Any accidental rebuild of the old projection fails the test.
    const resolver = {
      build: jest.fn(
        async (
          _db: unknown,
          { ruleSetVersionId }: { ruleSetVersionId: string },
        ) => {
          expect(ruleSetVersionId).toBe(targetRuleSetId);
          return targetManifests;
        },
      ),
    };
    const lineage = new AssessmentRuleLineageService(
      prisma,
      new RuleSetRuleInputsLoader(prisma),
    );
    const analyzer = new LegalChangeAnalyzerService(prisma, resolver as never);
    const impact = new ReassessmentLegalImpactService(
      lineage,
      resolver as never,
      analyzer,
    );
    const admission = {
      admitInTx: jest.fn(async () => ({
        admitted: true,
        historical: false,
        ruleSetVersionId: targetRuleSetId,
        ruleSetDigest: "target-rule-set",
        legalSourceVersionId: targetSourceId,
      })),
    };
    const revisions = {
      resolveForReassessment: jest.fn(async () => ({ commitSha: commit })),
    };
    const reuse = new ReassessmentDecisionReuseService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      resolver as never,
    );
    // Code never changes in this scenario, so code impact is consulted only for its rollout mode.
    const codeImpact = { reuseMode: () => CODE_REUSE_MODES.SHADOW };
    const planner = new ReassessmentPlanService(
      prisma,
      admission as never,
      revisions as never,
      impact,
      reuse,
      codeImpact as never,
    );
    const confirmer = new ReassessmentConfirmService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      revisions as never,
      impact,
      reuse,
    );

    const context = {
      baseAssessmentId,
      ownerId,
      correlationId: randomUUID(),
      now,
    };

    async function createRuleSet(
      db: Prisma.TransactionClient,
      id: string,
      sourceId: string,
      ruleIds: readonly string[],
    ) {
      await db.legalSourceVersion.create({
        data: {
          id: sourceId,
          version: sourceId,
          sourceManifest: {},
          status: LegalSourceLifecycleStatus.INVALID,
        },
      });
      await db.complianceRuleSetVersion.create({
        data: {
          id,
          version: id,
          ruleSetDigest: "catalog-" + id,
          legalSourceVersionId: sourceId,
          selectedPreparationResults: [{ fixture: true }],
        },
      });
      await db.assessmentRule.createMany({
        data: ruleIds.map((assessmentRuleId, ordinal) => ({
          ruleSetVersionId: id,
          assessmentRuleId,
          ordinal,
          assessmentRuleVersion: "v1",
          concept: assessmentRuleId,
          legalIntent: "Compliance fixture",
          applicabilityGuidance: "Check the cited provision",
          criteria: [],
          contract: {},
          sourceFingerprint: "row-" + id,
          contentDigest: manifest(assessmentRuleId).ruleContentDigest,
        })),
      });
    }

    beforeAll(async () => {
      await prisma.$connect();
      await prisma.$transaction(async (db) => {
        // Only one rule set may be ACTIVE at a time. Another suite sharing this disposable database may have left one
        // ACTIVE; hand the slot back first. Rule sets are immutable history, so this supersedes rather than deletes.
        await db.complianceRuleSetVersion.updateMany({
          where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
          data: {
            lifecycleState: ArtifactLifecycleState.SUPERSEDED,
            supersededAt: new Date(),
          },
        });
        const connectionId = randomUUID();
        const scanId = randomUUID();
        const repository = {
          repositoryId: "1000",
          repositoryFullName: "example/reassessment",
        };
        await createRuleSet(db, baseRuleSetId, randomUUID(), baseRules);
        await createRuleSet(db, targetRuleSetId, targetSourceId, targetRules);
        // Why: Postgres enforces ComplianceRuleSetVersion_single_active_idx (at most one ACTIVE rule set at a time),
        // and earlier integration suites sharing the disposable test database may leave an ACTIVE row behind.
        // How: Transition any existing ACTIVE rule set version to SUPERSEDED inside this setup transaction before
        // promoting baseRuleSetId through ACTIVE -> SUPERSEDED, matching reassessment-schema.postgres.spec.ts.
        // Invariant: Only runs inside the runOnDisposablePostgres-guarded fixture setup and preserves immutable history.
        await db.complianceRuleSetVersion.updateMany({
          where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
          data: {
            lifecycleState: ArtifactLifecycleState.SUPERSEDED,
            supersededAt: now,
          },
        });
        await db.complianceRuleSetVersion.update({
          where: { id: baseRuleSetId },
          data: {
            lifecycleState: ArtifactLifecycleState.ACTIVE,
            validationOutcome: ComplianceRuleSetValidationOutcome.PASSED,
            activatedAt: now,
          },
        });
        await db.user.create({
          data: {
            id: ownerId,
            email: ownerId + "@example.test",
            passwordHash: "fixture",
            emailVerified: true,
            failedLoginCount: 0,
          },
        });
        await db.assessment.create({
          data: {
            id: baseAssessmentId,
            ownerId,
            name: "Finished assessment",
            lifecycleState: AssessmentLifecycleState.COMPLETE,
            lifecycleRevision: 1,
          },
        });
        await db.repositoryConnection.create({
          data: {
            id: connectionId,
            assessmentId: baseAssessmentId,
            userId: ownerId,
            ...repository,
            installationId: randomUUID(),
            repositoryName: "reassessment",
            defaultBranch: "main",
            permissions: {},
          },
        });
        await db.repositorySnapshot.create({
          data: {
            id: snapshotId,
            assessmentId: baseAssessmentId,
            connectionId,
            ...repository,
            commitSha: commit,
            actorId: ownerId,
            providerMetadata: {},
          },
        });
        await db.repositoryScanJob.create({
          data: {
            id: scanId,
            assessmentId: baseAssessmentId,
            snapshotId,
            idempotencyKey: randomUUID(),
            triggerSource: RepositoryScanTriggerSource.TRUSTED,
            status: RepositoryScanJobStatus.COMPLETED,
            correlationId: context.correlationId,
          },
        });
        await db.assessmentCase.create({
          data: {
            assessmentId: baseAssessmentId,
            ruleSetVersionId: baseRuleSetId,
            auditMode: AssessmentAuditMode.CUSTOMER_SELECTED,
            repositories: {
              create: {
                repositoryKey: "app",
                ordinal: 0,
                connectionId,
                ...repository,
                repositorySnapshotId: snapshotId,
                repositoryScanJobId: scanId,
                repositoryCommit: commit,
              },
            },
          },
        });
        await db.assessmentRuleAuditRequest.create({
          data: {
            requestId: randomUUID(),
            assessmentId: baseAssessmentId,
            requestRevision: 1,
            idempotencyKey: randomUUID(),
            requestDigest: "old-audit",
            ruleSetVersionId: baseRuleSetId,
            ruleSetDigest: "base-rule-set",
            repositorySnapshotId: snapshotId,
            repositoryCommit: commit,
            scopeMode: AssessmentRuleAuditScopeMode.SELECTED_RULES,
            status: AssessmentRuleAuditStatus.COMPLETED,
            completedAt: now,
            legalEvaluationAt: now,
            rules: {
              create: baseRules.map((assessmentRuleId, ordinal) => {
                const oldManifest = manifest(assessmentRuleId);
                return {
                  assessmentRuleId,
                  ordinal,
                  assessmentRuleVersion: "v1",
                  // A legacy item has no earlier legal proof. Preview must never reconstruct it from current law.
                  ...(assessmentRuleId === "legacy"
                    ? {}
                    : {
                        legalDependencyDigest: oldManifest.dependencyDigest,
                        legalDependencyManifest: oldManifest,
                      }),
                };
              }),
            },
          },
        });
        await db.complianceRuleSetVersion.update({
          where: { id: baseRuleSetId },
          data: {
            lifecycleState: ArtifactLifecycleState.SUPERSEDED,
            supersededAt: now,
          },
        });
      });
    });

    afterAll(async () => {
      await prisma.assessment.deleteMany({
        where: { id: baseAssessmentId, ownerId },
      });
      await prisma.repositoryConnection.deleteMany({
        where: { userId: ownerId },
      });
      await prisma.user.deleteMany({ where: { id: ownerId } });
      await prisma.$disconnect();
    });

    const preview = (
      newRuleScope: ReassessmentNewRuleScope = newScopes.NOTIFY_ONLY,
      executionMode: ReassessmentExecutionMode = modes.INCREMENTAL,
    ) =>
      planner.preview({
        ...context,
        request: {
          repositories: [
            {
              baseRepositorySnapshotId: snapshotId,
              selector: { type: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT },
            },
          ],
          legalVersion: {
            type: REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET,
            ruleSetVersionId: targetRuleSetId,
          },
          scope: {
            type: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
            rules: [],
          },
          businessContextMode:
            REASSESSMENT_BUSINESS_CONTEXT_MODES.COLLECT_AGAIN,
          executionMode,
          newRuleScope,
        },
      });

    function rule(previewed: ReassessmentPreviewResponse, id: string) {
      const entry = previewed.plan.legalImpact?.rulePlan.find(
        (item) => item.assessmentRuleId === id,
      );
      expect(entry).toBeDefined();
      return entry;
    }

    const confirm = (
      previewed: ReassessmentPreviewResponse,
      unmapped: string[],
      review: string[],
    ) =>
      confirmer.confirm({
        ...context,
        request: {
          planId: previewed.planId,
          planDigest: previewed.planDigest,
          idempotencyKey: randomUUID(),
          acknowledgedUnmappedRuleIds: unmapped,
          acknowledgedReviewRuleIds: review,
        },
      });

    it("plans revalidation for unchanged law at the same commit", async () => {
      const result = await preview();
      expect(rule(result, "unchanged")).toMatchObject({
        action: actions.REVALIDATE,
        reasons: [reasons.NO_LEGAL_CHANGE],
      });
      expect(result.plan.repositories).toMatchObject([
        { previousCommit: commit, targetCommit: commit, changed: false },
      ]);
    });

    it("keeps an amended threshold in executable scope for reevaluation", async () => {
      const result = await preview();
      expect(rule(result, "threshold")).toMatchObject({
        action: actions.REEVALUATE,
        reasons: [reasons.PROVISIONS_CHANGED],
      });
      expect(result.plan.selectedRules).toContainEqual({
        assessmentRuleId: "threshold",
        assessmentRuleVersion: "v1",
      });
    });

    it("reinvestigates a rule whose governing definition changed", async () => {
      expect(rule(await preview(), "definition")).toMatchObject({
        action: actions.REINVESTIGATE,
        reasons: [reasons.DEFINITIONS_CHANGED],
      });
    });

    it("reevaluates an exception introduced by a new incoming amendment", async () => {
      const result = await preview();
      expect(rule(result, "exception")).toMatchObject({
        action: actions.REEVALUATE,
        needsHumanReview: true,
      });
      expect(result.plan.legalImpact?.changes).toContainEqual(
        expect.objectContaining({
          type: LEGAL_CHANGE_TYPES.EXCEPTION_ADDED,
          affectedRuleIds: ["exception"],
        }),
      );
    });

    it("notifies about new obligations and executes them only with explicit scope", async () => {
      const [notice, included] = [
        await preview(),
        await preview(newScopes.INCLUDE),
      ];
      const newRule = {
        assessmentRuleId: "new-obligation",
        assessmentRuleVersion: "v1",
      };
      expect(notice.plan.legalImpact?.newRules).toEqual([newRule]);
      expect(rule(notice, "new-obligation")?.action).toBe(actions.NEW_RULE);
      expect(notice.plan.selectedRules).not.toContainEqual(newRule);
      expect(included.plan.selectedRules).toContainEqual(newRule);
    });

    it("lists a repealed obligation and requires unmapped acknowledgement", async () => {
      const result = await preview();
      expect(result.plan.legalImpact?.removedRules).toEqual([
        { assessmentRuleId: "repealed", assessmentRuleVersion: "v1" },
      ]);
      expect(rule(result, "repealed")?.action).toBe(actions.REMOVED_RULE);
      await expect(confirm(result, [], ["blocked"])).rejects.toMatchObject({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        response: {
          problem: {
            code: REASSESSMENT_ERROR_CODES.UNMAPPED_RULES_NOT_ACKNOWLEDGED,
          },
        },
      });
    });

    it("excludes unresolved amendments and requires review acknowledgement", async () => {
      const result = await preview(newScopes.INCLUDE, modes.FULL);
      expect(rule(result, "blocked")).toMatchObject({
        action: actions.REQUIRES_REVIEW,
        reasons: [reasons.EFFECT_UNRESOLVED],
      });
      expect(result.plan.legalImpact?.reviewRules).toEqual([
        { assessmentRuleId: "blocked", assessmentRuleVersion: "v1" },
      ]);
      await expect(confirm(result, ["repealed"], [])).rejects.toMatchObject({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        response: {
          problem: {
            code: REASSESSMENT_ERROR_CODES.REVIEW_RULES_NOT_ACKNOWLEDGED,
          },
        },
      });
    });

    it("reinvestigates a legacy rule without inferring an audit-time manifest", async () => {
      expect(rule(await preview(), "legacy")).toMatchObject({
        action: actions.REINVESTIGATE,
        reasons: [reasons.BASE_MANIFEST_MISSING],
      });
    });

    it("uses the stored audit-time projection when a relation was later confirmed", async () => {
      expect(rule(await preview(), "later-review")).toMatchObject({
        action: actions.REEVALUATE,
        reasons: [reasons.PROVISIONS_CHANGED],
      });
    });

    it("keeps the plan open when the live legal projection changes before confirm", async () => {
      const result = await preview();
      targetManifests.set("blocked", manifest("blocked"));
      try {
        await expect(
          confirm(result, ["repealed"], ["blocked"]),
        ).rejects.toMatchObject({
          status: HttpStatus.CONFLICT,
          response: {
            problem: {
              code: REASSESSMENT_ERROR_CODES.LEGAL_PROJECTION_CHANGED,
            },
          },
        });
        const row = await prisma.reassessmentPlan.findUniqueOrThrow({
          where: { id: result.planId },
        });
        expect(row.status).toBe(ReassessmentPlanStatus.OPEN);
      } finally {
        targetManifests.set("blocked", pendingChange);
      }
    });

    it("requires a new preview when an admin reviews lineage after planning", async () => {
      await lineage.ensure(baseRuleSetId, targetRuleSetId);
      const edge = await prisma.assessmentRuleLineage.create({
        data: {
          sourceRuleSetVersionId: baseRuleSetId,
          targetRuleSetVersionId: targetRuleSetId,
          sourceRuleId: "repealed",
          targetRuleId: "unchanged",
          edgeKey: "repealed→unchanged",
          relationship: AssessmentRuleLineageRelationship.REPLACED,
          verificationState:
            AssessmentRuleLineageVerificationState.PENDING_ADMIN_REVIEW,
        },
      });
      try {
        const result = await preview();
        expect(rule(result, "unchanged")?.action).toBe(actions.REQUIRES_REVIEW);
        await lineage.review({
          targetRuleSetVersionId: targetRuleSetId,
          adminId: ownerId,
          correlationId: context.correlationId,
          request: {
            baseRuleSetVersionId: baseRuleSetId,
            groupId: null,
            edgeKey: edge.edgeKey,
            decision: REVIEW_DECISIONS.VERIFY,
          },
        });
        await expect(
          confirm(result, ["repealed"], ["blocked", "unchanged"]),
        ).rejects.toMatchObject({
          status: HttpStatus.CONFLICT,
          response: {
            problem: {
              code: REASSESSMENT_ERROR_CODES.LEGAL_PROJECTION_CHANGED,
            },
          },
        });
        const row = await prisma.reassessmentPlan.findUniqueOrThrow({
          where: { id: result.planId },
        });
        expect(row.status).toBe(ReassessmentPlanStatus.OPEN);
      } finally {
        await prisma.assessmentRuleLineage.delete({ where: { id: edge.id } });
      }
    });

    it("matches FULL outcomes while skipping deterministic Root investigation for revalidated coverage", async () => {
      const fixture = await incrementalReassessmentPostgresFixture(prisma);
      const full = await fixture.createTarget(modes.FULL);
      const incremental = await fixture.createTarget(modes.INCREMENTAL);
      const root = jest.fn(async (id: string, requestId: string) => {
        expect(id).toBe(full.id);
        return full.fakeRoot(requestId);
      });
      try {
        for (const target of [full, incremental]) {
          await target.seed();
          const audit = await target.submit();
          // The deterministic fake emits the same investigation outcome only where the audit requires work.
          const items = await prisma.assessmentRuleAuditItem.findMany({
            where: { requestId: audit.requestId },
          });
          expect(items).toHaveLength(1);
          if (items.some(({ reusedDecisionId }) => !reusedDecisionId)) {
            await root(target.id, audit.requestId);
          }
        }
        expect(root).toHaveBeenCalledTimes(1);
        const readAccepted = (assessmentId: string) =>
          prisma.assessmentRuleDecision.findMany({
            where: {
              assessmentId,
              state: AssessmentDecisionRecordState.ACCEPTED,
            },
            orderBy: { assessmentRuleId: "asc" },
          });
        const project = (rows: Awaited<ReturnType<typeof readAccepted>>) =>
          rows.map((row) => {
            const { assessmentRuleId, applicability, compliance, criteria } =
              ruleDecisionSchema.parse(row.decision);
            return {
              assessmentRuleId,
              applicability,
              compliance,
              criteria: criteria.map(({ criterionId, outcome }) => ({
                criterionId,
                outcome,
              })),
            };
          });
        const [fullRows, incrementalRows] = await Promise.all([
          readAccepted(full.id),
          readAccepted(incremental.id),
        ]);
        expect(fullRows).toHaveLength(1);
        expect(incrementalRows).toHaveLength(1);
        expect(project(incrementalRows)).toEqual(project(fullRows));
        expect(incrementalRows[0]).toMatchObject({
          executionMethod: DecisionExecutionMethod.REVALIDATED_REUSE,
          derivedFromDecisionId: fixture.baseDecision.decisionId,
          ruleSetVersionId: incremental.targetRuleSet.id,
        });
        expect(
          ruleDecisionSchema.parse(incrementalRows[0].decision),
        ).toMatchObject({
          ruleSetVersionId: incremental.targetRuleSet.id,
          repositorySnapshotId: incremental.pin.repositorySnapshotId,
          legalContextRefs: fixture.baseDecision.decision.legalContextRefs,
        });
      } finally {
        await prisma.assessment.deleteMany({
          where: {
            id: { in: [fixture.baseId, full.id, incremental.id] },
            ownerId: fixture.ownerId,
          },
        });
      }
    }, 30_000);
  },
);
