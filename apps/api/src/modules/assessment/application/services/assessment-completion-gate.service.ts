import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
  BLOCKER_REASONS,
  DECISION_RESOLUTION_STATES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionReferences,
  ruleDecisionSchema,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_ARTIFACT_KINDS,
  ASSESSMENT_COMPLETION_BLOCKER_CODES,
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_RECORD_STATES,
  ASSESSMENT_ROOT_BOUNDARY,
  DECISION_VALIDATION_FAILURE_CODES,
  computeRepositorySetDigest,
  type AssessmentCompletionBlocker,
} from "@lcsp/contracts/assessment-domain";
import { ASSESSMENT_RUNTIME_CONTROL_STATES as Controls } from "@lcsp/contracts/evidence";
import { repositorySourcePathPrefixSchema } from "@lcsp/contracts/github-integration";
import { HttpException, Injectable } from "@nestjs/common";
import {
  ArtifactLifecycleState,
  HumanResolutionRequestStatus,
  ComplianceRuleSetValidationOutcome,
  Prisma,
  RepositoryScanJobStatus,
  RepositorySnapshotStatus,
} from "@prisma/client";

import {
  AssessmentCaseSupport,
  type PinnedRepository,
} from "../../infrastructure/persistence/assessment-case-support.service.js";
import { validateRuleDecision } from "../../domain/decision-validator.js";
import { decisionDependencyGraphIsComplete } from "@lcsp/contracts/assessment";
import { validateLegalProvenance } from "../../domain/legal-provenance-validator.js";
import { pinnedRepositorySetMatches } from "../../domain/repository-set-pin.js";

const REQUIRED_INPUT_BLOCKER_REASONS: ReadonlySet<string> = new Set([
  BLOCKER_REASONS.REQUIRED_DOCUMENT_UNAVAILABLE,
  BLOCKER_REASONS.REQUIRED_RUNTIME_INPUT_UNAVAILABLE,
]);

/**
 * Business purpose: Extract an exact repository source range for report provenance.
 * Business rules:
 * - Only a path and integer start/end lines constitute a cited range.
 * Execution flow:
 * 1. Inspect the stored evidence payload and project its location fields.
 * Failure cases:
 * - Missing or malformed location fields return null, not a fabricated citation.
 * Side effects:
 * - None; evidence stays unchanged.
 */
function citedRange(
  payload: unknown,
): { path: string; startLine: number; endLine: number } | null {
  if (payload === null || typeof payload !== "object") return null;
  const { path, startLine, endLine } = payload as Record<string, unknown>;
  return typeof path === "string" &&
    Number.isInteger(startLine) &&
    Number.isInteger(endLine)
    ? { path, startLine: startLine as number, endLine: endLine as number }
    : null;
}

export interface AssessmentFinalizationSnapshot {
  riskAssessmentPhase?: unknown;
  caseRevision: number;
  pins: {
    ruleSetVersionId: string;
    repositorySnapshotId: string;
    repositoryScanJobId: string;
    repositoryCommit: string;
    /** The verified pinned set when the assessment is pinned to several repositories. */
    repositorySetDigest?: string;
    repositories?: PinnedRepository[];
  };
  legalProvenance: {
    source: { id: string; version: string; status: string };
    requirements: Array<{
      id: string;
      legalRequirementId: string;
      coverageState: string;
      provenance: Array<{
        legalSourceVersionId: string;
        chunkId: string | null;
        documentId: string;
        locator: string;
        contentSha256: string;
      }>;
    }>;
    rules: Array<{
      assessmentRuleId: string;
      legalRequirementRowIds: string[];
    }>;
  };
  decisions: Array<{
    decisionId: string;
    decisionRevision: number;
    dependencyValidation?: {
      caseRevision: number;
      dependencyGraphComplete: true;
      evidenceDependencies: Array<{ evidenceId: string }>;
      factDependencies: Array<{ factId: string }>;
    };
    decision: RuleDecision;
  }>;
  evidence: Array<{
    evidenceId: string;
    type: string;
    contentSha256: string;
    repositoryCommit: string;
    /** Repository range the evidence cites, when it cites one (REPOSITORY_SOURCE). */
    source: { path: string; startLine: number; endLine: number } | null;
  }>;
  facts: Array<{
    factId: string;
    caseRevision: number;
    kind: string;
    authority: string;
    statement: string;
    evidenceIds: string[];
  }>;
}

