import { randomUUID } from "node:crypto";
import {
  ASSESSMENT_LIFECYCLE_STATES,
  DECISION_RESOLUTION_STATES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionSchema,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_AUDIT_MODES,
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_FACT_AUTHORITIES,
  ASSESSMENT_FACT_KINDS,
  CODE_CHANGE_CLASSES,
  CODE_IMPACT_POLICY_REVISION,
  CODE_IMPACT_REASONS,
  CODE_RULE_VERDICTS,
  GRAPH_IMPACT_STATUSES,
  LEGAL_DEPENDENCY_COMPLETENESS,
  REASSESSMENT_BUSINESS_CONTEXT_MODES,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_PLAN_STATUSES,
  REASSESSMENT_RULE_ACTIONS,
  REASSESSMENT_SELECTOR_TYPES,
  REASSESSMENT_STATUSES,
  REASSESSMENT_TRIGGER_TYPES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_AUDIT_STATUSES,
  RULE_SET_ADMISSION_PURPOSES,
  computeRepositorySetDigest,
  type CodeReuseMode,
  type CodeRuleVerdict,
  type LegalDependencyManifest,
  type RepositoryChangeSet,
  type ReassessmentExecutionMode,
  type ReassessmentPlanPayload,
} from "@lcsp/contracts/assessment-domain";
import {
  ArtifactLifecycleState,
  LegalRequirementCoverageState,
  LegalSourceLifecycleStatus,
  RepositoryScanTriggerSource,
} from "@prisma/client";
import type { PrismaService } from "../../src/infrastructure/prisma/prisma.service.js";
import { AssessmentRuleAuditService } from "../../src/modules/assessment/application/services/assessment-rule-audit.service.js";
import { AssessmentEventAppender } from "../../src/modules/assessment/application/services/assessment-event-appender.service.js";
import type { EvidenceRevalidationService } from "../../src/modules/assessment/application/services/evidence-revalidation.service.js";
import { ReassessmentDecisionReuseService } from "../../src/modules/assessment/application/services/reassessment-decision-reuse.service.js";
import { RuleDecisionRecorder } from "../../src/modules/assessment/application/commands/submit-rule-decision/rule-decision-recorder.js";
import { evaluateRuleDecisionGate } from "../../src/modules/assessment/domain/autonomous-decision-gate.js";
import {
  canonicalJson,
  sha256Hex,
} from "../../src/modules/assessment/domain/domain-ids.js";
import { projectReassessmentLaw } from "../../src/modules/assessment/domain/reassessment-planner.js";
import { AssessmentCaseSupport } from "../../src/modules/assessment/infrastructure/persistence/assessment-case-support.service.js";
import { AuditWriterService } from "../../src/platform/audit/audit-writer.service.js";
import { OutboxRepository } from "../../src/platform/outbox/outbox.repository.js";

const DAY = "2026-12-14";
const DATE = new Date(`${DAY}T00:00:00.000Z`);
const COMMIT = "a".repeat(40);
const REPOSITORY_ID = "42";
const REPOSITORY_KEY = "repo";
const REPOSITORY_FULL_NAME = "fixture/repo";
const LR = "LR-1";
const CRITERION = "C-1";
const RULE = { assessmentRuleId: "R-1", assessmentRuleVersion: "1" };

