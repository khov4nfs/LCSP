import { computeRepositorySetDigest } from "@lcsp/contracts/assessment-domain";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  LegalSourceLifecycleStatus,
  PrismaClient,
  type Prisma,
} from "@prisma/client";
import { ServiceUnavailableException } from "@nestjs/common";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { randomUUID } from "node:crypto";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  RULE_DECISION_GAP_SOURCES,
} from "@lcsp/contracts/assessment";
import {
  TRACKING_ACTION_REASONS,
  TRACKING_CHANGE_TYPES,
  TRACKING_FRESHNESS_STATUSES,
  TRACKING_RULE_OUTCOMES,
  TRACKING_TRUST_STATUSES,
  TRACKING_UNTRUSTED_REASONS,
} from "@lcsp/contracts/assessment-domain";
import { AssessmentTrackingLoader } from "../src/modules/assessment/infrastructure/persistence/assessment-tracking.loader.js";
import { PrismaService } from "../src/infrastructure/prisma/prisma.service.js";

const dbUrl =
  process.env.DATABASE_URL ??
  process.env.PHASE25_DATABASE_URL ??
  "postgresql://postgres:postgres@127.0.0.1:55432/lcsp_api_test?schema=public";

// Real PostgreSQL fixture writes, cascades and canonical reads use an integration deadline.
jest.setTimeout(30_000);

