import {
  DECISION_RESOLUTION_STATES,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES,
  ASSESSMENT_EVIDENCE_TYPES,
  DECISION_EXECUTION_METHODS,
  DECISION_REUSE_FAILURE_CODES as FAILURE,
  DECISION_REUSE_OUTCOMES,
  DECISION_SOURCES,
  LEGAL_DEPENDENCY_COMPLETENESS,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_RULE_ACTIONS,
  REASSESSMENT_STATUSES,
  reassessmentPlanPayloadSchema,
  repositoryDocumentEvidencePayloadSchema,
  type DecisionReuseFailureCode,
  type LegalDependencyManifest,
  type ReassessmentPlanPayload,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { LegalDependencyManifestService } from "../../../compliance-rule-set/application/services/legal-dependency-manifest.service.js";
import { evaluateRuleDecisionGate } from "../../domain/autonomous-decision-gate.js";
import {
  validateDecisionReuse,
  rebindDecision,
  type ReuseCandidate,
  type ReuseRepository,
} from "../../domain/decision-reuse.js";
import {
  canonicalJson,
  deterministicUuid,
  sha256Hex,
} from "../../domain/domain-ids.js";
import { projectReassessmentLaw } from "../../domain/reassessment-planner.js";
import {
  AssessmentCaseSupport,
  type PinnedCase,
} from "../../infrastructure/persistence/assessment-case-support.service.js";
import {
  DECISION_REUSE_AUDIT_ACTOR,
  RuleDecisionRecorder,
} from "../commands/submit-rule-decision/rule-decision-recorder.js";
import { AssessmentEventAppender } from "./assessment-event-appender.service.js";
import { loadDecisionLegalManifests } from "./reassessment-legal-impact.service.js";
import { reassessmentLegalProjectionChanged } from "./reassessment-legal-problems.js";

type PlanEntry = NonNullable<
  ReassessmentPlanPayload["legalImpact"]
>["rulePlan"][number];
type ReuseEntry = Pick<
  PlanEntry,
  "assessmentRuleId" | "action" | "baseDecisionId" | "targetDependencyDigest"
>;
interface BaseSelection {
  baseAssessmentId: string;
  ownerId: string;
  rulePlan: readonly ReuseEntry[];
  repositories: readonly ReuseRepository[];
}
interface SeedInput {
  reassessmentId: string;
  ownerId: string;
  correlationId: string;
}
interface SeedRule extends SeedInput {
  targetAssessmentId: string;
  source: BaseSelection;
  entry: ReuseEntry;
  target: LegalDependencyManifest;
  repositories: ReassessmentPlanPayload["repositories"];
}
type HistoricDecision = NonNullable<
  Awaited<ReturnType<typeof readCurrentDecisions>>[number]["currentDecision"]
>;

interface SeedRejection {
  failure: DecisionReuseFailureCode;
  checks?: Prisma.InputJsonObject[];
  baseDigest?: string;
}
class ReuseRejected extends Error {
  constructor(readonly rejection: SeedRejection) {
    super(rejection.failure);
  }
}

@Injectable()
export class ReassessmentDecisionReuseService {
  private readonly logger = new Logger(ReassessmentDecisionReuseService.name);
  private readonly recorder: RuleDecisionRecorder;

  constructor(
    private readonly prisma: PrismaService,
    private readonly support: AssessmentCaseSupport,
    events: AssessmentEventAppender,
    private readonly audit: AuditWriterService,
    private readonly manifests: LegalDependencyManifestService,
  ) {
    this.recorder = new RuleDecisionRecorder(support, events, audit);
  }

  /**
   * Business purpose: Estimate how many of the owner's planned revalidation rules could avoid investigation.
   * Business rules:
   * - Only REVALIDATE rules with a current decision, historical legal proof and unchanged repository support count.
   * Execution flow:
   * 1. Load the owner-scoped current decisions and their audit-time manifests in batches.
   * 2. Count those whose dependency preconditions pass against the preview's target digests.
   * Failure cases:
   * - An absent or superseded decision contributes zero. Gate and rebinding are deferred to seeding.
   * Side effects:
   * - Read-only database queries and no evidence cloning.
   */
  async estimate(
    db: Prisma.TransactionClient,
    input: BaseSelection,
  ): Promise<number> {
    const rulePlan = input.rulePlan.filter(
      (entry) =>
        entry.action === REASSESSMENT_RULE_ACTIONS.REVALIDATE &&
        entry.baseDecisionId &&
        entry.targetDependencyDigest,
    );
    if (!rulePlan.length) return 0;
    const decisions = await readCurrentDecisions(db, { ...input, rulePlan });
    const current = decisions.flatMap(({ currentDecision }) =>
      currentDecision ? [currentDecision] : [],
    );
    const decisionById = new Map(
      current.map((decision) => [decision.decisionId, decision]),
    );
    const manifests = await loadDecisionLegalManifests(db, {
      assessmentId: input.baseAssessmentId,
      ownerId: input.ownerId,
      decisions: current,
    });
    return rulePlan.reduce((count, entry) => {
      const decision =
        entry.baseDecisionId && decisionById.get(entry.baseDecisionId);
      if (!decision || !entry.targetDependencyDigest) return count;
      const eligible = validateDecisionReuse(
        toCandidate(
          decision,
          manifests.get(decision.decisionId) ?? null,
          {
            assessmentRuleId: entry.assessmentRuleId,
            completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
            dependencyDigest: entry.targetDependencyDigest,
          },
          entry.targetDependencyDigest,
          input.repositories,
        ),
      );
      return eligible.ok ? count + 1 : count;
    }, 0);
  }

  /**
   * Business purpose: Pre-seed verified decisions for an incremental reassessment before the first audit starts.
   * Business rules:
   * - Both assessments belong to the owner. The same legal projection must still be current and only selected REVALIDATE entries are eligible.
   * Execution flow:
   * 1. Load the prepared lineage and validate the legal projection at the plan's pinned evaluation time.
   * 2. Seed each eligible rule under its own case transaction and persist rejection receipts for unsuccessful attempts.
   * Failure cases:
   * - Legal drift rejects with 409. A rule-specific validation or write failure falls through to Root.
   * Side effects:
   * - Writes target decisions, related evidence and audit metadata, and reuse receipts. Existing receipts are replay fences.
   */
  async seed(input: SeedInput): Promise<void> {
    const lineage = await this.prisma.assessmentReassessment.findFirst({
      where: {
        id: input.reassessmentId,
        baseAssessment: { ownerId: input.ownerId },
        // The audit may already have committed while confirm was waiting to update lineage.
        targetAssessment: {
          ownerId: input.ownerId,
          domainCase: { auditRequestRevision: 0 },
        },
        status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
        executionMode: REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
      },
      select: {
        baseAssessmentId: true,
        targetAssessmentId: true,
        targetRuleSetVersionId: true,
        plan: { select: { payload: true } },
      },
    });
    if (!lineage?.targetAssessmentId) return;
    const payload = reassessmentPlanPayloadSchema.parse(lineage.plan.payload);
    const impact = payload.legalImpact;
    const date = new Date(`${payload.legalEvaluationDate}T00:00:00.000Z`);
    // Hold the source's shared review lock while reading the entire projection. Audit admission
    // checks again before dispatch so changes between the isolated seed transactions cannot run.
    const target = await this.prisma.$transaction((tx) =>
      this.manifests.build(tx, {
        ruleSetVersionId: lineage.targetRuleSetVersionId,
        evaluatedAt: date,
        lockLegalProjection: true,
      }),
    );
    if (
      !impact ||
      projectReassessmentLaw(date, target) !== impact.legalProjectionDigest
    ) {
      throw reassessmentLegalProjectionChanged(input.correlationId);
    }
    const selected = new Set(
      payload.selectedRules.map(({ assessmentRuleId }) => assessmentRuleId),
    );
    for (const entry of impact.rulePlan) {
      if (
        entry.action !== REASSESSMENT_RULE_ACTIONS.REVALIDATE ||
        !selected.has(entry.assessmentRuleId)
      )
        continue;
      const manifest = target.get(entry.assessmentRuleId);
      if (
        !manifest ||
        manifest.dependencyDigest !== entry.targetDependencyDigest
      ) {
        throw reassessmentLegalProjectionChanged(input.correlationId);
      }
      const attempt: SeedRule = {
        ...input,
        entry,
        target: manifest,
        targetAssessmentId: lineage.targetAssessmentId,
        source: {
          baseAssessmentId: lineage.baseAssessmentId,
          ownerId: input.ownerId,
          rulePlan: [entry],
          repositories: payload.repositories,
        },
        repositories: payload.repositories,
      };
      try {
        await this.prisma.$transaction((tx) => this.seedRuleInTx(tx, attempt));
      } catch (error: unknown) {
        const rejection =
          error instanceof ReuseRejected
            ? error.rejection
            : { failure: FAILURE.REUSE_PERSISTENCE_FAILED };
        if (!(error instanceof ReuseRejected)) {
          this.logger.warn(
            `Decision reuse fell back to Root for ${input.reassessmentId} / ${entry.assessmentRuleId}`,
          );
        }
        // The first transaction has rolled back. Create a rejection only if a concurrent seed has not won.
        await this.prisma.$transaction(async (tx) => {
          if (await lockPendingAttempt(tx, attempt)) {
            await tx.assessmentDecisionReuseReceipt.create({
              data: {
                ...receiptIdentity(attempt, rejection.baseDigest),
                outcome: DECISION_REUSE_OUTCOMES.REJECTED,
                failureCodes: [rejection.failure],
                checks: rejection.checks ?? [],
              },
            });
          }
        });
      }
    }
  }

  /**
   * Business purpose: Give the target case an accepted, traceable decision only after server revalidation succeeds.
   * Business rules:
   * - The new case still owns the pinned repository set and has untouched rule coverage.
   * Execution flow:
   * 1. Lock and verify the target attempt, then check the base decision's current coverage and recorded manifest.
   * 2. Build the target evidence mapping, rebind the result to target pins and run its decision gate.
   * 3. Resolve coverage with the shared recorder and append the accepted receipt and reuse audit.
   * Failure cases:
   * - Missing authority, references or gate acceptance leaves no partial decision or evidence.
   * Side effects:
   * - Writes only to the target case and its reassessment lineage in the per-rule transaction.
   */
  private async seedRuleInTx(
    tx: Prisma.TransactionClient,
    input: SeedRule,
  ): Promise<void> {
    if (!(await lockPendingAttempt(tx, input))) return;
    const {
      entry,
      target,
      source,
      targetAssessmentId: assessmentId,
      correlationId,
    } = input;
    const [row] = await readCurrentDecisions(tx, source);
    const base = row?.currentDecision;
    if (!base || base.decisionId !== entry.baseDecisionId) {
      throw new ReuseRejected({ failure: FAILURE.BASE_DECISION_NOT_ACCEPTED });
    }
    const manifests = await loadDecisionLegalManifests(tx, {
      assessmentId: source.baseAssessmentId,
      ownerId: input.ownerId,
      decisions: [base],
    });
    const baseManifest = manifests.get(base.decisionId) ?? null;
    const check = validateDecisionReuse(
      toCandidate(
        base,
        baseManifest,
        target,
        entry.targetDependencyDigest ?? "",
        source.repositories,
      ),
    );
    const baseDigest = baseManifest?.dependencyDigest;
    const checks: Prisma.InputJsonObject[] = check.checks.map((record) => ({
      ...record,
    }));
    if (!check.ok) {
      await tx.assessmentDecisionReuseReceipt.create({
        data: {
          ...receiptIdentity(input, baseDigest),
          outcome: DECISION_REUSE_OUTCOMES.REJECTED,
          failureCodes: check.failures,
          checks,
        },
      });
      return;
    }

    await this.support.lockCase(tx, assessmentId);
    const pins = await this.support.loadPins(
      tx,
      assessmentId,
      correlationId,
      true,
    );
    // The confirmed plan is the membership authority before the first audit exists.
    // The Root-facing requireCoverage guard requires an audit item in selected mode.
    const coverage = await tx.assessmentDecisionCoverage.findFirst({
      where: {
        assessmentId,
        assessmentRuleId: entry.assessmentRuleId,
        ruleSetVersionId: pins.ruleSetVersionId,
        assessmentCase: {
          auditRequestRevision: 0,
          assessment: { ownerId: input.ownerId },
        },
      },
    });
    if (
      !coverage ||
      coverage.currentDecisionId ||
      coverage.decisionRevision !== 0 ||
      coverage.resolutionState !== DECISION_RESOLUTION_STATES.PENDING
    ) {
      throw new ReuseRejected({
        failure: FAILURE.GATE_REJECTED,
        checks,
        baseDigest,
      });
    }
    const decision = ruleDecisionSchema.parse(base.decision);
    // Only the gate context's rule metadata is needed before cloning. Rebuild the full context after cloning.
    const rule = (
      await this.support.buildValidationContext(tx, {
        assessmentId,
        pins,
        decision,
      })
    ).rule;
    if (!rule)
      throw new ReuseRejected({
        failure: FAILURE.REBIND_REFERENCE_MISSING,
        checks,
        baseDigest,
      });
    const evidenceMap = await cloneEvidence(
      tx,
      input,
      pins,
      base,
      checks,
      baseDigest,
    );
    const rebound = rebindDecision(decision, {
      ruleSetVersionId: pins.ruleSetVersionId,
      repositorySnapshotId: pins.repositorySnapshotId,
      repositoryCommit: pins.repositoryCommit,
      caseRevision: pins.caseRevision,
      assessmentRuleVersion: rule.assessmentRuleVersion,
      evidenceIdMap: evidenceMap,
      legalContextIds: rule.legalContextIds,
    });
    if (!rebound.ok)
      throw new ReuseRejected({ failure: rebound.failure, checks, baseDigest });
    const current = await this.support.buildValidationContext(tx, {
      assessmentId,
      pins,
      decision: rebound.decision,
    });
    const gate = evaluateRuleDecisionGate(rebound.decision, current);
    if (!gate.accepted) {
      throw new ReuseRejected({
        failure: FAILURE.GATE_REJECTED,
        baseDigest,
        checks: [
          ...checks,
          {
            gateFailures: [
              ...gate.validationFailures.map(
                ({ code, ref }) => `${code}:${ref}`,
              ),
              ...gate.semanticFailures,
              ...gate.sufficiency.failedCriteria.map(
                (criterion) => `SUFFICIENCY_${criterion}`,
              ),
            ],
          },
        ],
      });
    }
    const receiptId = deterministicUuid(
      `reuse-receipt:${input.reassessmentId}:${entry.assessmentRuleId}`,
    );
    const { decisionId } = await this.recorder.recordAcceptedInTx(tx, {
      assessmentId,
      correlationId,
      auditRequestId: null,
      pins,
      decision: rebound.decision,
      requestDigest: sha256Hex(canonicalJson(rebound.decision)),
      idempotencyKey: `reuse:${input.reassessmentId}:${entry.assessmentRuleId}`,
      expectedDecisionRevision: 0,
      coverageState: coverage.resolutionState,
      gateResult: {
        ...gate,
        traceRecord: {
          ...gate.traceRecord,
          decisionSource: DECISION_SOURCES.SERVER_VERIFIED,
        },
      },
      provenance: {
        derivedFromDecisionId: base.decisionId,
        executionMethod: DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
        validationReceiptId: receiptId,
      },
    });
    await tx.assessmentDecisionReuseReceipt.create({
      data: {
        ...receiptIdentity(input, baseDigest),
        receiptId,
        targetDecisionId: decisionId,
        outcome: DECISION_REUSE_OUTCOMES.ACCEPTED,
        checks,
      },
    });
    await this.audit.writeInTx(
      {
        eventType: ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.RULE_DECISION_REUSED,
        actorId: DECISION_REUSE_AUDIT_ACTOR.id,
        actor: DECISION_REUSE_AUDIT_ACTOR,
        assessmentId,
        correlationId,
        resourceType: AUDIT_RESOURCE_TYPES.assessment,
        resourceId: assessmentId,
        decision: AUDIT_DECISIONS.allow,
        redactionStatus: AUDIT_REDACTION_STATUSES.none,
        payload: {
          decisionId,
          reassessmentId: input.reassessmentId,
          derivedFromDecisionId: base.decisionId,
          receiptId,
        },
      },
      tx,
    );
  }
}

/**
 * Business purpose: Read the exact historical decisions still current for the owner's source assessment.
 * Business rules:
 * - Coverage must be resolved and pinned to the same case and decision ids recorded in preview.
 * Execution flow:
 * 1. Load owner-scoped coverage, its current decision and the decision's persisted dependencies.
 * Failure cases:
 * - Missing or no-longer-current decisions cannot seed a reassessment.
 * Side effects:
 * - Read-only query.
 */
function readCurrentDecisions(
  db: Prisma.TransactionClient,
  input: BaseSelection,
) {
  return db.assessmentDecisionCoverage.findMany({
    where: {
      assessmentId: input.baseAssessmentId,
      assessmentCase: { assessment: { ownerId: input.ownerId } },
      resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
      OR: input.rulePlan.map((entry) => ({
        assessmentRuleId: entry.assessmentRuleId,
        currentDecisionId: entry.baseDecisionId,
      })),
    },
    select: {
      currentDecision: {
        include: {
          evidenceDependencies: { include: { evidence: true } },
          factDependencies: { select: { factId: true } },
        },
      },
    },
  });
}

/**
 * Business purpose: Serialize retries and keep reuse limited to the owner's prepared target.
 * Business rules:
 * - A seed may proceed only while the target still owns a READY_FOR_AUDIT lineage without a receipt.
 * Execution flow:
 * 1. Lock the target Assessment row scoped to owner, then inspect the lineage and receipt.
 * Failure cases:
 * - Return false for completed, missing, or foreign attempts.
 * Side effects:
 * - Takes a transaction-local row lock and performs read-only queries.
 */
async function lockPendingAttempt(
  tx: Prisma.TransactionClient,
  input: SeedRule,
): Promise<boolean> {
  const locked = await tx.$queryRaw<Array<{ owned: number }>>(
    Prisma.sql`SELECT 1 AS owned FROM "Assessment" WHERE "id" = ${input.targetAssessmentId} AND "ownerId" = ${input.ownerId} FOR UPDATE`,
  );
  if (!locked.length) return false;
  const lineage = await tx.assessmentReassessment.findFirst({
    where: {
      id: input.reassessmentId,
      targetAssessmentId: input.targetAssessmentId,
      status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
      targetAssessment: {
        ownerId: input.ownerId,
        domainCase: { auditRequestRevision: 0 },
      },
    },
    select: { id: true },
  });
  if (!lineage) return false;
  const receipt = await tx.assessmentDecisionReuseReceipt.findUnique({
    where: {
      reassessmentId_assessmentRuleId: {
        reassessmentId: input.reassessmentId,
        assessmentRuleId: input.entry.assessmentRuleId,
      },
    },
    select: { receiptId: true },
  });
  return !receipt;
}

/**
 * Business purpose: Bind portable historical evidence to the target case's verified repository pins.
 * Business rules:
 * - Evidence retains its content identity and immutable commit. A document snapshot locator follows its verified source pin.
 * Execution flow:
 * 1. Resolve each historical evidence pin against both plan and target, including legacy single-pin evidence.
 * 2. Clone the evidence using a stable target id, then verify a previous clone still has the same authority.
 * Failure cases:
 * - An absent or inconsistent pin, document locator or conflicting clone rejects the attempt.
 * Side effects:
 * - Creates target evidence inside the current rule transaction. Existing matching evidence is left intact.
 */
async function cloneEvidence(
  tx: Prisma.TransactionClient,
  input: SeedRule,
  pins: PinnedCase,
  base: HistoricDecision,
  checks: Prisma.InputJsonObject[],
  baseDigest: string | undefined,
): Promise<Map<string, string>> {
  const evidenceMap = new Map<string, string>();
  const rejected = {
    failure: FAILURE.EVIDENCE_PIN_UNCHANGED_REQUIRED,
    checks,
    baseDigest,
  };
  for (const { evidence } of base.evidenceDependencies) {
    const key =
      evidence.repositoryKey ??
      (pins.repositories.length === 1
        ? pins.repositories[0].repositoryKey
        : null);
    const pin = pins.repositories.find((repo) => repo.repositoryKey === key);
    const planned = input.repositories.find(
      (repo) => repo.repositoryKey === key,
    );
    if (
      !pin ||
      !planned ||
      pin.repositoryCommit !== evidence.repositoryCommit ||
      !pins.repositorySetRecorded
    ) {
      throw new ReuseRejected(rejected);
    }
    let payload = evidence.payload;
    if (evidence.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT) {
      const parsed = repositoryDocumentEvidencePayloadSchema.safeParse(payload);
      if (
        !parsed.success ||
        parsed.data.snapshotId !== planned.baseRepositorySnapshotId
      )
        throw new ReuseRejected(rejected);
      payload = { ...parsed.data, snapshotId: pin.repositorySnapshotId };
    }
    const evidenceId = deterministicUuid(
      `${input.targetAssessmentId}:${evidence.evidenceId}`,
    );
    const clone = await tx.assessmentEvidence.upsert({
      where: {
        evidenceId_assessmentId: {
          evidenceId,
          assessmentId: input.targetAssessmentId,
        },
      },
      update: {},
      create: {
        evidenceId,
        assessmentId: input.targetAssessmentId,
        state: evidence.state,
        type: evidence.type,
        repositoryCommit: pin.repositoryCommit,
        repositoryKey: pin.repositoryKey,
        contentSha256: evidence.contentSha256,
        payload: payload === null ? Prisma.JsonNull : payload,
      },
    });
    if (
      clone.state !== evidence.state ||
      clone.type !== evidence.type ||
      clone.repositoryKey !== pin.repositoryKey ||
      clone.repositoryCommit !== pin.repositoryCommit ||
      clone.contentSha256 !== evidence.contentSha256 ||
      canonicalJson(clone.payload) !== canonicalJson(payload)
    ) {
      throw new ReuseRejected(rejected);
    }
    evidenceMap.set(evidence.evidenceId, evidenceId);
  }
  return evidenceMap;
}

/**
 * Business purpose: Supply the same historical validation inputs to preview and execution.
 * Business rules:
 * - The evidence and fact ledger linked to the current decision is the complete dependency inventory.
 * Execution flow:
 * 1. Extract exact dependency ids and combine them with the pinned manifests and repository checks.
 * Failure cases:
 * - The caller's validator rejects incomplete proof.
 * Side effects:
 * - Pure conversion of loaded records.
 */
function toCandidate(
  base: HistoricDecision,
  baseManifest: LegalDependencyManifest | null,
  targetManifest: ReuseCandidate["targetManifest"],
  planDependencyDigest: string,
  repositories: readonly ReuseRepository[],
): ReuseCandidate {
  return {
    baseDecision: {
      ...base,
      evidenceDependencyIds: base.evidenceDependencies.map(
        ({ evidenceId }) => evidenceId,
      ),
      factDependencyIds: base.factDependencies.map(({ factId }) => factId),
    },
    baseManifest,
    targetManifest,
    planDependencyDigest,
    repositories,
    baseEvidence: base.evidenceDependencies.map(({ evidence }) => evidence),
  };
}

/**
 * Business purpose: Identify the same attempted reuse in accepted, rejected and replayed receipts.
 * Business rules:
 * - Null base digest means the historical legal proof was unavailable.
 * Execution flow:
 * 1. Copy the frozen rule and decision ids and dependency digests from the attempt.
 * Failure cases:
 * - The caller's eligibility and uniqueness checks govern whether a receipt can be written.
 * Side effects:
 * - Pure construction of receipt data.
 */
function receiptIdentity(input: SeedRule, baseDigest?: string) {
  return {
    reassessmentId: input.reassessmentId,
    targetAssessmentId: input.targetAssessmentId,
    assessmentRuleId: input.entry.assessmentRuleId,
    baseDecisionId: input.entry.baseDecisionId,
    baseDependencyDigest: baseDigest ?? null,
    targetDependencyDigest: input.target.dependencyDigest,
  };
}