// This fixture exercises the actual gate, recorder, audit submission and PostgreSQL relations.
// The legal projection is deterministic so each test can focus on execution and decision lineage.
export async function incrementalReassessmentPostgresFixture(
  prisma: PrismaService,
  options: {
    factDependency?: boolean;
    /** Overrides the cited source excerpt of the base decision (a real excerpt hash for rebinding scenarios). */
    sourceEvidence?: {
      path: string;
      startLine: number;
      endLine: number;
      excerptSha256: string;
    };
    /** Directory the base decision's search coverage scanned (default `src/`). */
    searchScope?: string;
    /** Lets the reuse service re-locate source evidence across a code change. */
    revalidation?: EvidenceRevalidationService;
  } = {},
) {
  const ownerId = randomUUID();
  const baseId = randomUUID();
  const correlationId = randomUUID();
  await prisma.user.create({
    data: {
      id: ownerId,
      email: `${ownerId}@example.test`,
      passwordHash: "x",
      emailVerified: true,
      failedLoginCount: 0,
    },
  });
  await prisma.billingWallet.create({
    data: {
      userId: ownerId,
      availableCredits: 10n,
      balanceMicrocredits: 10_000_000n,
    },
  });
  const source = await prisma.legalSourceVersion.create({
    data: {
      version: `reuse-${ownerId}`,
      sourceManifest: {},
      status: LegalSourceLifecycleStatus.INVALID,
    },
  });
  const createRuleSet = (version: string) =>
    prisma.$transaction(async (tx) => {
      const ruleSet = await tx.complianceRuleSetVersion.create({
        data: {
          version,
          legalSourceVersionId: source.id,
          ruleSetDigest: "fixture-rule-digest",
          selectedPreparationResults: [{ fixture: true }],
        },
      });
      const rule = await tx.assessmentRule.create({
        data: {
          ruleSetVersionId: ruleSet.id,
          ...RULE,
          concept: "Source evidence",
          legalIntent: "Verify the criterion",
          applicabilityGuidance: "",
          criteria: [{ criterionId: CRITERION }],
          contract: {},
          sourceFingerprint: "fixture",
          contentDigest: "portable",
          ordinal: 0,
        },
      });
      const requirement = await tx.legalRequirement.create({
        data: {
          ruleSetVersionId: ruleSet.id,
          legalRequirementId: LR,
          title: "Repository compliance",
          proposition: "Keep accepted source evidence.",
          applicabilityConditions: [],
          qualifiers: [],
          exceptions: [],
          nonRepositoryDuty: false,
          coverageState:
            LegalRequirementCoverageState.COVERED_BY_ASSESSMENT_RULES,
          contentDigest: "portable",
          ordinal: 0,
        },
      });
      await tx.assessmentRuleLegalRequirement.create({
        data: {
          ruleSetVersionId: ruleSet.id,
          assessmentRuleRowId: rule.id,
          legalRequirementRowId: requirement.id,
        },
      });
      // Move through the scoped ACTIVE slot transactionally. Retain immutable test history as SUPERSEDED.
      await tx.complianceRuleSetVersion.updateMany({
        where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
        data: {
          lifecycleState: ArtifactLifecycleState.SUPERSEDED,
          supersededAt: DATE,
        },
      });
      await tx.complianceRuleSetVersion.update({
        where: { id: ruleSet.id },
        data: {
          lifecycleState: ArtifactLifecycleState.ACTIVE,
          validationOutcome: "PASSED",
          activatedAt: DATE,
        },
      });
      await tx.complianceRuleSetVersion.update({
        where: { id: ruleSet.id },
        data: {
          lifecycleState: ArtifactLifecycleState.SUPERSEDED,
          supersededAt: DATE,
        },
      });
      return ruleSet;
    });
  const baseRuleSet = await createRuleSet(`old-${ownerId}`);
  const targetRuleSet = await createRuleSet(`next-${ownerId}`);

  const createCase = (
    assessmentId: string,
    ruleSetVersionId: string,
    commit = COMMIT,
  ) =>
    prisma.$transaction(async (tx) => {
      const connectionId = randomUUID();
      const repositorySnapshotId = randomUUID();
      const repositoryScanJobId = randomUUID();
      await tx.assessment.create({
        data: {
          id: assessmentId,
          ownerId,
          name: "Reassessment evidence test",
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
          lifecycleRevision: 2,
        },
      });
      await tx.assessmentRuntime.create({
        data: {
          assessmentId,
          threadId: randomUUID(),
          rootAgentVersion: "fixture",
          checkpointNamespace: assessmentId,
        },
      });
      await tx.repositoryConnection.create({
        data: {
          id: connectionId,
          assessmentId,
          userId: ownerId,
          installationId: randomUUID(),
          repositoryId: REPOSITORY_ID,
          repositoryName: REPOSITORY_KEY,
          repositoryFullName: REPOSITORY_FULL_NAME,
          defaultBranch: "main",
          permissions: {},
        },
      });
      await tx.repositorySnapshot.create({
        data: {
          id: repositorySnapshotId,
          assessmentId,
          connectionId,
          repositoryId: REPOSITORY_ID,
          repositoryFullName: REPOSITORY_FULL_NAME,
          commitSha: commit,
          actorId: ownerId,
          providerMetadata: {},
        },
      });
      await tx.repositoryScanJob.create({
        data: {
          id: repositoryScanJobId,
          assessmentId,
          snapshotId: repositorySnapshotId,
          idempotencyKey: randomUUID(),
          triggerSource: RepositoryScanTriggerSource.TRUSTED,
          correlationId,
        },
      });
      const pin = {
        repositoryKey: REPOSITORY_KEY,
        ordinal: 0,
        connectionId,
        repositoryId: REPOSITORY_ID,
        repositoryFullName: REPOSITORY_FULL_NAME,
        repositorySnapshotId,
        repositoryCommit: commit,
        repositoryScanJobId,
        sourcePathPrefix: null,
      };
      const repositorySetDigest = computeRepositorySetDigest([pin]);
      await tx.$executeRaw`SELECT set_config('lcsp.rule_set_admission', 'HISTORICAL', true)`;
      await tx.assessmentCase.create({
        data: {
          assessmentId,
          ruleSetVersionId,
          auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
          repositorySnapshotId,
          repositoryCommit: commit,
          repositoryScanJobId,
          repositorySetDigest,
          repositoryCount: 1,
          repositories: { create: pin },
        },
      });
      await tx.assessmentDecisionCoverage.create({
        data: { assessmentId, ruleSetVersionId, ...RULE },
      });
      return { ...pin, repositorySetDigest };
    });

  const basePin = await createCase(baseId, baseRuleSet.id);
  const manifest: LegalDependencyManifest = {
    assessmentRuleId: RULE.assessmentRuleId,
    primaryProvisions: [],
    definitions: [],
    exceptions: [],
    exceptionTextDigests: [],
    applicabilityConditions: [],
    semanticClaimIds: [],
    effectDependencies: [],
    incomingRelations: [],
    effectiveDate: DAY,
    effectPolicyRevision: "fixture-policy",
    semanticClosureDigest: "semantic",
    effectiveContentDigest: "effective",
    incomingRelationsDigest: "incoming",
    ruleContentDigest: "rule",
    dependencyDigest: `sha256:${"f".repeat(64)}`,
    completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
    incompleteReasons: [],
  };
  const manifests = new Map([[manifest.assessmentRuleId, manifest]]);
  const manifestService = { build: () => manifests };
  const support = new AssessmentCaseSupport();
  const audit = new AuditWriterService(prisma);
  const outbox = new OutboxRepository(prisma);
  const events = new AssessmentEventAppender(outbox, audit);
  const auditService = new AssessmentRuleAuditService(
    prisma,
    outbox,
    support,
    audit,
    manifestService as never,
  );
  const reuse = new ReassessmentDecisionReuseService(
    prisma,
    support,
    events,
    audit,
    manifestService as never,
    options.revalidation,
  );
  const recorder = new RuleDecisionRecorder(support, events, audit);
  const legalProjectionDigest = projectReassessmentLaw(DATE, manifests);

  const submit = (
    id: string,
    ruleSet: typeof baseRuleSet,
    pin: typeof basePin,
    incremental = false,
  ) =>
    auditService.submit(
      id,
      ownerId,
      correlationId,
      {
        idempotencyKey: randomUUID(),
        expectedAuditRevision: 0,
        ruleSetVersionId: ruleSet.id,
        ruleSetDigest: ruleSet.ruleSetDigest,
        repositorySnapshotId: pin.repositorySnapshotId,
        repositoryCommit: pin.repositoryCommit,
        repositorySetDigest: pin.repositorySetDigest,
        scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
        rules: [RULE],
      },
      {
        legalEvaluationDate: DAY,
        ...(incremental
          ? { expectedLegalProjectionDigest: legalProjectionDigest }
          : {}),
      },
    );

  const fakeRoot = (id: string, requestId: string, original?: RuleDecision) =>
    prisma.$transaction(async (tx) => {
      await support.lockCase(tx, id);
      const pins = await support.loadPins(tx, id, correlationId, true);
      const cited = options.sourceEvidence ?? {
        path: "src/index.ts",
        startLine: 1,
        endLine: 8,
        excerptSha256: `sha256:${"a".repeat(64)}`,
      };
      const sourceEvidence = await tx.assessmentEvidence.create({
        data: {
          assessmentId: id,
          evidenceId: randomUUID(),
          type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
          repositoryKey: REPOSITORY_KEY,
          repositoryCommit: pins.repositoryCommit,
          contentSha256: cited.excerptSha256,
          payload: {
            path: cited.path,
            startLine: cited.startLine,
            endLine: cited.endLine,
          },
        },
      });
      const searchEvidence = await tx.assessmentEvidence.create({
        data: {
          assessmentId: id,
          evidenceId: randomUUID(),
          type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
          repositoryKey: REPOSITORY_KEY,
          repositoryCommit: pins.repositoryCommit,
          contentSha256: `sha256:${"b".repeat(64)}`,
          payload: {
            scopes: [
              { kind: "SOURCE_DIRECTORY", path: options.searchScope ?? "src/" },
            ],
            queries: [
              { tool: "rg", query: "bypass", resultCount: 0, truncated: false },
            ],
            inspectedEntryPoints: ["src/index.ts"],
            knownGaps: [],
            directSourceFallbacks: [],
          },
        },
      });
      const sourceRef = {
        type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
        evidenceId: sourceEvidence.evidenceId,
      };
      const searchRef = { ...sourceRef, evidenceId: searchEvidence.evidenceId };
      // The optional base decision carries a real accepted human fact with its exact case revision.
      const factRefs =
        options.factDependency && id === baseId
          ? [
              {
                type: RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT,
                caseRevision: pins.caseRevision,
                factId: (
                  await tx.assessmentCaseFact.create({
                    data: {
                      factId: randomUUID(),
                      assessmentId: id,
                      caseRevision: pins.caseRevision,
                      kind: ASSESSMENT_FACT_KINDS.FACT,
                      authority: ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED,
                      statement: "The owner confirms this system is deployed.",
                    },
                  })
                ).factId,
              },
            ]
          : [];
      const decision = ruleDecisionSchema.parse({
        ...RULE,
        scopeId: ASSESSMENT_DECISION_SCOPE,
        caseRevision: pins.caseRevision,
        ruleSetVersionId: pins.ruleSetVersionId,
        repositorySnapshotId: pins.repositorySnapshotId,
        repositoryCommit: pins.repositoryCommit,
        legalContextRefs: [{ legalContextId: LR }],
        applicability:
          original?.applicability ?? RULE_DECISION_APPLICABILITIES.APPLICABLE,
        compliance:
          original?.compliance ?? RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
        rationale:
          original?.rationale ??
          "Source verification established the requirement.",
        references: [sourceRef, searchRef, ...factRefs],
        criteria: [
          {
            criterionId: CRITERION,
            outcome:
              original?.criteria[0]?.outcome ??
              RULE_DECISION_CRITERION_OUTCOMES.MET,
            rationale:
              original?.criteria[0]?.rationale ??
              "The pinned evidence meets the criterion.",
            references: [sourceRef],
          },
        ],
      });
      const gateResult = evaluateRuleDecisionGate(
        decision,
        await support.buildValidationContext(tx, {
          assessmentId: id,
          pins,
          decision,
        }),
      );
      if (!gateResult.accepted)
        throw new Error(
          `Fixture decision failed gate: ${JSON.stringify(gateResult.validationFailures)}`,
        );
      const recorded = await recorder.recordAcceptedInTx(tx, {
        assessmentId: id,
        auditRequestId: requestId,
        correlationId,
        pins,
        decision,
        gateResult,
        requestDigest: sha256Hex(canonicalJson(decision)),
        idempotencyKey: randomUUID(),
        expectedDecisionRevision: 0,
        coverageState: DECISION_RESOLUTION_STATES.PENDING,
      });
      await tx.assessmentRuleAuditRequest.update({
        where: { requestId },
        data: { status: RULE_AUDIT_STATUSES.COMPLETED, completedAt: DATE },
      });
      return { ...recorded, decision };
    });
  const baseRequest = await submit(baseId, baseRuleSet, basePin);
  const baseDecision = await fakeRoot(baseId, baseRequest.requestId);
  const createTarget = async (
    executionMode: ReassessmentExecutionMode,
    // A code change pins the target commit, the stored change set and the plan's code verdict for the rule.
    codeChange?: {
      changeSet: RepositoryChangeSet;
      reuseMode: CodeReuseMode;
      verdict: CodeRuleVerdict;
    },
  ) => {
    const id = randomUUID();
    const targetCommit = codeChange?.changeSet.targetCommit ?? COMMIT;
    const pin = await createCase(id, targetRuleSet.id, targetCommit);
    const incremental =
      executionMode === REASSESSMENT_EXECUTION_MODES.INCREMENTAL;
    if (codeChange) {
      const { changeSet } = codeChange;
      await prisma.repositoryChangeSet.upsert({
        where: { digest: changeSet.digest },
        update: {},
        create: {
          digest: changeSet.digest,
          repositoryKey: changeSet.repositoryKey,
          baseCommit: changeSet.baseCommit,
          targetCommit: changeSet.targetCommit,
          payload: changeSet,
          complete: changeSet.complete,
        },
      });
    }
    const payload: ReassessmentPlanPayload = {
      baseAssessmentId: baseId,
      triggerType: REASSESSMENT_TRIGGER_TYPES.MANUAL_LEGAL_REASSESSMENT,
      executionMode,
      ruleSetVersionId: targetRuleSet.id,
      ruleSetDigest: targetRuleSet.ruleSetDigest,
      legalSourceVersionId: source.id,
      purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
      businessContextMode: REASSESSMENT_BUSINESS_CONTEXT_MODES.COLLECT_AGAIN,
      legalEvaluationDate: DAY,
      historicalLegalBasis: false,
      repositories: [
        {
          baseRepositorySnapshotId: basePin.repositorySnapshotId,
          repositoryKey: REPOSITORY_KEY,
          repositoryId: REPOSITORY_ID,
          repositoryFullName: REPOSITORY_FULL_NAME,
          sourcePathPrefix: null,
          selectorType: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
          requestedRevision: "main",
          previousCommit: COMMIT,
          targetCommit,
          changed: !!codeChange,
        },
      ],
      ...(codeChange
        ? {
            codeImpact: {
              policyRevision: CODE_IMPACT_POLICY_REVISION,
              reuseMode: codeChange.reuseMode,
              repositories: [
                {
                  repositoryKey: REPOSITORY_KEY,
                  changeSetDigest: codeChange.changeSet.digest,
                  complete: codeChange.changeSet.complete,
                  classHistogram: { [CODE_CHANGE_CLASSES.COSMETIC]: 1 },
                  graphImpactStatus: GRAPH_IMPACT_STATUSES.NOT_REQUESTED,
                  graphImpactDigest: null,
                },
              ],
              newCapabilitySignals: [],
              impactDigest: `sha256:${"c".repeat(64)}`,
            },
          }
        : {}),
      scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
      selectedRules: [RULE],
      unmappedRules: [],
      versionChangedRuleCount: 0,
      contextCandidates: [],
      ...(incremental
        ? {
            legalImpact: {
              legalProjectionDigest,
              effectPolicyRevision: manifest.effectPolicyRevision,
              evaluatedAt: DATE.toISOString(),
              rulePlan: [
                {
                  assessmentRuleId: RULE.assessmentRuleId,
                  action: REASSESSMENT_RULE_ACTIONS.REVALIDATE,
                  reasons: [],
                  changedComponents: [],
                  needsHumanReview: false,
                  targetDependencyDigest: manifest.dependencyDigest,
                  baseDecisionId: baseDecision.decisionId,
                  ...(codeChange
                    ? {
                        codeVerdict: codeChange.verdict,
                        rebindRequired:
                          codeChange.verdict ===
                          CODE_RULE_VERDICTS.REBIND_REQUIRED,
                        codeReasons:
                          codeChange.verdict ===
                          CODE_RULE_VERDICTS.REBIND_REQUIRED
                            ? [CODE_IMPACT_REASONS.CODE_EVIDENCE_TOUCHED]
                            : [],
                      }
                    : {}),
                },
              ],
              newRules: [],
              removedRules: [],
              reviewRules: [],
              changes: [],
              uncoveredNewProvisions: [],
            },
          }
        : {}),
    };
    const plan = await prisma.reassessmentPlan.create({
      data: {
        baseAssessmentId: baseId,
        ownerId,
        planDigest: `sha256:${sha256Hex(canonicalJson(payload))}`,
        payload,
        status: REASSESSMENT_PLAN_STATUSES.CONSUMED,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const lineage = await prisma.assessmentReassessment.create({
      data: {
        baseAssessmentId: baseId,
        targetAssessmentId: id,
        planId: plan.id,
        planDigest: plan.planDigest,
        executionMode,
        triggerType: payload.triggerType,
        baseRuleSetVersionId: baseRuleSet.id,
        targetRuleSetVersionId: targetRuleSet.id,
        baseRepositoryDigest: basePin.repositorySetDigest,
        targetRepositoryDigest: pin.repositorySetDigest,
        legalEvaluationDate: DATE,
        historicalLegalBasis: false,
        idempotencyKey: randomUUID(),
        status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
      },
    });
    return {
      id,
      pin,
      lineage,
      targetRuleSet,
      seed: (actorId = ownerId) =>
        reuse.seed({
          reassessmentId: lineage.id,
          ownerId: actorId,
          correlationId,
        }),
      submit: () => submit(id, targetRuleSet, pin, incremental),
      /** The owner's view of one audit request (per-rule progress), as the customer sees it. */
      auditView: (requestId: string) =>
        auditService.request(id, ownerId, correlationId, requestId),
      /** The owner's retry of a failed audit request, which re-queues Root for the same frozen scope. */
      retryAudit: (requestId: string) =>
        auditService.retry(id, ownerId, correlationId, requestId, randomUUID()),
      /** A real Root decision; by default it repeats the base conclusion, a caller may pass another one. */
      fakeRoot: (
        requestId: string,
        conclusion: RuleDecision = baseDecision.decision,
      ) => fakeRoot(id, requestId, conclusion),
    };
  };
  // Immutable legal publication fixtures remain on the guarded disposable database.
  return {
    ownerId,
    baseId,
    baseDecision,
    /** The real reuse service, for specs that observe what it would do (the SHADOW dry run). */
    reuse,
    correlationId,
    createTarget,
    changeLegalProjection: () => {
      manifests.set(manifest.assessmentRuleId, {
        ...manifest,
        dependencyDigest: `sha256:${"e".repeat(64)}`,
      });
    },
  };
}