export interface AssessmentCompletionInspection {
  lifecycleState: string;
  blockers: AssessmentCompletionBlocker[];
  snapshot: AssessmentFinalizationSnapshot | null;
}

@Injectable()
export class AssessmentCompletionGate {
  constructor(private readonly support: AssessmentCaseSupport) {}

  /**
   * Business purpose: Determine whether a Customer Assessment is eligible for finalization or partial customer report generation.
   * Business rules:
   * - In strict completion mode (`allowPartial !== true`), every pinned rule requires a currently supported accepted decision and valid provenance; human requests, stopped executions, stale evidence and broken source pins block completion.
   * - When `allowPartial === true`, lifecycle/runtime/open-HITL/incomplete-rule readiness blockers are skipped, while pin integrity, legal provenance, and per-decision evidence validation remain strictly enforced for every resolved rule included in the snapshot (at least one resolved decision required).
   * - An older immutable decision survives an unrelated case revision only when its normalized dependency ledger exactly matches its packet and every referenced fact/evidence remains valid.
   * - Decision validation uses the immutable scope from the same owned snapshot and commit;
   *   missing or malformed source scope blocks instead of widening access.
   * Execution flow:
   * 1. Read the case, pins, coverage, decisions, evidence and facts.
   * 2. Validate runtime/lifecycle readiness unless partial mode is enabled.
   * 3. Validate each persisted resolved decision against pinned evidence, facts, and source scope.
   * 4. Assemble the report snapshot when no integrity blockers remain (and at least one resolved decision exists in partial mode).
   * Failure cases:
   * - Missing pins, broken provenance/snapshots, or zero resolved decisions in partial mode produce typed blockers; database errors propagate.
   * Side effects:
   * - Read-only transaction; this gate never manufactures decisions or evidence.
   */
  async inspectInTx(
    tx: Prisma.TransactionClient,
    assessmentId: string,
    options: { allowPartial?: boolean } = {},
  ): Promise<AssessmentCompletionInspection> {
    const allowPartial = options.allowPartial === true;
    const assessment = await tx.assessment.findUnique({
      where: { id: assessmentId },
      select: {
        lifecycleState: true,
        lifecycleRevision: true,
        blockerReason: true,
        blockerReference: true,
        runtime: {
          select: { executionState: true, currentExecutionId: true },
        },
      },
    });
    if (!assessment?.lifecycleState) {
      return {
        lifecycleState: ASSESSMENT_LIFECYCLE_STATES.CREATED,
        blockers: [
          {
            code: ASSESSMENT_COMPLETION_BLOCKER_CODES.ASSESSMENT_NOT_ACTIVE,
            reference: assessmentId,
          },
        ],
        snapshot: null,
      };
    }

    const blockers: AssessmentCompletionBlocker[] = [];
    const add = (
      code: AssessmentCompletionBlocker["code"],
      reference: string,
    ) => blockers.push({ code, reference: reference.slice(0, 200) });

    // Why: Customer partial report generation is allowed mid-run, while paused, or with open HITL requests,
    //   whereas strict finalization requires an active/finalizing assessment with an active running turn and no blockers.
    // How: Gate lifecycle/runtime/stop checks behind `!allowPartial`.
    // Invariant: Pin integrity, provenance, and evidence verification still execute identically in both modes.
    if (!allowPartial) {
      if (
        assessment.lifecycleState !== ASSESSMENT_LIFECYCLE_STATES.ACTIVE &&
        assessment.lifecycleState !== ASSESSMENT_LIFECYCLE_STATES.FINALIZING
      ) {
        add(
          assessment.lifecycleState ===
            ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_REQUIRED_INPUT
            ? ASSESSMENT_COMPLETION_BLOCKER_CODES.REQUIRED_INPUT_UNRESOLVED
            : ASSESSMENT_COMPLETION_BLOCKER_CODES.ASSESSMENT_NOT_ACTIVE,
          assessment.lifecycleState,
        );
      }
      if (assessment.blockerReason) {
        add(
          REQUIRED_INPUT_BLOCKER_REASONS.has(assessment.blockerReason)
            ? ASSESSMENT_COMPLETION_BLOCKER_CODES.REQUIRED_INPUT_UNRESOLVED
            : ASSESSMENT_COMPLETION_BLOCKER_CODES.ASSESSMENT_BLOCKED,
          assessment.blockerReason,
        );
      }
      if (
        assessment.runtime?.executionState !== AGENT_EXECUTION_STATES.RUNNING ||
        !assessment.runtime.currentExecutionId
      ) {
        add(
          ASSESSMENT_COMPLETION_BLOCKER_CODES.EXECUTION_FAILURE,
          assessmentId,
        );
      }

      if (assessment.runtime?.currentExecutionId) {
        const control = await tx.assessmentRuntimeTurn.findFirst({
          where: {
            id: assessment.runtime.currentExecutionId,
            assessmentId,
            boundary: ASSESSMENT_ROOT_BOUNDARY,
          },
          select: { state: true },
        });
        if (control?.state === Controls.stopRequested) {
          add(
            ASSESSMENT_COMPLETION_BLOCKER_CODES.RUNTIME_STOP_REQUESTED,
            assessment.runtime.currentExecutionId,
          );
        }
      }
    }

    const assessmentCase = await tx.assessmentCase.findUnique({
      where: { assessmentId },
      select: {
        caseRevision: true,
        ruleSetVersionId: true,
        repositorySnapshotId: true,
        repositoryScanJobId: true,
        repositoryCommit: true,
        repositorySetDigest: true,
        repositoryCount: true,
        pinnedAt: true,
        riskAssessmentPhase: true,
      },
    });
    if (
      !assessmentCase?.ruleSetVersionId ||
      !assessmentCase.repositorySnapshotId ||
      !assessmentCase.repositoryScanJobId ||
      !assessmentCase.repositoryCommit ||
      !assessmentCase.pinnedAt
    ) {
      add(ASSESSMENT_COMPLETION_BLOCKER_CODES.PINS_MISSING, assessmentId);
      return this.result(assessment.lifecycleState, blockers, null);
    }

    const pins = {
      ruleSetVersionId: assessmentCase.ruleSetVersionId,
      repositorySnapshotId: assessmentCase.repositorySnapshotId,
      repositoryScanJobId: assessmentCase.repositoryScanJobId,
      repositoryCommit: assessmentCase.repositoryCommit,
    };

    const ruleSet = await tx.complianceRuleSetVersion.findUnique({
      where: { id: pins.ruleSetVersionId },
      select: {
        id: true,
        lifecycleState: true,
        validationOutcome: true,
        legalSourceVersionId: true,
        legalSourceVersion: {
          select: { id: true, version: true, status: true },
        },
      },
    });

    const [
      snapshot,
      scanJob,
      rules,
      requirements,
      relations,
      ruleChunks,
      coverage,
      decisions,
      evidence,
      facts,
      openRequests,
      artifacts,
    ] = await Promise.all([
      tx.repositorySnapshot.findUnique({
        where: { id: pins.repositorySnapshotId },
        select: {
          id: true,
          repositoryId: true,
          assessmentId: true,
          commitSha: true,
          sourcePathPrefix: true,
          status: true,
          connectionId: true,
          repositoryFullName: true,
        },
      }),
      tx.repositoryScanJob.findUnique({
        where: { id: pins.repositoryScanJobId },
        select: {
          id: true,
          assessmentId: true,
          snapshotId: true,
          status: true,
        },
      }),
      tx.assessmentRule.findMany({
        where: { ruleSetVersionId: pins.ruleSetVersionId },
        select: {
          assessmentRuleId: true,
          assessmentRuleVersion: true,
          criteria: true,
          contract: true,
          legalRequirementLinks: { select: { legalRequirementRowId: true } },
        },
      }),
      tx.legalRequirement.findMany({
        where: { ruleSetVersionId: pins.ruleSetVersionId },
        select: {
          id: true,
          ruleSetVersionId: true,
          legalRequirementId: true,
          // Validation and provenance must use the same pinned requirements.
          applicabilityConditions: true,
          applicabilityLogic: true,
          qualifiers: true,
          exceptions: true,
          operativePropositions: true,
          coverageState: true,
          provenance: {
            orderBy: { ordinal: "asc" },
            select: {
              legalSourceVersionId: true,
              chunkId: true,
              documentId: true,
              locator: true,
              contentSha256: true,
              sourceEffectStatus: true,
              chunk: {
                select: {
                  legalSourceVersionId: true,
                  documentId: true,
                  locator: true,
                  contentSha256: true,
                  legalStatus: true,
                  sourceDocument: {
                    select: { legalSourceVersionId: true, documentId: true },
                  },
                },
              },
            },
          },
        },
      }),
      tx.legalRequirementContextRelation.findMany({
        where: {
          ruleSetVersionId: pins.ruleSetVersionId,
          toRuleId: { not: null },
        },
        select: { fromRuleId: true, toRuleId: true },
      }),
      tx.legalDocumentChunk.findMany({
        where: { legalSourceVersionId: ruleSet?.legalSourceVersionId ?? "" },
        select: {
          id: true,
          legalSourceVersionId: true,
          documentId: true,
          locator: true,
          contentSha256: true,
          legalStatus: true,
        },
      }),
      tx.assessmentDecisionCoverage.findMany({
        where: { assessmentId },
        select: {
          assessmentRuleId: true,
          ruleSetVersionId: true,
          assessmentRuleVersion: true,
          resolutionState: true,
          currentDecisionId: true,
          decisionRevision: true,
        },
      }),
      tx.assessmentRuleDecision.findMany({
        where: { assessmentId },
        orderBy: [{ assessmentRuleId: "asc" }, { decisionRevision: "desc" }],
        select: {
          decisionId: true,
          assessmentRuleId: true,
          assessmentRuleVersion: true,
          scopeId: true,
          ruleSetVersionId: true,
          decisionRevision: true,
          state: true,
          repositoryCommit: true,
          repositorySetDigest: true,
          caseRevision: true,
          decision: true,
          dependencyGraphComplete: true,
          evidenceDependencies: { select: { evidenceId: true } },
          factDependencies: { select: { factId: true } },
        },
      }),
      tx.assessmentEvidence.findMany({
        where: { assessmentId },
        select: {
          evidenceId: true,
          type: true,
          state: true,
          contentSha256: true,
          repositoryCommit: true,
          repositoryKey: true,
          payload: true,
        },
      }),
      tx.assessmentCaseFact.findMany({
        where: { assessmentId },
        include: { evidenceLinks: { select: { evidenceId: true } } },
      }),
      tx.assessmentHumanRequest.findMany({
        where: {
          assessmentId,
          status: HumanResolutionRequestStatus.OPEN,
        },
        select: { requestId: true },
      }),
      tx.assessmentArtifact.findMany({
        where: { assessmentId, kind: ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT },
        select: { artifactId: true },
      }),
    ]);

    if (
      !ruleSet ||
      (ruleSet.lifecycleState !== ArtifactLifecycleState.ACTIVE &&
        ruleSet.lifecycleState !== ArtifactLifecycleState.SUPERSEDED) ||
      ruleSet.validationOutcome !== ComplianceRuleSetValidationOutcome.PASSED ||
      rules.length === 0
    ) {
      add(
        ASSESSMENT_COMPLETION_BLOCKER_CODES.RULE_SET_INVALID,
        pins.ruleSetVersionId,
      );
    }
    if (ruleSet) {
      const provenanceFailures = validateLegalProvenance({
        ruleSetVersionId: pins.ruleSetVersionId,
        legalSourceVersionId: ruleSet.legalSourceVersionId,
        source: ruleSet.legalSourceVersion,
        requirements,
        rules,
        ruleChunks,
      });
      for (const failure of provenanceFailures) {
        add(failure.code, failure.reference);
      }
    }

    const snapshotPinsValid =
      snapshot !== null &&
      snapshot.id === pins.repositorySnapshotId &&
      snapshot.assessmentId === assessmentId &&
      snapshot.status === RepositorySnapshotStatus.READY &&
      snapshot.commitSha.toLowerCase() ===
        pins.repositoryCommit.toLowerCase() &&
      (snapshot.sourcePathPrefix === null ||
        repositorySourcePathPrefixSchema.safeParse(snapshot.sourcePathPrefix)
          .success);
    if (
      !snapshotPinsValid ||
      !scanJob ||
      scanJob.assessmentId !== assessmentId ||
      scanJob.snapshotId !== pins.repositorySnapshotId ||
      (scanJob.status !== RepositoryScanJobStatus.QUEUED &&
        scanJob.status !== RepositoryScanJobStatus.RUNNING &&
        scanJob.status !== RepositoryScanJobStatus.COMPLETED)
    ) {
      add(
        ASSESSMENT_COMPLETION_BLOCKER_CODES.REPOSITORY_SNAPSHOT_INVALID,
        pins.repositorySnapshotId,
      );
    }
    const repositories =
      snapshot && snapshotPinsValid
        ? await this.verifyRepositorySet(tx, {
            assessmentId,
            repositoryCount: assessmentCase.repositoryCount,
            storedDigest: assessmentCase.repositorySetDigest,
            primary: { ...pins, snapshot },
            add,
          })
        : null;
    // Why: Customer partial reports may be generated while HITL questions remain open or when refreshing an existing FINAL_REPORT artifact.
    // How: Only enforce open-request and existing-artifact prerequisites in strict Root finalization mode.
    // Invariant: Existing FINAL_REPORT uniqueness still prevents concurrent Root finalization races.
    if (!allowPartial) {
      for (const request of openRequests) {
        add(
          ASSESSMENT_COMPLETION_BLOCKER_CODES.OPEN_HUMAN_REQUEST,
          request.requestId,
        );
      }
      for (const artifact of artifacts) {
        add(
          ASSESSMENT_COMPLETION_BLOCKER_CODES.INVALID_ARTIFACT_PREREQUISITE,
          artifact.artifactId,
        );
      }
    }

    const coverageByRule = new Map(
      coverage.map((row) => [row.assessmentRuleId, row]),
    );
    const ruleIds = new Set(rules.map((rule) => rule.assessmentRuleId));
    // Keep this index local to one inspection. Only direct outgoing targets
    // of each linked requirement enter the decision's legal scope.
    const evidenceById = new Map(evidence.map((row) => [row.evidenceId, row]));
    const factsById = new Map(facts.map((row) => [row.factId, row]));
    const byRow = new Map(requirements.map((row) => [row.id, row]));
    const targets = new Map<string, string[]>();
    for (const { fromRuleId, toRuleId } of relations) {
      const target = toRuleId && byRow.get(toRuleId);
      if (target)
        targets.set(fromRuleId, [
          ...(targets.get(fromRuleId) ?? []),
          target.legalRequirementId,
        ]);
    }
    const validResolvedRuleIds = new Set<string>();
    for (const rule of rules) {
      const row = coverageByRule.get(rule.assessmentRuleId);
      if (!row) {
        if (!allowPartial) {
          add(
            ASSESSMENT_COMPLETION_BLOCKER_CODES.MISSING_RULE_COVERAGE,
            rule.assessmentRuleId,
          );
        }
        continue;
      }
      if (
        row.ruleSetVersionId !== pins.ruleSetVersionId ||
        row.assessmentRuleVersion !== rule.assessmentRuleVersion
      ) {
        if (!allowPartial) {
          add(
            ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION,
            rule.assessmentRuleId,
          );
        }
        continue;
      }
      if (row.resolutionState !== DECISION_RESOLUTION_STATES.RESOLVED) {
        if (!allowPartial) {
          add(
            row.resolutionState === DECISION_RESOLUTION_STATES.INVALIDATED
              ? ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION
              : ASSESSMENT_COMPLETION_BLOCKER_CODES.DECISION_UNRESOLVED,
            rule.assessmentRuleId,
          );
        }
        continue;
      }
      const accepted = decisions.filter(
        (item) =>
          item.assessmentRuleId === rule.assessmentRuleId &&
          item.state === ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
      );
      if (accepted.length !== 1 || !row.currentDecisionId) {
        if (!allowPartial) {
          add(
            ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION,
            rule.assessmentRuleId,
          );
        }
        continue;
      }
      const record = accepted[0];
      if (
        record.decisionId !== row.currentDecisionId ||
        record.decisionRevision !== row.decisionRevision ||
        record.scopeId !== ASSESSMENT_DECISION_SCOPE ||
        record.ruleSetVersionId !== pins.ruleSetVersionId ||
        record.assessmentRuleVersion !== rule.assessmentRuleVersion ||
        !pinnedRepositorySetMatches(record, {
          repositorySetDigest: assessmentCase.repositorySetDigest,
          repositoryCommit: pins.repositoryCommit,
          repositoryCount: assessmentCase.repositoryCount,
        }) ||
        record.caseRevision > assessmentCase.caseRevision
      ) {
        if (!allowPartial) {
          add(
            ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION,
            rule.assessmentRuleId,
          );
        }
        continue;
      }
      const parsed = ruleDecisionSchema.safeParse(record.decision);
      if (!parsed.success) {
        if (!allowPartial) {
          add(
            ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION,
            rule.assessmentRuleId,
          );
        }
        continue;
      }
      if (parsed.data.assessmentRuleId !== rule.assessmentRuleId) {
        if (!allowPartial) {
          add(
            ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION,
            rule.assessmentRuleId,
          );
        }
        continue;
      }
      const historicalDependencyGraphComplete =
        record.caseRevision < assessmentCase.caseRevision &&
        decisionDependencyGraphIsComplete(parsed.data, record);
      if (
        record.caseRevision < assessmentCase.caseRevision &&
        !historicalDependencyGraphComplete
      ) {
        if (!allowPartial) {
          add(
            ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION,
            rule.assessmentRuleId,
          );
        }
        continue;
      }
      if (!snapshot || !snapshotPinsValid || !repositories) continue;
      const context = await this.support.buildValidationContext(
        tx,
        {
          assessmentId,
          pins: {
            ...pins,
            assessmentId,
            repositoryId: snapshot.repositoryId,
            sourcePathPrefix: snapshot.sourcePathPrefix,
            caseRevision: assessmentCase.caseRevision,
            repositorySetDigest: computeRepositorySetDigest(repositories),
            repositories,
            repositorySetRecorded: assessmentCase.repositoryCount > 0,
          },
          decision: parsed.data,
        },
        {
          rule: {
            ...rule,
            legalRequirementLinks: rule.legalRequirementLinks.flatMap(
              (link) => {
                const legalRequirement = byRow.get(link.legalRequirementRowId);
                return legalRequirement ? [{ legalRequirement }] : [];
              },
            ),
          },
          targets,
          factsById,
          evidenceById,
        },
      );
      const failures = validateRuleDecision(parsed.data, {
        ...context,
        allowHistoricalCaseRevision: historicalDependencyGraphComplete,
      });
      if (failures.length > 0) {
        if (!allowPartial) {
          for (const failure of failures) {
            const code =
              failure.code ===
                DECISION_VALIDATION_FAILURE_CODES.UNKNOWN_EVIDENCE_REFERENCE ||
              failure.code ===
                DECISION_VALIDATION_FAILURE_CODES.EVIDENCE_NOT_ACCEPTED ||
              failure.code ===
                DECISION_VALIDATION_FAILURE_CODES.EVIDENCE_PIN_MISMATCH ||
              failure.code ===
                DECISION_VALIDATION_FAILURE_CODES.SEARCH_COVERAGE_INCOMPLETE ||
              failure.code ===
                DECISION_VALIDATION_FAILURE_CODES.FACT_EVIDENCE_MISSING
                ? ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_EVIDENCE
                : failure.code ===
                      DECISION_VALIDATION_FAILURE_CODES.UNKNOWN_FACT_REFERENCE ||
                    failure.code ===
                      DECISION_VALIDATION_FAILURE_CODES.FACT_NOT_ACCEPTED ||
                    failure.code ===
                      DECISION_VALIDATION_FAILURE_CODES.FACT_REVISION_MISMATCH
                  ? ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_FACT
                  : ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION;
            add(code, failure.ref);
          }
        }
        continue;
      }
      validResolvedRuleIds.add(rule.assessmentRuleId);
    }
    for (const row of coverage) {
      if (!ruleIds.has(row.assessmentRuleId)) {
        add(
          ASSESSMENT_COMPLETION_BLOCKER_CODES.EXTRA_RULE_COVERAGE,
          row.assessmentRuleId,
        );
      }
    }
    for (const row of decisions) {
      if (!ruleIds.has(row.assessmentRuleId)) {
        add(
          ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION,
          row.assessmentRuleId,
        );
      }
    }

    const resolvedDecisions = rules.flatMap((rule) => {
      if (!validResolvedRuleIds.has(rule.assessmentRuleId)) {
        return [];
      }
      const row = coverageByRule.get(rule.assessmentRuleId);
      const record = decisions.find(
        (item) => item.decisionId === row?.currentDecisionId,
      );
      if (!record) return [];
      const decision = ruleDecisionSchema.safeParse(record.decision);
      return decision?.success &&
        row?.resolutionState === DECISION_RESOLUTION_STATES.RESOLVED
        ? [
            {
              decisionId: record.decisionId,
              decisionRevision: record.decisionRevision,
              decision: decision.data,
              ...(record.caseRevision < assessmentCase.caseRevision &&
              decisionDependencyGraphIsComplete(decision.data, record)
                ? {
                    dependencyValidation: {
                      caseRevision: assessmentCase.caseRevision,
                      dependencyGraphComplete: true as const,
                      evidenceDependencies: record.evidenceDependencies,
                      factDependencies: record.factDependencies,
                    },
                  }
                : {}),
            },
          ]
        : [];
    });
    // Require at least one valid resolved decision before allowing partial report assembly.
    if (allowPartial && resolvedDecisions.length === 0) {
      add(
        ASSESSMENT_COMPLETION_BLOCKER_CODES.DECISION_UNRESOLVED,
        assessmentId,
      );
    }

    const factSnapshots = facts
      .filter((fact) => fact.state === ASSESSMENT_RECORD_STATES.ACCEPTED)
      .map((fact) => ({
        factId: fact.factId,
        caseRevision: fact.caseRevision,
        kind: fact.kind,
        authority: fact.authority,
        statement: fact.statement,
        evidenceIds: fact.evidenceLinks.map((link) => link.evidenceId).sort(),
      }));
    const referencedEvidenceIds = new Set<string>();
    const referencedFactIds = new Set<string>();
    for (const { decision } of resolvedDecisions) {
      for (const reference of ruleDecisionReferences(decision)) {
        if (
          reference.type === RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE
        ) {
          referencedEvidenceIds.add(reference.evidenceId);
        } else {
          referencedFactIds.add(reference.factId);
        }
      }
    }
    if (!ruleSet?.legalSourceVersion) {
      add(
        ASSESSMENT_COMPLETION_BLOCKER_CODES.LEGAL_SOURCE_PIN_MISMATCH,
        pins.ruleSetVersionId,
      );
      return this.result(assessment.lifecycleState, blockers, null);
    }
    // The risk phase reuses the same transitive fact evidence that report assembly includes.
    for (const fact of factSnapshots) {
      if (referencedFactIds.has(fact.factId)) {
        for (const evidenceId of fact.evidenceIds)
          referencedEvidenceIds.add(evidenceId);
      }
    }
    const finalizationSnapshot: AssessmentFinalizationSnapshot = {
      riskAssessmentPhase: assessmentCase.riskAssessmentPhase ?? null,
      caseRevision: assessmentCase.caseRevision,
      pins: {
        ...pins,
        ...(repositories
          ? {
              repositories,
              repositorySetDigest: computeRepositorySetDigest(repositories),
            }
          : {}),
      },
      legalProvenance: {
        source: {
          id: ruleSet.legalSourceVersion.id,
          version: ruleSet.legalSourceVersion.version,
          status: ruleSet.legalSourceVersion.status,
        },
        requirements: requirements.map((requirement) => ({
          id: requirement.id,
          legalRequirementId: requirement.legalRequirementId,
          coverageState: requirement.coverageState,
          provenance: requirement.provenance.map((ref) => ({
            legalSourceVersionId: ref.legalSourceVersionId,
            chunkId: ref.chunkId,
            documentId: ref.documentId,
            locator: ref.locator,
            contentSha256: ref.contentSha256,
          })),
        })),
        rules: rules.map((rule) => ({
          assessmentRuleId: rule.assessmentRuleId,
          legalRequirementRowIds: rule.legalRequirementLinks.map(
            (link) => link.legalRequirementRowId,
          ),
        })),
      },
      decisions: resolvedDecisions,
      evidence: [...referencedEvidenceIds].sort().flatMap((evidenceId) => {
        const record = evidenceById.get(evidenceId);
        return record?.state === ASSESSMENT_RECORD_STATES.ACCEPTED
          ? [
              {
                evidenceId,
                type: record.type,
                contentSha256: record.contentSha256,
                repositoryCommit: record.repositoryCommit,
                source: citedRange(record.payload),
              },
            ]
          : [];
      }),
      facts: factSnapshots.filter((fact) => referencedFactIds.has(fact.factId)),
    };
    return this.result(
      assessment.lifecycleState,
      blockers,
      blockers.length === 0 ? finalizationSnapshot : null,
    );
  }