describe("AssessmentTrackingLoader Real PostgreSQL Integration & SQL Parity", () => {
  let prisma: PrismaClient;
  let loader: AssessmentTrackingLoader;

  const testSuffix = randomUUID();
  const userId = `user-parity-${testSuffix}`;
  const commitSha = "a000000000000000000000000000000000000001";

  let legalSourceId: string;
  let prepRunId: string;
  let ruleSetVersionId: string;
  let createdRuleSet = false;
  let createdRuleId: string | null = null;
  let recordedQueryCount = 0;

  async function cleanup() {
    await prisma.repositoryScanJob.deleteMany({
      where: { assessment: { ownerId: userId } },
    });
    await prisma.repositorySnapshot.deleteMany({
      where: { assessment: { ownerId: userId } },
    });
    await prisma.repositoryConnection.deleteMany({ where: { userId } });
    await prisma.assessment.deleteMany({ where: { ownerId: userId } });
  }

  async function seedPinnedRepository(
    assessmentId: string,
    repoFullName = "org/test-repo",
  ) {
    const connectionId = `conn-${randomUUID()}`;
    const snapshotId = randomUUID();
    const scanJobId = randomUUID();

    await prisma.repositoryConnection.create({
      data: {
        id: connectionId,
        assessmentId,
        userId,
        installationId: `inst-${connectionId}`,
        repositoryId: `repo-${connectionId}`,
        repositoryName: "test-repo",
        repositoryFullName: repoFullName,
        defaultBranch: "main",
        permissions: { contents: "READ" },
        status: "ACTIVE",
      },
    });

    await prisma.repositorySnapshot.create({
      data: {
        id: snapshotId,
        assessmentId,
        connectionId,
        repositoryId: `repo-${connectionId}`,
        repositoryFullName: repoFullName,
        branch: "main",
        ref: "refs/heads/main",
        commitSha,
        providerMetadata: { source: "test" },
        actorId: userId,
        status: "READY",
      },
    });

    await prisma.repositoryScanJob.create({
      data: {
        id: scanJobId,
        assessmentId,
        snapshotId,
        idempotencyKey: `scan-${scanJobId}`,
        triggerSource: "MANUAL",
        status: "COMPLETED",
        attemptCount: 1,
        correlationId: `corr-${scanJobId}`,
      },
    });

    return { connectionId, snapshotId, scanJobId };
  }

  async function resolveDecisionCoverage(
    assessmentId: string,
    ruleId: string,
    decisionId: string,
  ) {
    await prisma.assessmentDecisionCoverage.create({
      data: {
        assessmentId,
        assessmentRuleId: ruleId,
        ruleSetVersionId,
        assessmentRuleVersion: "1.0.0",
        resolutionState: "PENDING",
      },
    });

    await prisma.assessmentDecisionCoverage.update({
      where: {
        assessmentId_assessmentRuleId: {
          assessmentId,
          assessmentRuleId: ruleId,
        },
      },
      data: {
        resolutionState: "INVESTIGATING",
      },
    });

    await prisma.assessmentDecisionCoverage.update({
      where: {
        assessmentId_assessmentRuleId: {
          assessmentId,
          assessmentRuleId: ruleId,
        },
      },
      data: {
        resolutionState: "RESOLVED",
        currentDecisionId: decisionId,
        decisionRevision: 1,
      },
    });
  }

  beforeAll(async () => {
    prisma = new PrismaClient({
      adapter: new PrismaPg(dbUrl),
      log: [{ emit: "event", level: "query" }],
    });
    (
      prisma as unknown as {
        $on: (event: "query", listener: () => void) => void;
      }
    ).$on("query", () => {
      recordedQueryCount++;
    });
    await prisma.$connect();
    loader = new AssessmentTrackingLoader(prisma as unknown as PrismaService);

    // Setup or reuse active rule set hierarchy
    const existingRuleSet = await prisma.complianceRuleSetVersion.findFirst({
      where: { lifecycleState: "ACTIVE" },
      select: { id: true },
    });

    if (existingRuleSet) {
      ruleSetVersionId = existingRuleSet.id;
    } else {
      createdRuleSet = true;
      legalSourceId = randomUUID();
      prepRunId = randomUUID();
      ruleSetVersionId = randomUUID();

      await prisma.legalSourceVersion.create({
        data: {
          id: legalSourceId,
          version: `legalSource-${testSuffix}`,
          // SQL parity exercises an activated historical pin instead of an editable draft.
          status: LegalSourceLifecycleStatus.ACTIVE,
          activatedAt: new Date(),
          sourceManifest: {},
        },
      });

      await prisma.ruleSetPreparationRun.create({
        data: {
          id: prepRunId,
          idempotencyKey: `prep-${testSuffix}`,
          legalSourceVersionId: legalSourceId,
          requestedBy: userId,
          correlationId: `corr-${testSuffix}`,
          executionState: "SUCCEEDED",
        },
      });

      await prisma.complianceRuleSetVersion.create({
        data: {
          id: ruleSetVersionId,
          version: `ruleset-${testSuffix}`,
          legalSourceVersionId: legalSourceId,
          preparationRunId: prepRunId,
          lifecycleState: "ACTIVE",
          ruleSetDigest: "f".repeat(64),
          validationOutcome: "PASSED",
          activatedAt: new Date(),
        },
      });
    }

    const existingRule = await prisma.assessmentRule.findFirst({
      where: { ruleSetVersionId, assessmentRuleId: "RULE-1" },
    });

    if (!existingRule) {
      createdRuleId = randomUUID();
      await prisma.assessmentRule.create({
        data: {
          id: createdRuleId,
          ruleSetVersionId,
          assessmentRuleId: "RULE-1",
          assessmentRuleVersion: "1.0.0",
          concept: "security",
          legalIntent: "intent",
          applicabilityGuidance: "guidance",
          criteria: [],
          contract: {},
          sourceFingerprint: "fingerprint",
          contentDigest: "content-digest",
          ordinal: 1,
        },
      });
    }

    await prisma.user.create({
      data: {
        id: userId,
        email: `${testSuffix}@tracking-parity.test`,
        passwordHash: "hash",
        emailVerified: true,
        failedLoginCount: 0,
        role: "CUSTOMER",
      },
    });
  }, 30_000);

  afterAll(async () => {
    try {
      await cleanup();
      await prisma.user.deleteMany({ where: { id: userId } });
      if (createdRuleSet) {
        await prisma.complianceRuleSetVersion.update({
          where: { id: ruleSetVersionId },
          data: {
            lifecycleState: "SUPERSEDED",
            supersededAt: new Date(),
          },
        });
        await prisma.legalSourceVersion.update({
          where: { id: legalSourceId },
          data: { status: "SUPERSEDED" },
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  beforeEach(async () => {
    await cleanup();
  });

  it("proves SQL summary and per-assessment evaluation agree on COMPLIANT for valid decision on real Postgres", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Valid Decision Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"1".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validDecisionPayload = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "All criteria verified met.",
      references: [
        {
          type: "ASSESSMENT_EVIDENCE",
          evidenceId,
        },
      ],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion 1 satisfied",
          references: [
            {
              type: "ASSESSMENT_EVIDENCE",
              evidenceId,
            },
          ],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: validDecisionPayload,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-parity-valid-${randomUUID()}`,
    });
    const obligations = await loader.loadCustomerObligations({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-obligation-parity-${randomUUID()}`,
      needsAttention: false,
      freshness: TRACKING_FRESHNESS_STATUSES.UNKNOWN,
    });

    // Real PostgreSQL summary and detail agreement
    expect(result.complianceSummary.compliantCount).toBe(1);
    expect(result.complianceSummary.unresolvedCount).toBe(0);
    expect(result.assessments[0].compliance.compliantCount).toBe(1);
    expect(result.assessments[0].compliance.unresolvedCount).toBe(0);
    expect(obligations.pagination.total).toBe(1);
    expect(obligations.items[0]).toMatchObject({
      ruleSetVersionId,
      assessmentRuleId: "RULE-1",
      concept: "security",
      compliantCount: 1,
      nonCompliantCount: 0,
      unresolvedCount: 0,
      affectedAssessmentCount: 1,
    });
    // A shared active set may contain additional rules without coverage in this fixture.
    const expectedRuleCount = await prisma.assessmentRule.count({
      where: { ruleSetVersionId },
    });
    expect(obligations.evaluationSummary).toEqual({
      evaluatedAssessmentCount: expectedRuleCount === 1 ? 1 : 0,
      notEvaluatedAssessmentCount: expectedRuleCount === 1 ? 0 : 1,
    });
    expect(obligations.items[0].assessments[0].freshnessStatus).toBe(
      TRACKING_FRESHNESS_STATUSES.UNKNOWN,
    );
    // The evaluation CTE must resolve the selected Assessment alias while retaining the owner boundary.
    const scoped = await loader.loadCustomerObligations({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-obligation-selected-${randomUUID()}`,
      assessmentId,
    });
    expect(scoped.evaluationSummary).toEqual(obligations.evaluationSummary);
    expect(
      scoped.items[0].assessments.map((item) => item.assessmentId),
    ).toEqual([assessmentId]);
    const absent = await loader.loadCustomerObligations({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-obligation-absent-${randomUUID()}`,
      assessmentId: randomUUID(),
    });
    expect(absent.pagination.total).toBe(0);
    expect(absent.evaluationSummary).toEqual({
      evaluatedAssessmentCount: 0,
      notEvaluatedAssessmentCount: 0,
    });
  });

  it("pages obligation preview and follow-up rows in one canonical order for 25 divergent names and timestamps", async () => {
    const assessmentCount = 25;
    const baseTime = Date.now();
    const rule = await prisma.assessmentRule.findFirstOrThrow({
      where: { ruleSetVersionId, assessmentRuleId: "RULE-1" },
      select: { assessmentRuleVersion: true },
    });
    const expectedIds: string[] = [];

    for (let index = 0; index < assessmentCount; index++) {
      const assessmentId = randomUUID();
      expectedIds.push(assessmentId);
      await prisma.assessment.create({
        data: {
          id: assessmentId,
          ownerId: userId,
          name: `Assessment ${String(assessmentCount - index).padStart(3, "0")}`,
          lifecycleState: "ACTIVE",
          lifecycleRevision: 1,
          updatedAt: new Date(baseTime - index * 1_000),
        },
      });
      const { snapshotId, scanJobId } = await seedPinnedRepository(
        assessmentId,
        `org/obligation-page-${testSuffix}-${index}`,
      );
      await prisma.assessmentCase.create({
        data: {
          assessmentId,
          caseRevision: 1,
          ruleSetVersionId,
          repositoryCommit: commitSha,
          repositorySnapshotId: snapshotId,
          repositoryScanJobId: scanJobId,
          pinnedAt: new Date(),
        },
      });
      await prisma.assessmentDecisionCoverage.create({
        data: {
          assessmentId,
          assessmentRuleId: "RULE-1",
          ruleSetVersionId,
          assessmentRuleVersion: rule.assessmentRuleVersion,
          resolutionState: "PENDING",
        },
      });
    }

    const obligations = await loader.loadCustomerObligations({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-obligation-page-${randomUUID()}`,
      needsAttention: true,
    });
    const group = obligations.items.find(
      (item) =>
        item.ruleSetVersionId === ruleSetVersionId &&
        item.assessmentRuleId === "RULE-1",
    );
    expect(group?.affectedAssessmentCount).toBe(assessmentCount);
    const previewIds =
      group?.assessments.map((item) => item.assessmentId) ?? [];
    expect(previewIds).toEqual(expectedIds.slice(0, 20));

    const followUp = await loader.loadCustomerObligationAssessments({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      ruleSetVersionId,
      assessmentRuleId: "RULE-1",
      limit: 20,
      offset: previewIds.length,
    });
    const allIds = [
      ...previewIds,
      ...followUp.items.map((item) => item.assessmentId),
    ];

    expect(followUp.pagination).toEqual({
      total: assessmentCount,
      limit: 20,
      offset: 20,
      hasMore: false,
    });
    expect(new Set(allIds).size).toBe(assessmentCount);
    expect(allIds).toEqual(expectedIds);
  }, 120_000);

  it("keeps null-ref branch freshness distinct and in parity between SQL aggregate and assessment detail", async () => {
    const rule = await prisma.assessmentRule.findFirstOrThrow({
      where: { ruleSetVersionId, assessmentRuleId: "RULE-1" },
      select: { assessmentRuleVersion: true },
    });
    const baseTime = Date.now();
    const branches = [
      { name: "main", pinnedCommit: commitSha, latestCommit: commitSha },
      {
        name: "release",
        pinnedCommit: commitSha,
        latestCommit: "b0000000000000000000000000000000000000002",
      },
    ];
    const assessmentIds: Record<string, string> = {};

    for (const branch of branches) {
      const assessmentId = randomUUID();
      assessmentIds[branch.name] = assessmentId;
      await prisma.assessment.create({
        data: {
          id: assessmentId,
          ownerId: userId,
          name: `Branch ${branch.name}`,
          lifecycleState: "ACTIVE",
          lifecycleRevision: 1,
        },
      });
      const { connectionId, snapshotId, scanJobId } =
        await seedPinnedRepository(assessmentId, "org/null-ref-branches");
      await prisma.repositorySnapshot.update({
        where: { id: snapshotId },
        data: {
          ref: null,
          branch: branch.name,
          createdAt: new Date(baseTime - 60_000),
        },
      });
      await prisma.assessmentCase.create({
        data: {
          assessmentId,
          caseRevision: 1,
          ruleSetVersionId,
          repositoryCommit: branch.pinnedCommit,
          repositorySnapshotId: snapshotId,
          repositoryScanJobId: scanJobId,
          pinnedAt: new Date(),
        },
      });
      await prisma.assessmentDecisionCoverage.create({
        data: {
          assessmentId,
          assessmentRuleId: "RULE-1",
          ruleSetVersionId,
          assessmentRuleVersion: rule.assessmentRuleVersion,
          resolutionState: "PENDING",
        },
      });
      await prisma.repositorySnapshot.create({
        data: {
          id: randomUUID(),
          assessmentId,
          connectionId,
          repositoryId: `repo-${connectionId}`,
          repositoryFullName: "org/null-ref-branches",
          branch: branch.name,
          ref: null,
          commitSha: branch.latestCommit,
          providerMetadata: { source: "test" },
          actorId: userId,
          status: "READY",
          createdAt: new Date(baseTime - 30_000),
        },
      });
    }

    const aggregate = await loader.loadCustomerObligations({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-null-ref-aggregate-${randomUUID()}`,
    });
    const allBranchGroup = aggregate.items.find(
      (item) =>
        item.ruleSetVersionId === ruleSetVersionId &&
        item.assessmentRuleId === "RULE-1",
    );
    expect(
      Object.fromEntries(
        allBranchGroup?.assessments.map((item) => [
          item.assessmentId,
          item.freshnessStatus,
        ]) ?? [],
      ),
    ).toEqual({
      [assessmentIds.main]: TRACKING_FRESHNESS_STATUSES.CURRENT,
      [assessmentIds.release]: TRACKING_FRESHNESS_STATUSES.STALE,
    });

    const currentDetails = await loader.loadCustomerObligationAssessments({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      ruleSetVersionId,
      assessmentRuleId: "RULE-1",
      outcome: TRACKING_RULE_OUTCOMES.UNRESOLVED,
      freshness: TRACKING_FRESHNESS_STATUSES.CURRENT,
    });
    const staleDetails = await loader.loadCustomerObligationAssessments({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      ruleSetVersionId,
      assessmentRuleId: "RULE-1",
      outcome: TRACKING_RULE_OUTCOMES.UNRESOLVED,
      freshness: TRACKING_FRESHNESS_STATUSES.STALE,
    });

    expect(currentDetails.items.map((item) => item.assessmentId)).toEqual([
      assessmentIds.main,
    ]);
    expect(currentDetails.items[0].freshnessStatus).toBe(
      TRACKING_FRESHNESS_STATUSES.CURRENT,
    );
    expect(staleDetails.items.map((item) => item.assessmentId)).toEqual([
      assessmentIds.release,
    ]);
    expect(staleDetails.items[0].freshnessStatus).toBe(
      TRACKING_FRESHNESS_STATUSES.STALE,
    );
  }, 120_000);

  it("judges freshness from every pinned repository so one stale repository makes the assessment stale", async () => {
    const rule = await prisma.assessmentRule.findFirstOrThrow({
      where: { ruleSetVersionId, assessmentRuleId: "RULE-1" },
      select: { assessmentRuleVersion: true },
    });
    const baseTime = Date.now();
    const newerCommit = "c0000000000000000000000000000000000000003";
    const cases = [
      // The primary repository is unchanged but the second one moved to another commit.
      { name: "second-stale", secondLatestCommit: newerCommit },
      // The second repository has a newer snapshot at the very commit that was assessed.
      { name: "second-current", secondLatestCommit: commitSha },
    ];
    const ids: Record<string, string> = {};

    for (const scenario of cases) {
      const assessmentId = randomUUID();
      ids[scenario.name] = assessmentId;
      await prisma.assessment.create({
        data: {
          id: assessmentId,
          ownerId: userId,
          name: `Two repositories ${scenario.name}`,
          lifecycleState: "ACTIVE",
          lifecycleRevision: 1,
        },
      });
      const primary = await seedPinnedRepository(
        assessmentId,
        `org/web-${scenario.name}`,
      );
      const second = await seedPinnedRepository(
        assessmentId,
        `org/api-${scenario.name}`,
      );
      for (const seeded of [primary, second]) {
        await prisma.repositorySnapshot.update({
          where: { id: seeded.snapshotId },
          data: { createdAt: new Date(baseTime - 60_000) },
        });
      }
      await prisma.assessmentCase.create({
        data: {
          assessmentId,
          caseRevision: 1,
          ruleSetVersionId,
          repositoryCommit: commitSha,
          repositorySnapshotId: primary.snapshotId,
          repositoryScanJobId: primary.scanJobId,
          pinnedAt: new Date(),
        },
      });
      const pins = [
        {
          key: "web",
          ordinal: 0,
          seeded: primary,
          name: `org/web-${scenario.name}`,
        },
        {
          key: "api",
          ordinal: 1,
          seeded: second,
          name: `org/api-${scenario.name}`,
        },
      ];
      const digest = computeRepositorySetDigest(
        pins.map((pin) => ({
          repositoryKey: pin.key,
          ordinal: pin.ordinal,
          repositorySnapshotId: pin.seeded.snapshotId,
          repositoryCommit: commitSha,
          sourcePathPrefix: null,
        })),
      );
      for (const pin of pins) {
        await prisma.assessmentCaseRepository.create({
          data: {
            assessmentId,
            repositoryKey: pin.key,
            ordinal: pin.ordinal,
            connectionId: pin.seeded.connectionId,
            repositoryId: `repo-${pin.seeded.connectionId}`,
            repositoryFullName: pin.name,
            repositorySnapshotId: pin.seeded.snapshotId,
            repositoryScanJobId: pin.seeded.scanJobId,
            repositoryCommit: commitSha,
            sourcePathPrefix: null,
          },
        });
      }
      await prisma.assessmentCase.update({
        where: { assessmentId },
        data: { repositoryCount: 2, repositorySetDigest: digest },
      });
      await prisma.assessmentDecisionCoverage.create({
        data: {
          assessmentId,
          assessmentRuleId: "RULE-1",
          ruleSetVersionId,
          assessmentRuleVersion: rule.assessmentRuleVersion,
          resolutionState: "PENDING",
        },
      });
      await prisma.repositorySnapshot.create({
        data: {
          id: randomUUID(),
          assessmentId,
          connectionId: second.connectionId,
          repositoryId: `repo-${second.connectionId}`,
          repositoryFullName: `org/api-${scenario.name}`,
          branch: "main",
          ref: "refs/heads/main",
          commitSha: scenario.secondLatestCommit,
          providerMetadata: { source: "test" },
          actorId: userId,
          status: "READY",
          createdAt: new Date(baseTime - 30_000),
        },
      });
    }

    // SQL aggregate (filters and obligation groups).
    const aggregate = await loader.loadCustomerObligations({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-two-repo-aggregate-${randomUUID()}`,
    });
    const group = aggregate.items.find(
      (item) =>
        item.ruleSetVersionId === ruleSetVersionId &&
        item.assessmentRuleId === "RULE-1",
    );
    const byAssessment = Object.fromEntries(
      group?.assessments.map((item) => [
        item.assessmentId,
        item.freshnessStatus,
      ]) ?? [],
    );
    expect(byAssessment[ids["second-stale"]]).toBe(
      TRACKING_FRESHNESS_STATUSES.STALE,
    );
    expect(byAssessment[ids["second-current"]]).toBe(
      TRACKING_FRESHNESS_STATUSES.CURRENT,
    );

    // The overview page item agrees with the SQL aggregate and lists both repositories.
    const overview = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-two-repo-overview-${randomUUID()}`,
    });
    const stale = overview.assessments.find(
      (item) => item.assessmentId === ids["second-stale"],
    );
    const current = overview.assessments.find(
      (item) => item.assessmentId === ids["second-current"],
    );
    expect(stale?.repository.freshnessStatus).toBe(
      TRACKING_FRESHNESS_STATUSES.STALE,
    );
    expect(stale?.repository.isStale).toBe(true);
    expect(
      stale?.repositories.map((entry) => [
        entry.repositoryKey,
        entry.freshnessStatus,
      ]),
    ).toEqual([
      ["web", TRACKING_FRESHNESS_STATUSES.UNKNOWN],
      ["api", TRACKING_FRESHNESS_STATUSES.STALE],
    ]);
    expect(stale?.repositories[1]?.latestCommit).toBe(newerCommit);
    expect(current?.repository.freshnessStatus).toBe(
      TRACKING_FRESHNESS_STATUSES.CURRENT,
    );
    expect(current?.repository.isStale).toBe(false);
    expect(current?.repositories).toHaveLength(2);

    // The freshness filter keeps working on the aggregate.
    const staleOnly = await loader.loadCustomerObligationAssessments({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      ruleSetVersionId,
      assessmentRuleId: "RULE-1",
      outcome: TRACKING_RULE_OUTCOMES.UNRESOLVED,
      freshness: TRACKING_FRESHNESS_STATUSES.STALE,
    });
    expect(staleOnly.items.map((item) => item.assessmentId)).toContain(
      ids["second-stale"],
    );
    expect(staleOnly.items.map((item) => item.assessmentId)).not.toContain(
      ids["second-current"],
    );
  }, 120_000);

  it("keeps filtered obligation and report reads bounded for a 1,200-assessment tenant", async () => {
    const totalAssessments = 1_200;
    const baseTime = Date.now() - 3_600_000;
    const rule = await prisma.assessmentRule.findFirstOrThrow({
      where: { ruleSetVersionId, assessmentRuleId: "RULE-1" },
      select: { assessmentRuleVersion: true },
    });
    const assessmentIds = Array.from({ length: totalAssessments }, () =>
      randomUUID(),
    );
    const connectionIds = assessmentIds.map(
      (_, index) => `tracking-filter-conn-${testSuffix}-${index}`,
    );
    const snapshotIds = assessmentIds.map(() => randomUUID());
    const scanJobIds = assessmentIds.map(() => randomUUID());
    const artifactIds = assessmentIds.map(() => randomUUID());
    const repositoryNames = assessmentIds.map(
      (_, index) => `org/tracking-filter-${testSuffix}-${index}`,
    );

    await prisma.assessment.createMany({
      data: assessmentIds.map((id, index) => ({
        id,
        ownerId: userId,
        name: `High cardinality assessment ${String(index).padStart(4, "0")}`,
        lifecycleState: "COMPLETE",
        lifecycleRevision: 1,
        updatedAt: new Date(baseTime - index * 1_000),
      })),
    });
    await prisma.repositoryConnection.createMany({
      data: assessmentIds.map((assessmentId, index) => ({
        id: connectionIds[index],
        assessmentId,
        userId,
        installationId: `tracking-filter-installation-${testSuffix}-${index}`,
        repositoryId: `tracking-filter-repository-${testSuffix}-${index}`,
        repositoryName: `tracking-filter-${index}`,
        repositoryFullName: repositoryNames[index],
        defaultBranch: "main",
        permissions: { contents: "READ" },
        status: "ACTIVE",
      })),
    });
    await prisma.repositorySnapshot.createMany({
      data: assessmentIds.map((assessmentId, index) => ({
        id: snapshotIds[index],
        assessmentId,
        connectionId: connectionIds[index],
        repositoryId: `tracking-filter-repository-${testSuffix}-${index}`,
        repositoryFullName: repositoryNames[index],
        branch: "main",
        ref: "refs/heads/main",
        commitSha,
        providerMetadata: { source: "test" },
        actorId: userId,
        status: "READY",
        createdAt: new Date(baseTime - 60_000),
      })),
    });
    await prisma.repositoryScanJob.createMany({
      data: assessmentIds.map((assessmentId, index) => ({
        id: scanJobIds[index],
        assessmentId,
        snapshotId: snapshotIds[index],
        idempotencyKey: `tracking-filter-scan-${testSuffix}-${index}`,
        triggerSource: "MANUAL",
        status: "COMPLETED",
        attemptCount: 1,
        correlationId: `tracking-filter-correlation-${testSuffix}-${index}`,
      })),
    });
    await prisma.assessmentCase.createMany({
      data: assessmentIds.map((assessmentId, index) => ({
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotIds[index],
        repositoryScanJobId: scanJobIds[index],
        pinnedAt: new Date(baseTime - 60_000),
      })),
    });
    await prisma.assessmentDecisionCoverage.createMany({
      data: assessmentIds.map((assessmentId) => ({
        assessmentId,
        assessmentRuleId: "RULE-1",
        ruleSetVersionId,
        assessmentRuleVersion: rule.assessmentRuleVersion,
        resolutionState: "PENDING",
      })),
    });
    await prisma.assessmentArtifact.createMany({
      data: assessmentIds.map((assessmentId, index) => ({
        artifactId: artifactIds[index],
        assessmentId,
        kind: "FINAL_REPORT",
        lifecycleState: "BUILDING",
        ruleSetVersionId,
        repositorySnapshotId: snapshotIds[index],
        repositoryCommit: commitSha,
        caseRevision: 1,
        schemaVersion: "1.0.0",
        storageRef: `/reports/${artifactIds[index]}.pdf`,
        contentSha256: `sha256:${"c".repeat(64)}`,
        sizeBytes: 1024,
        createdAt: new Date(baseTime - index * 1_000),
      })),
    });
    await prisma.assessmentArtifact.updateMany({
      where: { assessmentId: { in: assessmentIds } },
      data: { lifecycleState: "ACTIVE", activatedAt: new Date(baseTime) },
    });

    recordedQueryCount = 0;
    const obligationStartedAt = Date.now();
    const obligations = await loader.loadCustomerObligationAssessments({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      ruleSetVersionId,
      assessmentRuleId: "RULE-1",
      outcome: TRACKING_RULE_OUTCOMES.UNRESOLVED,
      freshness: TRACKING_FRESHNESS_STATUSES.UNKNOWN,
      limit: 20,
      offset: 200,
    });
    const obligationQueryCount = recordedQueryCount;
    const obligationElapsedMs = Date.now() - obligationStartedAt;

    recordedQueryCount = 0;
    const reportStartedAt = Date.now();
    const reports = await loader.loadCustomerReports({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-filtered-reports-${randomUUID()}`,
      freshness: TRACKING_FRESHNESS_STATUSES.UNKNOWN,
      limit: 20,
      offset: 200,
    });
    const reportQueryCount = recordedQueryCount;
    const reportElapsedMs = Date.now() - reportStartedAt;

    expect(obligations.pagination).toEqual({
      total: totalAssessments,
      limit: 20,
      offset: 200,
      hasMore: true,
    });
    expect(obligations.items.map((item) => item.assessmentId)).toEqual(
      assessmentIds.slice(200, 220),
    );
    expect(reports.pagination).toEqual({
      total: totalAssessments,
      limit: 20,
      offset: 200,
      hasMore: true,
    });
    expect(reports.items.map((item) => item.assessmentId)).toEqual(
      assessmentIds.slice(200, 220),
    );
    expect(obligationQueryCount).toBeLessThanOrEqual(20);
    expect(reportQueryCount).toBeLessThanOrEqual(20);
    expect(obligationElapsedMs).toBeLessThan(30_000);
    expect(reportElapsedMs).toBeLessThan(30_000);
  }, 120_000);

  it("proves SQL summary rejects structurally invalid decision (empty criteria/references) with 100% parity to per-assessment evaluation", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Malformed Decision Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    // ACCEPTED row in DB with matching columns, BUT invalid decision JSON (criteria: [], references: [])
    const malformedDecisionPayload = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale:
        "Rule claimed compliant but criteria and references are empty arrays",
      references: [], // Violates .min(1)
      criteria: [], // Violates .min(1) for APPLICABLE
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: malformedDecisionPayload,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-parity-malformed-${randomUUID()}`,
    });

    // Real PostgreSQL production SQL query MUST reject this decision as unresolved, matching per-assessment SafeParse!
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);
    expect(result.assessments[0].compliance.compliantCount).toBe(0);
    expect(result.assessments[0].compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with mismatched assessmentRuleId in decision payload", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Mismatched Rule Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    // Decision row has assessmentRuleId = "RULE-1", but internal payload says "RULE-OTHER"
    const mismatchedPayload = {
      assessmentRuleId: "RULE-OTHER",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Different rule ID in payload",
      references: [
        {
          type: "ASSESSMENT_EVIDENCE",
          evidenceId: randomUUID(),
        },
      ],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion met",
          references: [
            {
              type: "ASSESSMENT_EVIDENCE",
              evidenceId: randomUUID(),
            },
          ],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: mismatchedPayload,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-parity-mismatched-${randomUUID()}`,
    });

    // Mismatched assessmentRuleId in decision must cause SQL summary and detail to reject it as compliant
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);
    expect(result.assessments[0].compliance.compliantCount).toBe(0);
    expect(result.assessments[0].compliance.unresolvedCount).toBe(1);
  });

  it("surfaces pending action and material change from assessment beyond page 1 on real PostgreSQL", async () => {
    const totalAssessments = 51;
    const assessmentIds: string[] = [];

    // Create 51 assessments
    for (let i = 0; i < totalAssessments; i++) {
      const aId = randomUUID();
      assessmentIds.push(aId);
      await prisma.assessment.create({
        data: {
          id: aId,
          ownerId: userId,
          name: `Asmt ${i + 1}`,
          // The oldest assessment (i=0) is COMPLETE and has an active FINAL_REPORT
          lifecycleState: i === 0 ? "COMPLETE" : "ACTIVE",
          lifecycleRevision: 1,
          // The 51st assessment is created with older updatedAt so it sits on page 2 when sorted updatedAt desc
          createdAt: new Date(Date.now() - (totalAssessments - i) * 60_000),
          updatedAt: new Date(Date.now() - (totalAssessments - i) * 60_000),
        },
      });

      const { snapshotId, scanJobId } = await seedPinnedRepository(aId);

      await prisma.assessmentCase.create({
        data: {
          assessmentId: aId,
          caseRevision: 1,
          ruleSetVersionId,
          repositoryCommit: commitSha,
          repositorySnapshotId: snapshotId,
          repositoryScanJobId: scanJobId,
          pinnedAt: new Date(),
        },
      });
    }

    const offPageAssessmentId = assessmentIds[0]; // Oldest assessment, will be on page 2 with limit 50
    const requestId = randomUUID();
    const threadId = randomUUID();
    const artifactId = randomUUID();

    // Attach runtime thread and OPEN human request to the off-page assessment
    await prisma.assessmentRuntime.create({
      data: {
        assessmentId: offPageAssessmentId,
        threadId,
        rootAgentVersion: "1.0.0",
        checkpointNamespace: "assessment",
        executionState: "RUNNING",
      },
    });

    await prisma.assessmentHumanRequest.create({
      data: {
        requestId,
        assessmentId: offPageAssessmentId,
        threadId,
        assessmentRuleId: "RULE-1",
        criterionIds: ["crit-1"],
        question: "Please confirm external boundary fact",
        unresolvedFact: "external-boundary",
        decisionImpact: ["impact"],
        resolutionAttempts: [],
        controlType: "FREE_TEXT",
        choices: [],
        status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
        caseRevision: 1,
      },
    });

    const offPageCase = await prisma.assessmentCase.findUniqueOrThrow({
      where: { assessmentId: offPageAssessmentId },
    });

    // Attach active FINAL_REPORT to the off-page assessment
    await prisma.assessmentArtifact.create({
      data: {
        artifactId,
        assessmentId: offPageAssessmentId,
        kind: "FINAL_REPORT",
        lifecycleState: "BUILDING",
        ruleSetVersionId,
        repositorySnapshotId: offPageCase.repositorySnapshotId!,
        repositoryCommit: commitSha,
        caseRevision: 1,
        schemaVersion: "1.0.0",
        storageRef: "/reports/final.pdf",
        contentSha256: `sha256:${"2".repeat(64)}`,
        sizeBytes: 1024,
      },
    });

    await prisma.assessmentArtifact.update({
      where: { artifactId },
      data: {
        lifecycleState: "ACTIVE",
        activatedAt: new Date(),
      },
    });

    // Query Page 1 with limit 50
    const overview = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-offpage-pg-${randomUUID()}`,
      limit: 50,
      offset: 0,
    });

    expect(overview.pagination.total).toBe(51);
    expect(overview.assessments).toHaveLength(50);
    // Off-page assessment is not on page 1 of assessments
    expect(
      overview.assessments.some((a) => a.assessmentId === offPageAssessmentId),
    ).toBe(false);

    // BUT global actions queue includes the open request from the 51st assessment!
    expect(overview.actions.length).toBeGreaterThanOrEqual(1);
    const action = overview.actions.find((a) => a.requestId === requestId);
    expect(action).toBeDefined();
    expect(action?.assessmentId).toBe(offPageAssessmentId);
    expect(action?.actionReason).toBe(
      TRACKING_ACTION_REASONS.HUMAN_FACT_REQUIRED,
    );

    // AND global changes queue includes the REPORT_READY change from the 51st assessment!
    const change = overview.changes.find(
      (c) =>
        c.assessmentId === offPageAssessmentId &&
        c.changeType === TRACKING_CHANGE_TYPES.REPORT_READY,
    );
    expect(change).toBeDefined();
    expect(change?.destinationUrl).toBe(
      `/assessments/${offPageAssessmentId}/report?artifactId=${artifactId}`,
    );
  }, 60_000);

  it("proves SQL summary and per-assessment SafeParse fail closed on malformed nonempty references ([{}]) and legalContextRefs ([{}])", async () => {
    // 1. Assessment with decision containing references: [{}]
    const assessmentId1 = randomUUID();
    const decisionId1 = randomUUID();
    await prisma.assessment.create({
      data: {
        id: assessmentId1,
        ownerId: userId,
        name: "Malformed Ref Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });
    const { snapshotId: s1, scanJobId: j1 } =
      await seedPinnedRepository(assessmentId1);
    await prisma.assessmentCase.create({
      data: {
        assessmentId: assessmentId1,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: s1,
        repositoryScanJobId: j1,
        pinnedAt: new Date(),
      },
    });

    const evId = randomUUID();
    await prisma.assessmentEvidence.create({
      data: {
        evidenceId: evId,
        assessmentId: assessmentId1,
        state: "ACCEPTED",
        type: "REPOSITORY_SOURCE",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"3".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    // Valid pins, valid criteria outcome, BUT references has element lacking type: [{}]
    const malformedRefPayload = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: s1,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale:
        "Rule claimed compliant but references has empty object element",
      references: [{}], // Non-empty array, but element lacks type
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion met",
          references: [{}], // Also lacks type
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId: decisionId1,
        assessmentId: assessmentId1,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId1}`,
        requestDigest: "digest",
        decision: malformedRefPayload,
      },
    });
    await resolveDecisionCoverage(assessmentId1, "RULE-1", decisionId1);

    const result1 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-parity-malformed-ref-${randomUUID()}`,
    });

    // Real PostgreSQL production SQL query AND per-assessment SafeParse MUST reject decision with references: [{}]
    expect(result1.complianceSummary.compliantCount).toBe(0);
    expect(result1.complianceSummary.unresolvedCount).toBe(1);
    expect(result1.assessments[0].compliance.compliantCount).toBe(0);
    expect(result1.assessments[0].compliance.unresolvedCount).toBe(1);

    // 2. Now test legalContextRefs: [{}] (non-empty array, but element lacks legalContextId)
    const assessmentId2 = randomUUID();
    const decisionId2 = randomUUID();
    await prisma.assessment.create({
      data: {
        id: assessmentId2,
        ownerId: userId,
        name: "Malformed LCR Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });
    const { snapshotId: s2, scanJobId: j2 } =
      await seedPinnedRepository(assessmentId2);
    await prisma.assessmentCase.create({
      data: {
        assessmentId: assessmentId2,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: s2,
        repositoryScanJobId: j2,
        pinnedAt: new Date(),
      },
    });

    const evId2 = randomUUID();
    await prisma.assessmentEvidence.create({
      data: {
        evidenceId: evId2,
        assessmentId: assessmentId2,
        state: "ACCEPTED",
        type: "REPOSITORY_SOURCE",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"4".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const malformedLegalContextPayload = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: s2,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{}], // Lacks legalContextId
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale:
        "Rule claimed compliant but legalContextRefs has empty object element",
      references: [
        {
          type: "ASSESSMENT_EVIDENCE",
          evidenceId: evId2,
        },
      ],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion met",
          references: [
            {
              type: "ASSESSMENT_EVIDENCE",
              evidenceId: evId2,
            },
          ],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId: decisionId2,
        assessmentId: assessmentId2,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId2}`,
        requestDigest: "digest",
        decision: malformedLegalContextPayload,
      },
    });
    await resolveDecisionCoverage(assessmentId2, "RULE-1", decisionId2);

    const result2 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-parity-malformed-lcr-${randomUUID()}`,
    });

    // Real PostgreSQL production SQL query AND per-assessment SafeParse MUST reject decision with legalContextRefs: [{}]
    expect(result2.complianceSummary.compliantCount).toBe(0);
    expect(result2.complianceSummary.unresolvedCount).toBe(2);
    expect(result2.assessments[0].compliance.compliantCount).toBe(0);
    expect(result2.assessments[0].compliance.unresolvedCount).toBe(1);
    expect(result2.assessments[1].compliance.compliantCount).toBe(0);
    expect(result2.assessments[1].compliance.unresolvedCount).toBe(1);
  }, 60_000);

  it("evaluates staleness across >100 pinned assessments without 100-cap truncation so assessment #105 receives REASSESSMENT_REQUIRED", async () => {
    const totalAssessments = 105;
    const assessmentIds: string[] = [];
    let oldestConnectionId = "";

    // Create 105 assessments for userId
    for (let i = 0; i < totalAssessments; i++) {
      const aId = randomUUID();
      assessmentIds.push(aId);
      const isOldest = i === 0;
      const repoFullName = isOldest
        ? "org/stale-candidate-repo"
        : `org/repo-${i}`;

      await prisma.assessment.create({
        data: {
          id: aId,
          ownerId: userId,
          name: `Assessment ${i + 1}`,
          lifecycleState: "ACTIVE",
          lifecycleRevision: 1,
          createdAt: new Date(Date.now() - (totalAssessments - i) * 60_000),
          updatedAt: new Date(Date.now() - (totalAssessments - i) * 60_000),
        },
      });

      const { connectionId, snapshotId, scanJobId } =
        await seedPinnedRepository(aId, repoFullName);

      if (isOldest) {
        oldestConnectionId = connectionId;
      }

      await prisma.assessmentCase.create({
        data: {
          assessmentId: aId,
          caseRevision: 1,
          ruleSetVersionId,
          repositoryCommit: commitSha,
          repositorySnapshotId: snapshotId,
          repositoryScanJobId: scanJobId,
          pinnedAt: new Date(),
        },
      });
    }

    const candidateAssessmentId = assessmentIds[0]; // Oldest assessment, sits at position 105 in updatedAt desc
    const newerCommitSha = "b0000000000000000000000000000000000000002";
    const newestSnapshotId = randomUUID();

    // Add a newer snapshot on the same repo+branch for the candidate assessment
    await prisma.repositorySnapshot.create({
      data: {
        id: newestSnapshotId,
        assessmentId: candidateAssessmentId,
        connectionId: oldestConnectionId,
        repositoryId: `repo-${oldestConnectionId}`,
        repositoryFullName: "org/stale-candidate-repo",
        branch: "main",
        ref: "refs/heads/main",
        commitSha: newerCommitSha,
        providerMetadata: { source: "test" },
        actorId: userId,
        status: "READY",
        createdAt: new Date(),
      },
    });

    const overview = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-over-100-${randomUUID()}`,
      limit: 50,
      offset: 0,
    });

    // The candidate assessment is #105, far beyond page 1 and beyond a 100-item cap
    const change = overview.changes.find(
      (c) =>
        c.assessmentId === candidateAssessmentId &&
        c.changeType === TRACKING_CHANGE_TYPES.REASSESSMENT_REQUIRED,
    );
    expect(change).toBeDefined();
    expect(change?.description).toContain("b000000");
  }, 120_000);

  it("paginates global actions and changes with completeness metadata beyond 50 items (51st request contract)", async () => {
    const assessmentId = randomUUID();
    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Queue Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);
    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    const threadId = randomUUID();
    await prisma.assessmentRuntime.create({
      data: {
        assessmentId,
        threadId,
        rootAgentVersion: "1.0.0",
        checkpointNamespace: "assessment",
        executionState: "RUNNING",
      },
    });

    // Create 51 open human requests
    const baseTime = Date.now();
    await prisma.assessmentHumanRequest.createMany({
      data: Array.from({ length: 51 }, (_, i) => ({
        requestId: randomUUID(),
        assessmentId,
        threadId,
        assessmentRuleId: "RULE-1",
        criterionIds: ["crit-1"],
        question: `Human Question ${i + 1}`,
        unresolvedFact: `fact-${i + 1}`,
        decisionImpact: ["impact"],
        resolutionAttempts: [],
        controlType: "FREE_TEXT",
        choices: [],
        status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
        caseRevision: 1,
        createdAt: new Date(baseTime - (51 - i) * 1000),
      })),
    });

    // Page 1 of actions (default limit 50, offset 0)
    const page1 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-actions-p1-${randomUUID()}`,
      actionsLimit: 50,
      actionsOffset: 0,
    });

    expect(page1.actionsPagination).toEqual({
      total: 51,
      limit: 50,
      offset: 0,
      hasMore: true,
    });
    expect(page1.actions).toHaveLength(50);

    // Page 2 of actions (offset 50)
    const page2 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-actions-p2-${randomUUID()}`,
      actionsLimit: 50,
      actionsOffset: 50,
    });

    expect(page2.actionsPagination).toEqual({
      total: 51,
      limit: 50,
      offset: 50,
      hasMore: false,
    });
    expect(page2.actions).toHaveLength(1);
    expect(page2.actions[0].question).toBe("Human Question 1");
  }, 120_000);

  it("paginates >50 same-type changes and sorts mixed event types globally by occurredAt DESC", async () => {
    // 1. Create 51 completed assessments with active FINAL_REPORT artifacts
    const totalReports = 51;
    const reportAssessmentIds: string[] = [];

    for (let i = 0; i < totalReports; i++) {
      const aId = randomUUID();
      reportAssessmentIds.push(aId);
      const artId = randomUUID();
      const activatedAt = new Date(Date.now() - (totalReports - i) * 60_000);

      await prisma.assessment.create({
        data: {
          id: aId,
          ownerId: userId,
          name: `Report Assessment ${i + 1}`,
          lifecycleState: "COMPLETE",
          lifecycleRevision: 1,
        },
      });

      const { snapshotId, scanJobId } = await seedPinnedRepository(aId);

      await prisma.assessmentCase.create({
        data: {
          assessmentId: aId,
          caseRevision: 1,
          ruleSetVersionId,
          repositoryCommit: commitSha,
          repositorySnapshotId: snapshotId,
          repositoryScanJobId: scanJobId,
          pinnedAt: new Date(),
        },
      });

      await prisma.assessmentArtifact.create({
        data: {
          artifactId: artId,
          assessmentId: aId,
          kind: "FINAL_REPORT",
          lifecycleState: "BUILDING",
          ruleSetVersionId,
          repositorySnapshotId: snapshotId,
          repositoryCommit: commitSha,
          caseRevision: 1,
          schemaVersion: "1.0.0",
          storageRef: `/reports/${artId}.pdf`,
          contentSha256: `sha256:${"5".repeat(64)}`,
          sizeBytes: 1024,
        },
      });

      await prisma.assessmentArtifact.update({
        where: { artifactId: artId },
        data: {
          lifecycleState: "ACTIVE",
          activatedAt,
        },
      });
    }

    // Also create 1 assessment with recent REASSESSMENT_REQUIRED (newer than all reports)
    const staleAssessmentId = randomUUID();
    await prisma.assessment.create({
      data: {
        id: staleAssessmentId,
        ownerId: userId,
        name: "Stale Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });
    const {
      connectionId: staleConnId,
      snapshotId: staleSnapId,
      scanJobId: staleScanId,
    } = await seedPinnedRepository(staleAssessmentId, "org/urgent-stale-repo");

    // Pin an explicitly older snapshot. PostgreSQL NOW() retains sub-ms
    // precision while JS new Date() is millisecond-resolution; without this,
    // a newly inserted snapshot can sort before the supposed "latest" row
    // when both were written in the same millisecond.
    await prisma.repositorySnapshot.update({
      where: { id: staleSnapId },
      data: { createdAt: new Date(Date.now() - 10_000) },
    });

    await prisma.assessmentCase.create({
      data: {
        assessmentId: staleAssessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: staleSnapId,
        repositoryScanJobId: staleScanId,
        pinnedAt: new Date(),
      },
    });

    const newerCommitSha = "c000000000000000000000000000000000000003";
    await prisma.repositorySnapshot.create({
      data: {
        id: randomUUID(),
        assessmentId: staleAssessmentId,
        connectionId: staleConnId,
        repositoryId: `repo-${staleConnId}`,
        repositoryFullName: "org/urgent-stale-repo",
        branch: "main",
        ref: "refs/heads/main",
        commitSha: newerCommitSha,
        providerMetadata: { source: "test" },
        actorId: userId,
        status: "READY",
        createdAt: new Date(), // occurred now (most recent)
      },
    });

    // Page 1 of changes (limit 50, offset 0): Total is 52 changes (51 reports + 1 reassessment)
    const page1 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-changes-p1-${randomUUID()}`,
      changesLimit: 50,
      changesOffset: 0,
    });

    expect(page1.changesPagination).toEqual({
      total: 52,
      limit: 50,
      offset: 0,
      hasMore: true,
    });
    expect(page1.changes).toHaveLength(50);
    // Crucial: The newest change (REASSESSMENT_REQUIRED) must be first despite being processed in a later block!
    expect(page1.changes[0].changeType).toBe(
      TRACKING_CHANGE_TYPES.REASSESSMENT_REQUIRED,
    );
    expect(page1.changes[0].assessmentId).toBe(staleAssessmentId);

    // Page 2 of changes (offset 50)
    const page2 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-changes-p2-${randomUUID()}`,
      changesLimit: 50,
      changesOffset: 50,
    });

    expect(page2.changesPagination).toEqual({
      total: 52,
      limit: 50,
      offset: 50,
      hasMore: false,
    });
    expect(page2.changes).toHaveLength(2);
    expect(page2.changes[0].changeType).toBe(
      TRACKING_CHANGE_TYPES.REPORT_READY,
    );
    expect(page2.changes[1].changeType).toBe(
      TRACKING_CHANGE_TYPES.REPORT_READY,
    );
  }, 120_000);

  it("proves actions queue offset pagination is deterministic when requests share identical createdAt timestamps", async () => {
    const fixedTime = new Date(1_700_000_000_000);
    const assessmentId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Timestamp Tie Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { scanJobId, snapshotId } = await seedPinnedRepository(
      assessmentId,
      "org/tied-requests-repo",
    );

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    const threadId = randomUUID();
    await prisma.assessmentRuntime.create({
      data: {
        assessmentId,
        threadId,
        rootAgentVersion: "1.0.0",
        checkpointNamespace: "assessment",
        executionState: "RUNNING",
      },
    });

    // Seed 10 human requests with identical createdAt but different requestIds
    const requestIds = Array.from({ length: 10 }, () => randomUUID());

    await prisma.assessmentHumanRequest.createMany({
      data: requestIds.map((reqId) => ({
        requestId: reqId,
        assessmentId,
        threadId,
        assessmentRuleId: "RULE-1",
        criterionIds: ["crit-1"],
        question: `Question for ${reqId}`,
        unresolvedFact: "Fact",
        decisionImpact: ["impact"],
        resolutionAttempts: [],
        controlType: "FREE_TEXT",
        choices: [],
        caseRevision: 1,
        status: "OPEN",
        createdAt: fixedTime,
      })),
    });

    // Expected order: sorted by createdAt DESC, then requestId DESC
    const expectedOrder = [...requestIds].sort((a, b) => b.localeCompare(a));

    const page1 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-tie-p1-${randomUUID()}`,
      actionsLimit: 5,
      actionsOffset: 0,
    });

    const page2 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-tie-p2-${randomUUID()}`,
      actionsLimit: 5,
      actionsOffset: 5,
    });

    expect(page1.actionsPagination?.total).toBe(10);
    expect(page1.actions).toHaveLength(5);
    expect(page2.actions).toHaveLength(5);

    const page1Ids = page1.actions.map((a) => a.requestId);
    const page2Ids = page2.actions.map((a) => a.requestId);

    // No overlap across pages
    const intersection = page1Ids.filter((id) => page2Ids.includes(id));
    expect(intersection).toEqual([]);

    // Combined pages strictly match expected deterministic ordering
    expect([...page1Ids, ...page2Ids]).toEqual(expectedOrder);
  }, 120_000);

  it("evaluates change queue across 120+ distinct repositories without query fan-out or omissions", async () => {
    const totalRepos = 120;
    const now = Date.now();

    for (let i = 0; i < totalRepos; i++) {
      const asmtId = randomUUID();
      const repoFullName = `org/scale-repo-${i}-${testSuffix}`;
      const isComplete = i >= 30 && i < 90;

      await prisma.assessment.create({
        data: {
          id: asmtId,
          ownerId: userId,
          name: `Scalability Repo ${i}`,
          lifecycleState: isComplete ? "COMPLETE" : "ACTIVE",
          lifecycleRevision: 1,
          updatedAt: new Date(now - 50_000 + i),
        },
      });

      const { connectionId, snapshotId, scanJobId } =
        await seedPinnedRepository(asmtId, repoFullName);

      await prisma.assessmentCase.create({
        data: {
          assessmentId: asmtId,
          caseRevision: 1,
          ruleSetVersionId,
          repositoryCommit: commitSha,
          repositorySnapshotId: snapshotId,
          repositoryScanJobId: scanJobId,
          pinnedAt: new Date(),
        },
      });

      if (i < 30) {
        await prisma.repositorySnapshot.create({
          data: {
            id: `snap-latest-${i}-${testSuffix}`,
            assessmentId: asmtId,
            connectionId,
            repositoryId: `repo-${connectionId}`,
            repositoryFullName: repoFullName,
            branch: "main",
            ref: "refs/heads/main",
            commitSha: "2".repeat(40),
            providerMetadata: { source: "test" },
            actorId: userId,
            status: "READY",
            createdAt: new Date(now + 10_000 + i),
          },
        });
      } else if (i < 60) {
        const artId = randomUUID();
        await prisma.assessmentArtifact.create({
          data: {
            artifactId: artId,
            assessmentId: asmtId,
            kind: "FINAL_REPORT",
            lifecycleState: "BUILDING",
            ruleSetVersionId,
            repositorySnapshotId: snapshotId,
            repositoryCommit: commitSha,
            caseRevision: 1,
            schemaVersion: "1.0.0",
            storageRef: `/reports/${artId}.pdf`,
            contentSha256: `sha256:${"6".repeat(64)}`,
            sizeBytes: 1024,
            createdAt: new Date(now - 20_000 + i),
          },
        });
        await prisma.assessmentArtifact.update({
          where: { artifactId: artId },
          data: {
            lifecycleState: "ACTIVE",
            activatedAt: new Date(now - 20_000 + i),
          },
        });
      }
    }

    const startMs = Date.now();
    const overview = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-scale-${randomUUID()}`,
      changesLimit: 30,
      changesOffset: 0,
    });
    const elapsedMs = Date.now() - startMs;

    expect(elapsedMs).toBeLessThan(15_000);

    expect(overview.changesPagination?.total).toBe(90);
    expect(overview.changesPagination?.hasMore).toBe(true);
    expect(overview.changes).toHaveLength(30);

    const page2 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-scale-p2-${randomUUID()}`,
      changesLimit: 30,
      changesOffset: 30,
    });
    const page3 = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-scale-p3-${randomUUID()}`,
      changesLimit: 30,
      changesOffset: 60,
    });

    const allChanges = [
      ...overview.changes,
      ...page2.changes,
      ...page3.changes,
    ];
    expect(allChanges).toHaveLength(90);

    const reassessments = allChanges.filter(
      (c) => c.changeType === TRACKING_CHANGE_TYPES.REASSESSMENT_REQUIRED,
    );
    const reports = allChanges.filter(
      (c) => c.changeType === TRACKING_CHANGE_TYPES.REPORT_READY,
    );
    const outcomes = allChanges.filter(
      (c) => c.changeType === TRACKING_CHANGE_TYPES.OUTCOME_COMPLETED,
    );

    expect(reassessments).toHaveLength(30);
    expect(reports).toHaveLength(30);
    expect(outcomes).toHaveLength(30);

    const distinctAsmtIds = new Set(allChanges.map((c) => c.assessmentId));
    expect(distinctAsmtIds.size).toBe(90);
  }, 120_000);

  it("proves SQL summary rejects criterion missing required outcome with 100% parity to per-assessment evaluation", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Missing Criterion Outcome Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"3".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Criterion lacks the required outcome field (otherwise valid)
    const decisionMissingCriterionOutcome = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Decision rationale is valid",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "crit-1",
          rationale: "Criterion rationale without outcome",
          references: [validEvidenceRef],
          // outcome omitted
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionMissingCriterionOutcome,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-no-outcome-${randomUUID()}`,
    });

    // SQL summary must fail-closed: 0 compliant, 1 unresolved
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    // Per-assessment detail must also fail-closed to UNRESOLVED
    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary counts decision with missing JSON pin as UNRESOLVED and preserves category sum", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Missing JSON Pin Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"4".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Decision omits scopeId from JSON, while DB columns, criteria and evidence match
    const decisionMissingScopeId = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      // scopeId intentionally omitted from JSON packet
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Decision rationale is valid",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion rationale is valid",
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionMissingScopeId,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-no-scope-${randomUUID()}`,
    });

    // Unresolved count must increment; compliantCount must be 0
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.nonCompliantCount).toBe(0);
    expect(result.complianceSummary.notApplicableCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    // Sum of all categories must equal coverage count
    const coverageCount = await prisma.assessmentDecisionCoverage.count({
      where: { assessmentId },
    });
    const categorySum =
      result.complianceSummary.compliantCount +
      result.complianceSummary.nonCompliantCount +
      result.complianceSummary.notApplicableCount +
      result.complianceSummary.unresolvedCount;
    expect(categorySum).toBe(coverageCount);
    expect(categorySum).toBe(1);

    // Per-assessment detail must also fail closed to UNRESOLVED
    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects criterion with unexpected extra keys with 100% parity to strict ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Extra Key Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"5".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Criterion has an unexpected extra field disallowed by canonical z.strictObject
    const decisionWithExtraField = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Decision rationale is valid",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion rationale is valid",
          references: [validEvidenceRef],
          extraField: true,
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithExtraField,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-extra-key-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with stringified caseRevision with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Stringified CaseRevision Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"5".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Stored JSON has string caseRevision: "1" while DB column has integer 1
    const decisionWithStringRevision = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: "1", // Invalid type: string instead of number
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Decision rationale is valid",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion rationale is valid",
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithStringRevision,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-string-rev-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with non-string legalContextId with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Numeric LegalContext Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"5".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Stored JSON has numeric legalContextId: 42 instead of string "legal-1"
    const decisionWithNumericLegalContext = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: 42 }], // Invalid type: number instead of string
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Decision rationale is valid",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion rationale is valid",
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithNumericLegalContext,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-numeric-legal-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with non-string criterionId or rationale with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Numeric Criterion Field Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"5".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Stored JSON has numeric criterionId: 101 and numeric rationale: 50
    const decisionWithNumericCriterion = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Decision rationale is valid",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: 101, // Invalid type: number instead of string
          outcome: "MET",
          rationale: 50, // Invalid type: number instead of string
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithNumericCriterion,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-numeric-crit-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with overlength rationale (>10000 chars) with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Overlength Rationale Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"6".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Stored JSON has overlength root rationale: 10001 characters
    const decisionWithOverlengthRationale = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "x".repeat(10001), // Exceeds privateTextSchema max(10000)
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion rationale is valid",
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithOverlengthRationale,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-overlength-rat-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment SafeParse evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with overlength legalContextId, criterionId, or criterion rationale with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Overlength Identifiers Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"7".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Stored JSON has 201-char legalContextId and 10001-char criterion rationale
    const decisionWithOverlengthFields = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "L".repeat(201) }], // Exceeds identifierSchema max(200)
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Valid root rationale",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "r".repeat(10001), // Exceeds privateTextSchema max(10000)
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithOverlengthFields,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-overlength-fields-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment SafeParse evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with trim-normalized duplicate criteria with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Trim Duplicate Criteria Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"8".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Stored JSON has distinct raw strings 'criterion-A' and ' criterion-A ' that normalize to the same trimmed ID
    const decisionWithTrimDuplicateCriteria = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Valid root rationale",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "criterion-A",
          outcome: "MET",
          rationale: "Criterion 1 rationale",
          references: [validEvidenceRef],
        },
        {
          criterionId: " criterion-A ", // Same ID after trimming
          outcome: "MET",
          rationale: "Criterion 2 rationale",
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithTrimDuplicateCriteria,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-trim-dupe-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment SafeParse evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with uppercase repositoryCommit in embedded JSON with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Uppercase Commit Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"9".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Stored JSON has uppercase repositoryCommit matching lowercase DB commit sha
    const decisionWithUppercaseCommit = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha.toUpperCase(), // Violates /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Valid root rationale",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion rationale is valid",
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithUppercaseCommit,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-uppercase-commit-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment SafeParse evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with whitespace-only rationale (tabs/newlines) with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Tab Whitespace Rationale Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"a".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Stored JSON has whitespace-only root rationale: "\t" (or tab/newline mixed)
    const decisionWithTabRationale = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "\t", // Whitespace-only, fails JS .trim().min(1)
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion rationale is valid",
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithTabRationale,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-tab-rationale-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment SafeParse evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary rejects decision with tab-padded duplicate criteria IDs with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Tab Duplicate Criteria Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"b".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validEvidenceRef = {
      type: "ASSESSMENT_EVIDENCE",
      evidenceId,
    };

    // Stored JSON has criteria IDs "criterion-A" and "\tcriterion-A\t" that normalize to the same trimmed ID under JS .trim()
    const decisionWithTabDuplicateCriteria = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Valid root rationale",
      references: [validEvidenceRef],
      criteria: [
        {
          criterionId: "criterion-A",
          outcome: "MET",
          rationale: "Criterion 1 rationale",
          references: [validEvidenceRef],
        },
        {
          criterionId: "\tcriterion-A\t", // Contains tabs, normalizes to criterion-A under JS .trim()
          outcome: "MET",
          rationale: "Criterion 2 rationale",
          references: [validEvidenceRef],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest",
        decision: decisionWithTabDuplicateCriteria,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-tab-dupe-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment SafeParse evaluation must fail closed to UNRESOLVED
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("fails closed and rejects with ServiceUnavailableException when compliance summary SQL fails, never returning false all-zero success", async () => {
    const assessmentId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "SQL Failure Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"6".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    // Create a loader with simulated database failure on $queryRaw
    const faultyPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === "$queryRaw") {
          return () =>
            Promise.reject(
              new Error(
                "Simulated PostgreSQL timeout in compliance summary CTE",
              ),
            );
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const faultyLoader = new AssessmentTrackingLoader(
      faultyPrisma as unknown as PrismaService,
    );

    await expect(
      faultyLoader.loadCustomerOverview({
        sessionUserId: userId,
        subjectRole: AUTH_USER_ROLES.customer,
        correlationId: `corr-sql-fail-${randomUUID()}`,
      }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it("fails closed with ServiceUnavailableException when change-feed SQL query fails across 201+ records", async () => {
    const count = 205;
    const now = Date.now();
    const asmtIds = Array.from({ length: count }, () => randomUUID());
    const connIds = asmtIds.map(() => `conn-${randomUUID()}`);
    const snapIds = asmtIds.map(() => randomUUID());
    const scanJobIds = asmtIds.map(() => randomUUID());

    await prisma.assessment.createMany({
      data: asmtIds.map((id, i) => ({
        id,
        ownerId: userId,
        name: `Change Failure Repo ${i}`,
        lifecycleState: "COMPLETE",
        lifecycleRevision: 1,
        updatedAt: new Date(now - 100_000 + i),
      })),
    });

    await prisma.repositoryConnection.createMany({
      data: asmtIds.map((asmtId, i) => ({
        id: connIds[i],
        assessmentId: asmtId,
        userId,
        installationId: `inst-${connIds[i]}`,
        repositoryId: `repo-${connIds[i]}`,
        repositoryName: "test-repo",
        repositoryFullName: `org/change-fail-repo-${i}-${testSuffix}`,
        defaultBranch: "main",
        permissions: { contents: "READ" },
        status: "ACTIVE",
      })),
    });

    await prisma.repositorySnapshot.createMany({
      data: asmtIds.map((asmtId, i) => ({
        id: snapIds[i],
        assessmentId: asmtId,
        connectionId: connIds[i],
        repositoryId: `repo-${connIds[i]}`,
        repositoryFullName: `org/change-fail-repo-${i}-${testSuffix}`,
        branch: "main",
        ref: "refs/heads/main",
        commitSha,
        providerMetadata: { source: "test" },
        actorId: userId,
        status: "READY",
      })),
    });

    await prisma.repositoryScanJob.createMany({
      data: asmtIds.map((asmtId, i) => ({
        id: scanJobIds[i],
        assessmentId: asmtId,
        snapshotId: snapIds[i],
        idempotencyKey: `scan-${scanJobIds[i]}`,
        triggerSource: "MANUAL",
        status: "COMPLETED",
        attemptCount: 1,
        correlationId: `corr-${scanJobIds[i]}`,
      })),
    });

    await prisma.assessmentCase.createMany({
      data: asmtIds.map((asmtId, i) => ({
        assessmentId: asmtId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapIds[i],
        repositoryScanJobId: scanJobIds[i],
        pinnedAt: new Date(),
      })),
    });

    await prisma.assessmentArtifact.createMany({
      data: asmtIds.map((asmtId, i) => ({
        artifactId: randomUUID(),
        assessmentId: asmtId,
        kind: "FINAL_REPORT",
        lifecycleState: "BUILDING",
        ruleSetVersionId,
        repositorySnapshotId: snapIds[i],
        repositoryCommit: commitSha,
        caseRevision: 1,
        schemaVersion: "1.0.0",
        storageRef: `/reports/${asmtId}.pdf`,
        contentSha256: `sha256:${"2".repeat(64)}`,
        sizeBytes: 1024,
        createdAt: new Date(now - 20_000 + i),
      })),
    });

    await prisma.assessmentArtifact.updateMany({
      where: { assessmentId: { in: asmtIds } },
      data: {
        lifecycleState: "ACTIVE",
        activatedAt: new Date(now - 20_000),
      },
    });

    // Create a loader that fails specifically when executing change feed CTE
    const faultyPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === "$queryRaw") {
          return (...args: unknown[]) => {
            const firstArg = args[0];
            const fullText = Array.isArray(firstArg)
              ? firstArg.join(" ")
              : typeof firstArg === "string"
                ? firstArg
                : ((firstArg as { strings?: string[] })?.strings ?? []).join(
                    " ",
                  );
            if (fullText.includes("owner_ready_reports AS")) {
              return Promise.reject(
                new Error(
                  "Simulated PostgreSQL connection failure in change feed CTE",
                ),
              );
            }
            return (target.$queryRaw as (...a: unknown[]) => Promise<unknown>)(
              ...args,
            );
          };
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const faultyLoader = new AssessmentTrackingLoader(
      faultyPrisma as unknown as PrismaService,
    );

    await expect(
      faultyLoader.loadCustomerOverview({
        sessionUserId: userId,
        subjectRole: AUTH_USER_ROLES.customer,
        correlationId: `corr-change-fail-${randomUUID()}`,
        changesLimit: 50,
        changesOffset: 0,
      }),
    ).rejects.toThrow(ServiceUnavailableException);
  }, 120_000);

  it("proves SQL summary and per-assessment evaluation accept decision with valid applicabilityBasis on real Postgres", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Applicability Basis Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"2".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const validDecisionWithBasis = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Applicable and compliant with explicit basis.",
      references: [
        {
          type: "ASSESSMENT_EVIDENCE",
          evidenceId,
        },
      ],
      applicabilityBasis: [
        {
          legalRequirementId: "legal-1",
          kind: "APPLICABILITY_CONDITION",
          index: 0,
          finding: "ESTABLISHED",
          rationale: "Condition 0 verified satisfied.",
          references: [
            {
              type: "ASSESSMENT_EVIDENCE",
              evidenceId,
            },
          ],
        },
      ],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion 1 satisfied",
          references: [
            {
              type: "ASSESSMENT_EVIDENCE",
              evidenceId,
            },
          ],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest-basis",
        decision: validDecisionWithBasis,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-parity-basis-${randomUUID()}`,
    });

    // Both SQL aggregate and per-assessment evaluation must agree on COMPLIANT
    expect(result.complianceSummary.compliantCount).toBe(1);
    expect(result.complianceSummary.unresolvedCount).toBe(0);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(1);
    expect(asmt?.compliance.unresolvedCount).toBe(0);
  });

  it("proves SQL summary rejects decision with invalid reference in applicabilityBasis with 100% parity to ruleDecisionSchema", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const evidenceId = randomUUID();
    const badEvidenceId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Invalid Basis Reference Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    await prisma.assessmentEvidence.create({
      data: {
        evidenceId,
        assessmentId,
        type: "REPOSITORY_SOURCE",
        state: "ACCEPTED",
        repositoryCommit: commitSha,
        contentSha256: `sha256:${"3".repeat(64)}`,
        payload: { path: "src/index.ts" },
      },
    });

    const decisionWithBadBasisRef = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 1,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "All criteria verified met.",
      references: [
        {
          type: "ASSESSMENT_EVIDENCE",
          evidenceId,
        },
      ],
      applicabilityBasis: [
        {
          legalRequirementId: "legal-1",
          kind: "APPLICABILITY_CONDITION",
          index: 0,
          finding: "ESTABLISHED",
          rationale: "Condition references nonexistent evidence",
          references: [
            {
              type: "ASSESSMENT_EVIDENCE",
              evidenceId: badEvidenceId,
            },
          ],
        },
      ],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion 1 satisfied",
          references: [
            {
              type: "ASSESSMENT_EVIDENCE",
              evidenceId,
            },
          ],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 1,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest-bad-ref",
        decision: decisionWithBadBasisRef,
      },
    });

    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-parity-bad-basis-${randomUUID()}`,
    });

    // Fails closed to UNRESOLVED because applicabilityBasis reference does not exist
    expect(result.complianceSummary.compliantCount).toBe(0);
    expect(result.complianceSummary.unresolvedCount).toBe(1);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(0);
    expect(asmt?.compliance.unresolvedCount).toBe(1);
  });

  it("proves SQL summary and per-assessment evaluation accept decision referencing older accepted fact where fact.caseRevision <= decision.caseRevision", async () => {
    const assessmentId = randomUUID();
    const decisionId = randomUUID();
    const factId = randomUUID();

    await prisma.assessment.create({
      data: {
        id: assessmentId,
        ownerId: userId,
        name: "Older Accepted Fact Assessment",
        lifecycleState: "ACTIVE",
        lifecycleRevision: 1,
      },
    });

    const { snapshotId, scanJobId } = await seedPinnedRepository(assessmentId);

    // Case starts at revision 1 when the fact is accepted
    await prisma.assessmentCase.create({
      data: {
        assessmentId,
        caseRevision: 1,
        ruleSetVersionId,
        repositoryCommit: commitSha,
        repositorySnapshotId: snapshotId,
        repositoryScanJobId: scanJobId,
        pinnedAt: new Date(),
      },
    });

    // Fact was accepted in revision 1
    await prisma.assessmentCaseFact.create({
      data: {
        factId,
        assessmentId,
        caseRevision: 1,
        kind: "FACT",
        authority: "HUMAN_PROVIDED",
        state: "ACCEPTED",
        statement: "Customer confirmed organization scope",
      },
    });

    // Case advances to revision 2
    await prisma.assessmentCase.update({
      where: { assessmentId },
      data: { caseRevision: 2 },
    });

    const decisionCitingOlderFact = {
      assessmentRuleId: "RULE-1",
      assessmentRuleVersion: "1.0.0",
      scopeId: "ASSESSMENT",
      ruleSetVersionId,
      repositorySnapshotId: snapshotId,
      repositoryCommit: commitSha,
      caseRevision: 2,
      legalContextRefs: [{ legalContextId: "legal-1" }],
      applicability: "APPLICABLE",
      compliance: "COMPLIANT",
      rationale: "Verified by earlier accepted customer fact.",
      references: [
        {
          type: "CONFIRMED_FACT",
          factId,
          caseRevision: 2,
        },
      ],
      criteria: [
        {
          criterionId: "crit-1",
          outcome: "MET",
          rationale: "Criterion 1 satisfied",
          references: [
            {
              type: "CONFIRMED_FACT",
              factId,
              caseRevision: 2,
            },
          ],
        },
      ],
    };

    await prisma.assessmentRuleDecision.create({
      data: {
        decisionId,
        assessmentId,
        ruleSetVersionId,
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        scopeId: "ASSESSMENT",
        decisionRevision: 1,
        state: "ACCEPTED",
        applicability: "APPLICABLE",
        compliance: "COMPLIANT",
        repositoryCommit: commitSha,
        caseRevision: 2,
        idempotencyKey: `idemp-${decisionId}`,
        requestDigest: "digest-older-fact",
        dependencyGraphComplete: true,
        decision: decisionCitingOlderFact,
      },
    });

    await prisma.assessmentDecisionFactDependency.create({
      data: { assessmentId, decisionId, factId },
    });
    await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);

    const result = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: `corr-parity-older-fact-${randomUUID()}`,
    });

    // Fact at revision 1 <= case revision 2 is VALID
    expect(result.complianceSummary.compliantCount).toBe(1);
    expect(result.complianceSummary.unresolvedCount).toBe(0);

    const asmt = result.assessments.find(
      (a) => a.assessmentId === assessmentId,
    );
    expect(asmt).toBeDefined();
    expect(asmt?.compliance.compliantCount).toBe(1);
    expect(asmt?.compliance.unresolvedCount).toBe(0);
    await prisma.assessmentCase.update({
      where: { assessmentId },
      data: { caseRevision: 3 },
    });
    const preserved = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: randomUUID(),
    });
    expect(preserved.complianceSummary.compliantCount).toBe(1);
    expect(
      preserved.assessments.find((a) => a.assessmentId === assessmentId)
        ?.compliance.compliantCount,
    ).toBe(1);
    // Deferred checks still protect a support row while its decision edge survives.
    await expect(
      prisma.assessmentCaseFact.delete({ where: { factId } }),
    ).rejects.toMatchObject({ code: "P2003" });
    await prisma.assessmentDecisionFactDependency.deleteMany({
      where: { assessmentId, decisionId },
    });
    const incomplete = await loader.loadCustomerOverview({
      sessionUserId: userId,
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: randomUUID(),
    });
    expect(incomplete.complianceSummary.unresolvedCount).toBe(1);
    expect(
      incomplete.assessments.find((a) => a.assessmentId === assessmentId)
        ?.compliance.unresolvedCount,
    ).toBe(1);
  });

  describe("decisions the auditor could not fully settle (NOT_DETERMINED criteria)", () => {
    const gap = {
      kind: "NOT_FOUND",
      missingInformation: "How long uploaded records are retained",
      attempts: [
        "Searched the source tree for retention jobs and TTL settings",
      ],
    };

    /**
     * Seeds a COMPLETE assessment with an active final report and exactly one accepted decision, so the tracking
     * projection is judged on the decision shape alone.
     */
    async function seedCompleteAssessmentWithDecision(input: {
      compliance: "COMPLIANT" | "NON_COMPLIANT" | "INSUFFICIENT_EVIDENCE";
      criteria: (refs: {
        source: { type: string; evidenceId: string };
        coverage: { type: string; evidenceId: string };
      }) => Prisma.InputJsonObject[];
    }) {
      const assessmentId = randomUUID();
      const decisionId = randomUUID();
      const sourceEvidenceId = randomUUID();
      const coverageEvidenceId = randomUUID();
      const artifactId = randomUUID();

      await prisma.assessment.create({
        data: {
          id: assessmentId,
          ownerId: userId,
          name: "Unsettled criterion assessment",
          lifecycleState: "COMPLETE",
          lifecycleRevision: 1,
        },
      });
      const { snapshotId, scanJobId } =
        await seedPinnedRepository(assessmentId);
      await prisma.assessmentCase.create({
        data: {
          assessmentId,
          caseRevision: 1,
          ruleSetVersionId,
          repositoryCommit: commitSha,
          repositorySnapshotId: snapshotId,
          repositoryScanJobId: scanJobId,
          pinnedAt: new Date(),
        },
      });
      await prisma.assessmentEvidence.create({
        data: {
          evidenceId: sourceEvidenceId,
          assessmentId,
          type: "REPOSITORY_SOURCE",
          state: "ACCEPTED",
          repositoryCommit: commitSha,
          contentSha256: `sha256:${"7".repeat(64)}`,
          payload: { path: "src/index.ts" },
        },
      });
      await prisma.assessmentEvidence.create({
        data: {
          evidenceId: coverageEvidenceId,
          assessmentId,
          type: "SEARCH_COVERAGE",
          state: "ACCEPTED",
          repositoryCommit: commitSha,
          contentSha256: `sha256:${"8".repeat(64)}`,
          payload: {
            scopes: [{ kind: "SOURCE_DIRECTORY", path: "." }],
            queries: [
              {
                tool: "search_code",
                query: "retention",
                resultCount: 0,
                truncated: false,
              },
            ],
            inspectedEntryPoints: ["src/index.ts"],
            knownGaps: [],
            directSourceFallbacks: [],
          },
        },
      });

      const source = {
        type: "ASSESSMENT_EVIDENCE",
        evidenceId: sourceEvidenceId,
      };
      const coverage = {
        type: "ASSESSMENT_EVIDENCE",
        evidenceId: coverageEvidenceId,
      };
      await prisma.assessmentRuleDecision.create({
        data: {
          decisionId,
          assessmentId,
          ruleSetVersionId,
          assessmentRuleId: "RULE-1",
          assessmentRuleVersion: "1.0.0",
          scopeId: "ASSESSMENT",
          decisionRevision: 1,
          state: "ACCEPTED",
          applicability: "APPLICABLE",
          compliance: input.compliance,
          repositoryCommit: commitSha,
          caseRevision: 1,
          idempotencyKey: `idemp-${decisionId}`,
          requestDigest: "digest",
          decision: {
            assessmentRuleId: "RULE-1",
            assessmentRuleVersion: "1.0.0",
            scopeId: "ASSESSMENT",
            ruleSetVersionId,
            repositorySnapshotId: snapshotId,
            repositoryCommit: commitSha,
            caseRevision: 1,
            legalContextRefs: [{ legalContextId: "legal-1" }],
            applicability: "APPLICABLE",
            compliance: input.compliance,
            rationale: "Decision rationale is valid",
            references: [source],
            criteria: input.criteria({ source, coverage }),
          },
        },
      });
      await resolveDecisionCoverage(assessmentId, "RULE-1", decisionId);
      await prisma.assessmentArtifact.create({
        data: {
          artifactId,
          assessmentId,
          kind: "FINAL_REPORT",
          lifecycleState: "BUILDING",
          ruleSetVersionId,
          repositorySnapshotId: snapshotId,
          repositoryCommit: commitSha,
          caseRevision: 1,
          schemaVersion: "1.0.0",
          storageRef: `/reports/${artifactId}.pdf`,
          contentSha256: `sha256:${"9".repeat(64)}`,
          sizeBytes: 1024,
        },
      });
      await prisma.assessmentArtifact.update({
        where: { artifactId },
        data: { lifecycleState: "ACTIVE", activatedAt: new Date() },
      });
      return assessmentId;
    }

    async function overviewFor(assessmentId: string) {
      const result = await loader.loadCustomerOverview({
        sessionUserId: userId,
        subjectRole: AUTH_USER_ROLES.customer,
        correlationId: `corr-undetermined-${randomUUID()}`,
      });
      const assessment = result.assessments.find(
        (item) => item.assessmentId === assessmentId,
      );
      expect(assessment).toBeDefined();
      return { summary: result.complianceSummary, assessment: assessment! };
    }

    it("accepts a trusted abstention, shows it as unresolved, and does not hold a completed assessment in progress", async () => {
      const assessmentId = await seedCompleteAssessmentWithDecision({
        compliance: "INSUFFICIENT_EVIDENCE",
        criteria: ({ coverage }) => [
          {
            criterionId: "crit-1",
            outcome: "NOT_DETERMINED",
            // The typed source must survive both SQL tracking and in-memory validation.
            rationale: "The pinned source does not state a retention period.",
            references: [coverage],
            gap: {
              ...gap,
              source: RULE_DECISION_GAP_SOURCES.PINNED_LAW,
              missingInformation: "Statutory retention threshold",
            },
          },
        ],
      });

      const { summary, assessment } = await overviewFor(assessmentId);

      expect(summary.compliantCount).toBe(0);
      expect(summary.nonCompliantCount).toBe(0);
      expect(summary.unresolvedCount).toBe(1);
      expect(assessment.compliance).toMatchObject({
        compliantCount: 0,
        nonCompliantCount: 0,
        unresolvedCount: 1,
      });
      // The abstention is a finished, verified outcome: it must not read as a decision inconsistency or as still running.
      expect(assessment.trust.reason).not.toBe(
        TRACKING_UNTRUSTED_REASONS.DECISION_INCONSISTENCY,
      );
      expect(assessment.trust.reason).not.toBe("UNRESOLVED_RULES");
      expect(assessment.trust.trustStatus).toBe(
        TRACKING_TRUST_STATUSES.TRUSTED,
      );
    });

    it("counts an accepted abstention as unresolved in the obligation aggregate as well, matching the per-assessment trust", async () => {
      const assessmentId = await seedCompleteAssessmentWithDecision({
        compliance: "INSUFFICIENT_EVIDENCE",
        criteria: ({ coverage }) => [
          {
            criterionId: "crit-1",
            outcome: "NOT_DETERMINED",
            rationale: "Retention could not be established from the repository",
            references: [coverage],
            gap,
          },
        ],
      });

      const obligations = await loader.loadCustomerObligations({
        sessionUserId: userId,
        subjectRole: AUTH_USER_ROLES.customer,
        correlationId: `corr-undetermined-obligations-${randomUUID()}`,
      });

      const item = obligations.items.find(
        (candidate) => candidate.assessmentRuleId === "RULE-1",
      );
      expect(item).toBeDefined();
      expect(item).toMatchObject({
        compliantCount: 0,
        nonCompliantCount: 0,
        unresolvedCount: 1,
      });
      const assessment = item?.assessments.find(
        (candidate) => candidate.assessmentId === assessmentId,
      );
      expect(assessment?.trustStatus).toBe(TRACKING_TRUST_STATUSES.TRUSTED);
    });

    it("accepts a proven violation recorded next to an undetermined criterion in SQL and per-assessment evaluation", async () => {
      const assessmentId = await seedCompleteAssessmentWithDecision({
        compliance: "NON_COMPLIANT",
        criteria: ({ source, coverage }) => [
          {
            criterionId: "crit-1",
            outcome: "NOT_MET",
            rationale: "Records are kept forever",
            references: [source],
          },
          {
            criterionId: "crit-2",
            outcome: "NOT_DETERMINED",
            rationale: "Deletion on request could not be established",
            references: [coverage],
            gap,
          },
        ],
      });

      const { summary, assessment } = await overviewFor(assessmentId);

      // Both the SQL summary and the per-assessment evaluation must count the same trusted violation.
      expect(summary.nonCompliantCount).toBe(1);
      expect(summary.unresolvedCount).toBe(0);
      expect(assessment.compliance.nonCompliantCount).toBe(1);
      expect(assessment.compliance.unresolvedCount).toBe(0);
      expect(assessment.trust.reason).not.toBe(
        TRACKING_UNTRUSTED_REASONS.DECISION_INCONSISTENCY,
      );
    });

    const unmet = (source: Prisma.InputJsonObject): Prisma.InputJsonObject => ({
      criterionId: "crit-1",
      outcome: "NOT_MET",
      rationale: "Records are kept forever",
      references: [source],
    });
    const undetermined = (
      coverage: Prisma.InputJsonObject,
      overrides: Prisma.InputJsonObject = {},
    ): Prisma.InputJsonObject => ({
      criterionId: "crit-2",
      outcome: "NOT_DETERMINED",
      rationale: "Deletion on request could not be established",
      references: [coverage],
      gap,
      ...overrides,
    });

    it.each<
      [
        string,
        "COMPLIANT" | "NON_COMPLIANT" | "INSUFFICIENT_EVIDENCE",
        (refs: {
          source: { type: string; evidenceId: string };
          coverage: { type: string; evidenceId: string };
        }) => Prisma.InputJsonObject[],
      ]
    >([
      [
        "a source outside the shared gap vocabulary",
        "NON_COMPLIANT",
        ({ source, coverage }) => [
          unmet(source),
          undetermined(coverage, { gap: { ...gap, source: "INVALID_SOURCE" } }),
        ],
      ],
      [
        "an undetermined criterion without a gap",
        "NON_COMPLIANT",
        ({ source, coverage }) => [
          unmet(source),
          Object.fromEntries(
            Object.entries(undetermined(coverage)).filter(
              ([key]) => key !== "gap",
            ),
          ),
        ],
      ],
      [
        "a gap on a criterion that was determined",
        "NON_COMPLIANT",
        ({ source }) => [{ ...unmet(source), gap }],
      ],
      [
        "a gap whose kind is not a supported kind",
        "NON_COMPLIANT",
        ({ source, coverage }) => [
          unmet(source),
          undetermined(coverage, { gap: { ...gap, kind: "GUESS" } }),
        ],
      ],
      [
        "a gap without any recorded attempt",
        "NON_COMPLIANT",
        ({ source, coverage }) => [
          unmet(source),
          undetermined(coverage, { gap: { ...gap, attempts: [] } }),
        ],
      ],
      [
        "a gap with more than ten attempts",
        "NON_COMPLIANT",
        ({ source, coverage }) => [
          unmet(source),
          undetermined(coverage, {
            gap: {
              ...gap,
              attempts: Array.from({ length: 11 }, (_, i) => `Attempt ${i}`),
            },
          }),
        ],
      ],
      [
        "a gap with an unexpected key",
        "NON_COMPLIANT",
        ({ source, coverage }) => [
          unmet(source),
          undetermined(coverage, { gap: { ...gap, confidence: 0.4 } }),
        ],
      ],
      [
        "a gap naming only whitespace as the missing information",
        "NON_COMPLIANT",
        ({ source, coverage }) => [
          unmet(source),
          undetermined(coverage, {
            gap: { ...gap, missingInformation: " \t\n " },
          }),
        ],
      ],
      [
        "a non-string attempt",
        "NON_COMPLIANT",
        ({ source, coverage }) => [
          unmet(source),
          undetermined(coverage, { gap: { ...gap, attempts: [42] } }),
        ],
      ],
      [
        "a compliant verdict that hides an undetermined criterion",
        "COMPLIANT",
        ({ source, coverage }) => [
          { ...unmet(source), outcome: "MET" },
          undetermined(coverage),
        ],
      ],
      [
        "a violation with no unmet criterion",
        "NON_COMPLIANT",
        ({ coverage }) => [undetermined(coverage)],
      ],
    ])(
      "fails closed with parity between SQL and per-assessment evaluation for %s",
      async (_label, compliance, criteria) => {
        const assessmentId = await seedCompleteAssessmentWithDecision({
          compliance,
          criteria,
        });

        const { summary, assessment } = await overviewFor(assessmentId);

        expect(summary.compliantCount).toBe(0);
        expect(summary.nonCompliantCount).toBe(0);
        expect(summary.unresolvedCount).toBe(1);
        expect(assessment.compliance.compliantCount).toBe(0);
        expect(assessment.compliance.nonCompliantCount).toBe(0);
        expect(assessment.compliance.unresolvedCount).toBe(1);
        expect(assessment.trust.reason).toBe(
          TRACKING_UNTRUSTED_REASONS.DECISION_INCONSISTENCY,
        );
      },
    );
  });
});