  /**
   * Business purpose: Confirm that every repository the assessment is pinned to is still a usable,
   * immutable source before any conclusion is allowed to complete.
   * Business rules:
   * - The recorded set must agree with the case's primary pin, count and stored digest.
   * - Every additional repository needs a READY snapshot owned by this assessment and a scan job on that
   *   snapshot that is queued, running or completed; the primary pin is checked by the caller.
   * Execution flow:
   * 1. Resolve the verified repository set for the case.
   * 2. Load the snapshots and scan jobs of the additional pins and check each one.
   * Failure cases:
   * - An inconsistent set or an unusable additional pin adds a REPOSITORY_SNAPSHOT_INVALID blocker naming
   *   the offending snapshot; the set is then reported unusable (null) so decisions are not evaluated.
   * Side effects:
   * - Read-only queries; blockers are appended through the supplied collector.
   */
  private async verifyRepositorySet(
    tx: Prisma.TransactionClient,
    input: {
      assessmentId: string;
      repositoryCount: number;
      storedDigest: string | null;
      primary: Parameters<
        AssessmentCaseSupport["loadRepositorySet"]
      >[1]["primary"] & {
        repositorySnapshotId: string;
      };
      add: (
        code: AssessmentCompletionBlocker["code"],
        reference: string,
      ) => void;
    },
  ): Promise<PinnedRepository[] | null> {
    /**
     * Business purpose: Report an unusable pinned repository as a completion blocker.
     * Business rules:
     * - Any unusable pin blocks finalization and makes the whole repository set unusable for evaluation.
     * Execution flow:
     * 1. Add a REPOSITORY_SNAPSHOT_INVALID blocker naming the offending snapshot.
     * 2. Return null so callers skip decision evaluation.
     * Failure cases:
     * - None; this records the failure.
     * Side effects:
     * - Appends one blocker through the supplied collector; no persistence.
     */
    const invalid = (reference: string) => {
      input.add(
        ASSESSMENT_COMPLETION_BLOCKER_CODES.REPOSITORY_SNAPSHOT_INVALID,
        reference,
      );
      return null;
    };
    let repositories: PinnedRepository[];
    try {
      ({ repositories } = await this.support.loadRepositorySet(tx, {
        assessmentId: input.assessmentId,
        correlationId: input.assessmentId,
        repositoryCount: input.repositoryCount,
        storedDigest: input.storedDigest,
        primary: input.primary,
      }));
    } catch (error) {
      // Only a rejected set (PINS_NOT_READY) is a blocker; programming errors must surface.
      if (!(error instanceof HttpException)) throw error;
      return invalid(input.primary.repositorySnapshotId);
    }
    const additional = repositories.slice(1);
    if (additional.length === 0) return repositories;
    const [snapshots, scanJobs] = await Promise.all([
      tx.repositorySnapshot.findMany({
        where: {
          id: { in: additional.map((pin) => pin.repositorySnapshotId) },
        },
        select: { id: true, assessmentId: true, status: true },
      }),
      tx.repositoryScanJob.findMany({
        where: { id: { in: additional.map((pin) => pin.repositoryScanJobId) } },
        select: {
          id: true,
          assessmentId: true,
          snapshotId: true,
          status: true,
        },
      }),
    ]);
    let usable = true;
    for (const pin of additional) {
      const snapshot = snapshots.find(
        (row) => row.id === pin.repositorySnapshotId,
      );
      const scanJob = scanJobs.find(
        (row) => row.id === pin.repositoryScanJobId,
      );
      if (
        !snapshot ||
        snapshot.assessmentId !== input.assessmentId ||
        snapshot.status !== RepositorySnapshotStatus.READY ||
        !scanJob ||
        scanJob.assessmentId !== input.assessmentId ||
        scanJob.snapshotId !== pin.repositorySnapshotId ||
        (scanJob.status !== RepositoryScanJobStatus.QUEUED &&
          scanJob.status !== RepositoryScanJobStatus.RUNNING &&
          scanJob.status !== RepositoryScanJobStatus.COMPLETED)
      ) {
        invalid(pin.repositorySnapshotId);
        usable = false;
      }
    }
    return usable ? repositories : null;
  }

  private result(
    lifecycleState: string,
    blockers: AssessmentCompletionBlocker[],
    snapshot: AssessmentFinalizationSnapshot | null,
  ): AssessmentCompletionInspection {
    const unique = new Map(
      blockers.map((blocker) => [
        `${blocker.code}:${blocker.reference ?? ""}`,
        blocker,
      ]),
    );
    return {
      lifecycleState,
      blockers: [...unique.values()].sort(
        (left, right) =>
          left.code.localeCompare(right.code) ||
          (left.reference ?? "").localeCompare(right.reference ?? ""),
      ),
      snapshot,
    };
  }
}
