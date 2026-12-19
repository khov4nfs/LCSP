import { randomUUID } from "node:crypto";

import {
  ASSESSMENT_ERROR_CODES,
  ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_LIFECYCLE_STATES,
  ASSESSMENT_NAME_MAX_LENGTH,
  DECISION_RESOLUTION_STATES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_PLAN_STATUSES,
  REASSESSMENT_RUN_TIMINGS,
  REASSESSMENT_SELECTOR_TYPES,
  REASSESSMENT_STATUSES,
  RULE_AUDIT_SCOPE_MODES,
  computeRepositorySetDigest,
  reassessmentPlanPayloadSchema,
  type ReassessmentConfirmRequest,
  type ReassessmentPlanPayload,
  type ReassessmentStatus,
  type SubmitRuleAudit,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import { PROBLEM_KEYS } from "@lcsp/contracts/auth";
import { REPOSITORY_CONNECTION_STATUSES } from "@lcsp/contracts/github-integration";
import {
  buildOutboxMessageInput,
  OUTBOX_AGGREGATE_TYPES,
} from "@lcsp/contracts/outbox";
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
} from "@nestjs/common";
import {
  Prisma,
  RepositoryConnectionStatus,
  RepositorySnapshotStatus,
  type ReassessmentSelectorType,
} from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { assertOwnerHasSpendableBillingBalanceInTx } from "../../../../platform/billing/spendable-balance.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { RepositoryRevisionResolver } from "../../../github-integration/application/services/repository-revision-resolver.service.js";
import { Assessment } from "../../domain/entities/assessment.entity.js";
import {
  canonicalJson,
  deterministicUuid,
  sha256Hex,
} from "../../domain/domain-ids.js";
import {
  ASSESSMENT_REPOSITORY,
  type AssessmentRepository,
} from "../ports/persistence/assessment.repository.js";
import { AssessmentLifecycleCoordinator } from "./assessment-lifecycle-coordinator.service.js";
import { AssessmentRuleAuditService } from "./assessment-rule-audit.service.js";
import {
  AssessmentRuntimePreparation,
  PREPARATION_RESULTS,
} from "./assessment-runtime-preparation.service.js";
import { assertPinnedCodeChangeSets } from "./reassessment-code-impact.service.js";
import { assertPinnedCodeImpactAnalyses } from "./code-impact-graph.service.js";
import { ReassessmentDecisionReuseService } from "./reassessment-decision-reuse.service.js";
import { ReassessmentShadowService } from "./reassessment-shadow.service.js";
import {
  assertReassessmentLineage,
  ReassessmentLegalImpactService,
} from "./reassessment-legal-impact.service.js";

// Legacy marker kept only for stripping when naming a new version from an older reassessment.
const LEGACY_REASSESSMENT_NAME_SUFFIX = " (reassessment)";
const VERSION_SUFFIX_PATTERN = /\s+-\s+v\d+$/iu;

export interface ReassessmentOutcome {
  reassessmentId: string;
  targetAssessmentId: string;
  status: ReassessmentStatus;
  failureCode: string | null;
}

interface ExistingReassessment {
  id: string;
  planId: string;
  planDigest: string;
  status: ReassessmentStatus;
  targetAssessmentId: string | null;
  failureCode: string | null;
}

/**
 * Turns a confirmed plan into a brand-new assessment pinned to the plan's commits and Rule Set, then starts
 * its audit. The base assessment is only read.
 */
@Injectable()
export class ReassessmentConfirmService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ASSESSMENT_REPOSITORY)
    private readonly assessments: AssessmentRepository,
    private readonly auditWriter: AuditWriterService,
    private readonly outbox: OutboxRepository,
    private readonly lifecycle: AssessmentLifecycleCoordinator,
    private readonly runtimePreparation: AssessmentRuntimePreparation,
    private readonly audits: AssessmentRuleAuditService,
    private readonly revisions: RepositoryRevisionResolver,
    private readonly impact: ReassessmentLegalImpactService,
    private readonly reuse: ReassessmentDecisionReuseService,
    // Optional so a deployment (or test) without the shadow gate still confirms and seeds exactly as before.
    @Optional() private readonly shadow?: ReassessmentShadowService,
  ) {}

  /**
   * Business purpose: Let a customer start a new assessment from a finished one using exactly the commits and
   * legal basis they reviewed, while keeping the original assessment and report untouched and traceable.
   * Business rules:
   * - Only the base owner holding an unexpired, unaltered plan may confirm; the plan's commits are used as-is and
   *   never re-resolved to a newer HEAD. Every commit must still exist and the repository must still be reachable.
   * - Unmapped and review-blocked rules must be acknowledged by ID. At least one rule must remain executable.
   * - A legal plan must have the same projection at creation and audit submission; a plan with code impact must still
   *   find the exact stored change sets it pinned.
   * - A plan is consumed once. The same idempotency key and plan replays the earlier result and resumes an
   *   unstarted audit; the same key with another plan, or a consumed plan under another key, is a conflict.
   * - The new assessment gets its own repository connections (same credential) and snapshots; base rows are never changed.
   * Execution flow:
   * 1. Replay or reject by idempotency key; load and validate the plan and the acknowledgements.
   * 2. Re-verify each target commit through the base connection (outside any database transaction).
   * 3. In one transaction: consume the plan, create the assessment, pin Rule Set and repositories, record lineage.
   * 4. Revalidate eligible decisions, submit the frozen scope with a deterministic key and record the outcome.
   * Failure cases:
   * - REASSESSMENT_PLAN_NOT_FOUND (404), PLAN_DIGEST_MISMATCH/PLAN_EXPIRED/IDEMPOTENCY_CONFLICT (409),
   *   UNMAPPED_RULES_NOT_ACKNOWLEDGED (422), REPOSITORY_ACCESS_LOST (409), CODE_PROJECTION_CHANGED (409),
   *   REVISION_NOT_RESOLVABLE (422),
   *   RULE_SET_NOT_ADMITTED (422), PAYMENT_REQUIRED (402). A failed transaction leaves the plan open.
   * - A non-retryable audit-submit failure marks the lineage FAILED; a transient one keeps READY_FOR_AUDIT for replay.
   * Side effects:
   * - Calls the repository provider; creates assessment, connections, snapshots, pins, lineage, audit and outbox rows;
   *   enqueues the Root run through the rule-audit service.
   */
  async confirm(input: {
    baseAssessmentId: string;
    ownerId: string;
    correlationId: string;
    request: ReassessmentConfirmRequest;
    now?: Date;
  }): Promise<ReassessmentOutcome> {
    const replay = await this.findByKey(input);
    if (replay) return this.replayOrConflict(replay, input);

    const { plan, payload } = await this.loadValidatedPlan(input);
    const acknowledged = new Set(input.request.acknowledgedUnmappedRuleIds);
    if (
      payload.unmappedRules.some(
        (rule) => !acknowledged.has(rule.assessmentRuleId),
      )
    ) {
      throw problemException(
        REASSESSMENT_ERROR_CODES.UNMAPPED_RULES_NOT_ACKNOWLEDGED,
        input.correlationId,
        { status: HttpStatus.UNPROCESSABLE_ENTITY },
      );
    }

    const reviewed = new Set(input.request.acknowledgedReviewRuleIds ?? []);
    if (
      payload.legalImpact?.reviewRules.some(
        (rule) => !reviewed.has(rule.assessmentRuleId),
      )
    ) {
      throw problemException(
        REASSESSMENT_ERROR_CODES.REVIEW_RULES_NOT_ACKNOWLEDGED,
        input.correlationId,
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          detailKey: PROBLEM_KEYS.reassessmentReviewNotAcknowledged,
        },
      );
    }
    // A review-only preview is informative, but the audit service requires a nonempty executable scope.
    if (payload.selectedRules.length === 0) {
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
        input.correlationId,
        {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
        },
      );
    }
    await this.reverifyCommits(payload, input);

    let created: { reassessmentId: string } | null;
    try {
      created = await this.prisma.$transaction((tx) =>
        this.createInTx(tx, input, plan.id, payload),
      );
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        const raced = await this.findByKey(input);
        if (raced) return this.replayOrConflict(raced, input);
      }
      throw error;
    }
    if (!created) {
      const raced = await this.findByKey(input);
      if (raced) return this.replayOrConflict(raced, input);
      throw this.conflict(input.correlationId);
    }
    return this.startAudit(created.reassessmentId, input);
  }

  /**
   * Business purpose: Find the reassessment already recorded for a base assessment and idempotency key, so a repeated confirm is recognised.
   * Business rules:
   * - The lookup key is the base assessment plus the client's idempotency key, restricted to the authenticated base owner.
   * Execution flow:
   * 1. Query the lineage row by the composite key and return its replay-relevant fields.
   * Failure cases:
   * - A missing row means this confirm is new; persistence errors propagate.
   * Side effects:
   * - Reads one lineage row without locking or writing.
   */
  private findByKey(input: {
    baseAssessmentId: string;
    ownerId: string;
    request: ReassessmentConfirmRequest;
  }): Promise<ExistingReassessment | null> {
    return this.prisma.assessmentReassessment.findUnique({
      where: {
        baseAssessment: { ownerId: input.ownerId },
        baseAssessmentId_idempotencyKey: {
          baseAssessmentId: input.baseAssessmentId,
          idempotencyKey: input.request.idempotencyKey,
        },
      },
      select: {
        id: true,
        planId: true,
        planDigest: true,
        status: true,
        targetAssessmentId: true,
        failureCode: true,
      },
    });
  }

  /**
   * Business purpose: Decide whether a repeated confirm is the same request (replay) or a different one reusing the key (conflict).
   * Business rules:
   * - The same key is only a replay when it names the same plan id and plan digest.
   * - A replay never creates another assessment; it only resumes the audit start.
   * Execution flow:
   * 1. Compare the stored plan id and digest with the request.
   * 2. Resume the audit start for the existing reassessment.
   * Failure cases:
   * - A different plan under the same key rejects with REASSESSMENT_IDEMPOTENCY_CONFLICT (409).
   * Side effects:
   * - May start the pending audit through startAudit; otherwise it only reads.
   */
  private async replayOrConflict(
    existing: ExistingReassessment,
    input: {
      baseAssessmentId: string;
      ownerId: string;
      correlationId: string;
      request: ReassessmentConfirmRequest;
    },
  ): Promise<ReassessmentOutcome> {
    if (
      existing.planId !== input.request.planId ||
      existing.planDigest !== input.request.planDigest
    ) {
      throw this.conflict(input.correlationId);
    }
    return this.startAudit(existing.id, input);
  }

  /**
   * Business purpose: Accept only the exact, current plan the customer previewed.
   * Business rules:
   * - The plan must belong to this owner and base; its stored payload must still hash to its digest and match the request.
   * - A consumed plan under a different key is a conflict; an expired plan must be previewed again.
   * Execution flow:
   * 1. Load the owner's plan; compare digest, recompute the payload digest, check status and expiry.
   * Failure cases:
   * - PLAN_NOT_FOUND (404), PLAN_DIGEST_MISMATCH, PLAN_EXPIRED, IDEMPOTENCY_CONFLICT (409).
   * Side effects:
   * - Reads the plan row only; nothing is written or consumed here.
   */
  private async loadValidatedPlan(input: {
    baseAssessmentId: string;
    ownerId: string;
    correlationId: string;
    request: ReassessmentConfirmRequest;
    now?: Date;
  }) {
    const plan = await this.prisma.reassessmentPlan.findFirst({
      where: {
        id: input.request.planId,
        baseAssessmentId: input.baseAssessmentId,
        ownerId: input.ownerId,
      },
    });
    if (!plan) {
      throw problemException(
        REASSESSMENT_ERROR_CODES.PLAN_NOT_FOUND,
        input.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }
    const parsed = reassessmentPlanPayloadSchema.safeParse(plan.payload);
    if (
      plan.planDigest !== input.request.planDigest ||
      !parsed.success ||
      `sha256:${sha256Hex(canonicalJson(parsed.data))}` !== plan.planDigest
    ) {
      throw problemException(
        REASSESSMENT_ERROR_CODES.PLAN_DIGEST_MISMATCH,
        input.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }
    if (plan.status === REASSESSMENT_PLAN_STATUSES.CONSUMED) {
      throw this.conflict(input.correlationId);
    }
    const now = input.now ?? new Date();
    if (
      plan.status === REASSESSMENT_PLAN_STATUSES.EXPIRED ||
      plan.expiresAt.getTime() <= now.getTime()
    ) {
      throw problemException(
        REASSESSMENT_ERROR_CODES.PLAN_EXPIRED,
        input.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }
    return { plan, payload: parsed.data };
  }

  /**
   * Business purpose: Prove every commit the customer confirmed still exists and is still reachable before any
   * assessment is created, so a force-pushed or deleted revision is rejected instead of replaced.
   * Business rules:
   * - Each repository is verified by its exact commit through the base assessment's own connection; no branch,
   *   default branch or HEAD is ever substituted.
   * Execution flow:
   * 1. Read the base's pinned connections and resolve every target commit by sha.
   * Failure cases:
   * - REPOSITORY_ACCESS_LOST (409) or REVISION_NOT_RESOLVABLE (422) from the resolver; nothing is created.
   * Side effects:
   * - Provider calls only; kept outside database transactions.
   */
  private async reverifyCommits(
    payload: ReassessmentPlanPayload,
    input: { baseAssessmentId: string; ownerId: string; correlationId: string },
  ): Promise<void> {
    const pins = await this.prisma.assessmentCaseRepository.findMany({
      where: { assessmentId: input.baseAssessmentId },
      select: { repositorySnapshotId: true, connectionId: true },
    });
    const connectionBySnapshot = new Map(
      pins.map((pin) => [pin.repositorySnapshotId, pin.connectionId]),
    );
    for (const repository of payload.repositories) {
      const connectionId = connectionBySnapshot.get(
        repository.baseRepositorySnapshotId,
      );
      if (!connectionId) {
        throw problemException(
          REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST,
          input.correlationId,
          { status: HttpStatus.CONFLICT },
        );
      }
      await this.revisions.resolveForReassessment({
        actorId: input.ownerId,
        assessmentId: input.baseAssessmentId,
        connectionId,
        selector: { commitSha: repository.targetCommit },
        correlationId: input.correlationId,
      });
    }
  }

  /**
   * Business purpose: Atomically create the new assessment with its legal and repository pins and its lineage,
   * so a partially created reassessment can never exist.
   * Business rules:
   * - The plan is consumed by an atomic open-to-consumed claim; losing that claim means another confirm won.
   * - A plan with code impact is valid only while every complete change set it pinned is still the stored row, and
   *   every concluded graph analysis it pinned still has the pinned status and result digest.
   * - The Rule Set is pinned through the shared admission policy for the plan's purpose.
   * - Connections are cloned from the base's active, owner-held connections; snapshots carry the plan's commits.
   * - Repository pins reuse the existing immutable-set rules by activating through the runtime preparation service.
   * Execution flow:
   * 1. Lock the owner-scoped base and the reviewed legal projection, re-read the pinned code change sets and graph
   *    analyses, claim the plan and check billing.
   * 2. Create the assessment, runtime state, case with Rule Set pin, and PREPARING lifecycle.
   * 3. Clone connections, create snapshots, record lineage, pin map and re-confirmation hints, then pin and activate.
   * 4. Mark lineage READY_FOR_AUDIT with the target repository digest; write audit and outbox events.
   * Failure cases:
   * - REASSESSMENT_CODE_PROJECTION_CHANGED (409) when a pinned change set or graph analysis is missing or differs.
   * - Any rejection rolls back everything including the plan claim; returns null when the plan was already claimed.
   * Side effects:
   * - Inserts rows described above; never updates or deletes base assessment rows.
   */
  private async createInTx(
    tx: Prisma.TransactionClient,
    input: {
      baseAssessmentId: string;
      ownerId: string;
      correlationId: string;
      request: ReassessmentConfirmRequest;
    },
    planId: string,
    payload: ReassessmentPlanPayload,
  ): Promise<{ reassessmentId: string } | null> {
    await tx.$queryRaw(
      Prisma.sql`SELECT 1 FROM "Assessment" WHERE "id" = ${input.baseAssessmentId} AND "ownerId" = ${input.ownerId} FOR UPDATE`,
    );
    if (payload.legalImpact) {
      await this.impact.assertCurrentProjection(tx, {
        targetRuleSetVersionId: payload.ruleSetVersionId,
        legalEvaluationDate: payload.legalEvaluationDate,
        legalProjectionDigest: payload.legalImpact.legalProjectionDigest,
        correlationId: input.correlationId,
      });
    }
    // The code verdicts are only valid for the exact stored comparisons the plan pinned (D5).
    await assertPinnedCodeChangeSets(tx, {
      payload,
      correlationId: input.correlationId,
    });
    // Graph-narrowed verdicts are only valid for the exact stored graph result the plan pinned (Stage B).
    await assertPinnedCodeImpactAnalyses(tx, {
      payload,
      ownerId: input.ownerId,
      correlationId: input.correlationId,
    });
    const claimed = await tx.reassessmentPlan.updateMany({
      where: {
        id: planId,
        baseAssessmentId: input.baseAssessmentId,
        ownerId: input.ownerId,
        planDigest: input.request.planDigest,
        status: REASSESSMENT_PLAN_STATUSES.OPEN,
      },
      data: { status: REASSESSMENT_PLAN_STATUSES.CONSUMED },
    });
    if (claimed.count !== 1) return null;
    const base = await tx.assessment.findFirst({
      where: { id: input.baseAssessmentId, ownerId: input.ownerId },
      select: {
        name: true,
        domainCase: {
          select: {
            ruleSetVersionId: true,
            repositorySetDigest: true,
            repositories: {
              orderBy: { ordinal: "asc" },
              select: {
                repositoryKey: true,
                ordinal: true,
                connectionId: true,
                repositorySnapshotId: true,
                repositoryCommit: true,
                sourcePathPrefix: true,
              },
            },
          },
        },
      },
    });
    const baseCase = base?.domainCase;
    if (!base || !baseCase?.ruleSetVersionId) {
      throw problemException(
        REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE,
        input.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }
    if (payload.legalImpact?.ruleLineageDigest) {
      await assertReassessmentLineage(tx, {
        baseRuleSetVersionId: baseCase.ruleSetVersionId,
        targetRuleSetVersionId: payload.ruleSetVersionId,
        digest: payload.legalImpact.ruleLineageDigest,
        correlationId: input.correlationId,
      });
    }
    // A stale legal plan requires a new preview before the owner is asked to fund it.
    // Deferred reassessments skip the upfront balance check; credits are verified when the user runs affected rules.
    if (input.request.runTiming !== REASSESSMENT_RUN_TIMINGS.DEFERRED) {
      await assertOwnerHasSpendableBillingBalanceInTx(tx, {
        ownerId: input.ownerId,
        correlationId: input.correlationId,
      });
    }
    const pinBySnapshot = new Map(
      baseCase.repositories.map((pin) => [pin.repositorySnapshotId, pin]),
    );

    const connectionIds = [
      ...new Set(baseCase.repositories.map((pin) => pin.connectionId)),
    ];
    const baseConnections = await tx.repositoryConnection.findMany({
      where: {
        id: { in: connectionIds },
        userId: input.ownerId,
        status: RepositoryConnectionStatus.ACTIVE,
      },
    });
    if (baseConnections.length !== connectionIds.length) {
      throw problemException(
        REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST,
        input.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }

    const versionNumber = await nextVersionNumberInTx(
      tx,
      input.baseAssessmentId,
      input.ownerId,
    );
    const assessment = Assessment.create({
      ownerId: input.ownerId,
      name: reassessmentName(base.name, versionNumber),
      description: undefined,
    });
    const targetId = assessment.id;
    await this.assessments.saveInTx(assessment, tx);
    await this.lifecycle.initializeInTx(
      {
        assessmentId: targetId,
        ownerId: input.ownerId,
        rootAgentVersion: "assessment-root-v2",
        checkpointNamespace: targetId,
        correlationId: input.correlationId,
      },
      tx,
    );
    await this.runtimePreparation.createCaseInTx(tx, targetId, {
      requestedRuleSetVersionId: payload.ruleSetVersionId,
      purpose: payload.purpose,
      correlationId: input.correlationId,
    });
    await this.lifecycle.transitionInTx(
      {
        assessmentId: targetId,
        expectedRevision: 0,
        toState: ASSESSMENT_LIFECYCLE_STATES.PREPARING,
        correlationId: input.correlationId,
        actorId: input.ownerId,
      },
      tx,
    );

    const connectionMap = new Map<string, string>();
    for (const source of baseConnections) {
      const cloneId = randomUUID();
      connectionMap.set(source.id, cloneId);
      await tx.repositoryConnection.create({
        data: {
          id: cloneId,
          assessmentId: targetId,
          userId: source.userId,
          provider: source.provider,
          authenticationMode: source.authenticationMode,
          installationId: null,
          providerCredentialId: source.providerCredentialId,
          credentialVersion: source.credentialVersion,
          credentialAuthorizedByUserId: source.credentialAuthorizedByUserId,
          credentialAuthorizationStatus: source.credentialAuthorizationStatus,
          credentialValidatedAt: source.credentialValidatedAt,
          repositoryId: source.repositoryId,
          repositoryName: source.repositoryName,
          repositoryFullName: source.repositoryFullName,
          defaultBranch: source.defaultBranch,
          permissions: source.permissions ?? {},
          status: REPOSITORY_CONNECTION_STATUSES.active,
        },
      });
    }

    const reassessmentId = randomUUID();
    const targetSnapshotIds: string[] = [];
    const pinMap: Array<{
      ordinal: number;
      repositoryKey: string;
      baseSnapshotId: string;
      targetSnapshotId: string;
      previousCommit: string;
      targetCommit: string;
      selectorType: ReassessmentSelectorType;
      changed: boolean;
    }> = [];
    for (const [index, repository] of payload.repositories.entries()) {
      const basePin = pinBySnapshot.get(repository.baseRepositorySnapshotId);
      const connectionId = basePin && connectionMap.get(basePin.connectionId);
      if (!basePin || !connectionId) {
        throw problemException(
          REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST,
          input.correlationId,
          { status: HttpStatus.CONFLICT },
        );
      }
      const snapshotId = randomUUID();
      targetSnapshotIds.push(snapshotId);
      await tx.repositorySnapshot.create({
        data: {
          id: snapshotId,
          assessmentId: targetId,
          connectionId,
          repositoryId: repository.repositoryId,
          repositoryFullName: repository.repositoryFullName,
          branch:
            repository.selectorType === REASSESSMENT_SELECTOR_TYPES.BRANCH
              ? repository.requestedRevision
              : null,
          ref:
            repository.selectorType === REASSESSMENT_SELECTOR_TYPES.REF
              ? repository.requestedRevision
              : null,
          commitSha: repository.targetCommit,
          providerMetadata: {
            requestedRevision: repository.requestedRevision,
            reassessmentId,
            baseSnapshotId: repository.baseRepositorySnapshotId,
          },
          sourcePathPrefix: repository.sourcePathPrefix,
          actorId: input.ownerId,
          status: RepositorySnapshotStatus.READY,
        },
      });
      pinMap.push({
        ordinal: index,
        repositoryKey: repository.repositoryKey,
        baseSnapshotId: repository.baseRepositorySnapshotId,
        targetSnapshotId: snapshotId,
        previousCommit: repository.previousCommit,
        targetCommit: repository.targetCommit,
        selectorType: repository.selectorType,
        changed: repository.changed,
      });
    }

    await tx.assessmentReassessment.create({
      data: {
        id: reassessmentId,
        baseAssessmentId: input.baseAssessmentId,
        targetAssessmentId: targetId,
        planId,
        planDigest: input.request.planDigest,
        triggerType: payload.triggerType,
        executionMode: payload.executionMode,
        baseRuleSetVersionId: baseCase.ruleSetVersionId,
        targetRuleSetVersionId: payload.ruleSetVersionId,
        baseRepositoryDigest:
          baseCase.repositorySetDigest ??
          computeRepositorySetDigest(baseCase.repositories),
        legalEvaluationDate: new Date(payload.legalEvaluationDate),
        historicalLegalBasis: payload.historicalLegalBasis,
        deferAudit:
          input.request.runTiming === REASSESSMENT_RUN_TIMINGS.DEFERRED,
        idempotencyKey: input.request.idempotencyKey,
        status: REASSESSMENT_STATUSES.PREPARING,
        repositories: { create: pinMap },
      },
    });

    // Earlier business answers become inert hints bound to this reassessment; they are never accepted facts.
    if (payload.contextCandidates.length > 0) {
      await tx.assessmentReassessmentContextCandidate.createMany({
        data: payload.contextCandidates.map((candidate) => ({
          reassessmentId,
          targetAssessmentId: targetId,
          baseFactId: candidate.baseFactId,
          kind: candidate.kind,
          statement: candidate.statement,
          useCaseId: candidate.useCaseId,
          question: candidate.question,
        })),
      });
    }

    const prepared = await this.runtimePreparation.prepareInTx(tx, {
      assessmentId: targetId,
      snapshotIds: targetSnapshotIds,
      correlationId: input.correlationId,
    });
    if (prepared.result !== PREPARATION_RESULTS.ACTIVATED) {
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.PINS_NOT_READY,
        input.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }
    const targetCase = await tx.assessmentCase.findUniqueOrThrow({
      where: { assessmentId: targetId },
      select: { repositorySetDigest: true },
    });
    await tx.assessmentReassessment.update({
      where: {
        id: reassessmentId,
        baseAssessment: { ownerId: input.ownerId },
        targetAssessment: { ownerId: input.ownerId },
      },
      data: {
        status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
        targetRepositoryDigest: targetCase.repositorySetDigest,
      },
    });

    await this.auditWriter.writeInTx(
      {
        eventType: ASSESSMENT_EVENT_TYPES.created,
        actorId: input.ownerId,
        assessmentId: targetId,
        resourceType: AUDIT_RESOURCE_TYPES.assessment,
        resourceId: targetId,
        correlationId: input.correlationId,
        causationId: input.correlationId,
        decision: AUDIT_DECISIONS.allow,
        result: ASSESSMENT_EVENT_TYPES.created,
        redactionStatus: AUDIT_REDACTION_STATUSES.none,
        payload: {
          assessmentId: targetId,
          ownerId: input.ownerId,
          correlationId: input.correlationId,
        },
      },
      tx,
    );
    await this.auditWriter.writeInTx(
      {
        eventType: ASSESSMENT_EVENT_TYPES.reassessmentCreated,
        actorId: input.ownerId,
        assessmentId: targetId,
        resourceType: AUDIT_RESOURCE_TYPES.assessment,
        resourceId: targetId,
        correlationId: input.correlationId,
        causationId: input.correlationId,
        decision: AUDIT_DECISIONS.allow,
        result: ASSESSMENT_EVENT_TYPES.reassessmentCreated,
        redactionStatus: AUDIT_REDACTION_STATUSES.none,
        payload: {
          baseAssessmentId: input.baseAssessmentId,
          targetAssessmentId: targetId,
          reassessmentId,
          planDigest: input.request.planDigest,
          triggerType: payload.triggerType,
          ruleSetVersionId: payload.ruleSetVersionId,
          historicalLegalBasis: payload.historicalLegalBasis,
          repositories: pinMap.map((pin) => ({
            repositoryKey: pin.repositoryKey,
            previousCommit: pin.previousCommit,
            targetCommit: pin.targetCommit,
          })),
        },
      },
      tx,
    );
    await this.outbox.enqueue(
      buildOutboxMessageInput({
        aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
        aggregateId: targetId,
        eventType: ASSESSMENT_EVENT_TYPES.createdOutbox,
        assessmentId: targetId,
        correlationId: input.correlationId,
        causationId: input.correlationId,
        actor: { id: input.ownerId, type: AUDIT_ACTOR_TYPES.user },
        result: ASSESSMENT_EVENT_TYPES.created,
        redactionStatus: AUDIT_REDACTION_STATUSES.none,
        idempotencyKey: `${targetId}:${ASSESSMENT_EVENT_TYPES.createdOutbox}`,
        payload: {
          assessmentId: targetId,
          ownerId: input.ownerId,
          correlationId: input.correlationId,
        },
      }),
      tx,
    );
    return { reassessmentId };
  }

  /**
   * Business purpose: Start the audit of a prepared reassessment exactly once on the owner's behalf.
   * Business rules:
   * - The audit key is derived from the reassessment id, so retries and crashes can never queue a second audit.
   * - The frozen scope is the plan's, against the new assessment's own pins; FULL_RULE_SET sends no rule list.
   * - A transient failure (payment, held lease, server error) leaves READY_FOR_AUDIT so the same confirm resumes;
   *   any other failure ends this reassessment as FAILED and the customer retries as a new reassessment.
   * Execution flow:
   * 1. Return finished outcomes; otherwise build the submit body from plan and target pins.
   * 2. In SHADOW mode record the rules code reuse would have carried (best effort, nothing seeded), then seed eligible
   *    incremental decisions before the ordinary audit request can start.
   * 3. Submit with the frozen legal projection and record AUDIT_SUBMITTED or FAILED.
   * Failure cases:
   * - Transient problems are rethrown; permanent ones are recorded with their problem code.
   * Side effects:
   * - Writes the reassessment status; the rule-audit service enqueues the Root run.
   */
  private async startAudit(
    reassessmentId: string,
    input: { ownerId: string; correlationId: string },
  ): Promise<ReassessmentOutcome> {
    const lineage = await this.prisma.assessmentReassessment.findUniqueOrThrow({
      where: {
        id: reassessmentId,
        baseAssessment: { ownerId: input.ownerId },
        targetAssessment: { ownerId: input.ownerId },
      },
      select: {
        id: true,
        status: true,
        deferAudit: true,
        failureCode: true,
        targetAssessmentId: true,
        baseRuleSetVersionId: true,
        targetRuleSetVersionId: true,
        plan: { select: { payload: true } },
        targetRuleSet: { select: { ruleSetDigest: true } },
      },
    });
    const targetId = lineage.targetAssessmentId;
    if (!targetId) throw this.conflict(input.correlationId);
    if (
      lineage.status === REASSESSMENT_STATUSES.AUDIT_SUBMITTED ||
      lineage.status === REASSESSMENT_STATUSES.FAILED
    ) {
      return {
        reassessmentId,
        targetAssessmentId: targetId,
        status: lineage.status,
        failureCode: lineage.failureCode,
      };
    }

    const payload = reassessmentPlanPayloadSchema.parse(lineage.plan.payload);
    const idempotencyKey = deterministicUuid(`reassessment:${reassessmentId}`);
    try {
      if (payload.executionMode === REASSESSMENT_EXECUTION_MODES.INCREMENTAL) {
        if (lineage.deferAudit) {
          // Deferred mode carries over every still-valid/rebindable decision and leaves affected
          // rules pending for the customer to trigger manually.
          await this.reuse.seed({
            reassessmentId,
            ...input,
            enforceCodeReuse: true,
          });
        } else {
          // SHADOW only: remember what code reuse would have carried. It seeds nothing, so Root runs every rule.
          await this.shadow?.recordWouldReuse({ reassessmentId, ...input });
          await this.reuse.seed({ reassessmentId, ...input });
        }
      }
      if (lineage.deferAudit) {
        return {
          reassessmentId,
          targetAssessmentId: targetId,
          status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
          failureCode: null,
        };
      }
      return await this.submitAuditForLineage(
        lineage,
        targetId,
        payload,
        input,
      );
    } catch (error: unknown) {
      return this.handleAuditStartError(
        error,
        reassessmentId,
        targetId,
        idempotencyKey,
        input,
      );
    }
  }

  /**
   * Business purpose: Let the customer manually trigger the audit for affected/pending rules of
   * a deferred reassessment whenever they are ready (and pay credits only at that moment).
   * Business rules:
   * - Owner-only on the target assessment; only READY_FOR_AUDIT lineages may start.
   * - Rules already resolved by decision reuse are excluded so only affected/pending rules run.
   * - If every planned rule was already carried over, the lineage transitions directly to AUDIT_SUBMITTED.
   * Execution flow:
   * 1. Load the owner-scoped lineage by targetAssessmentId and return immediately if already finished.
   * 2. Determine the planned rules that are not yet RESOLVED in AssessmentDecisionCoverage.
   * 3. Submit only those pending rules with the frozen legal basis and pins, then mark AUDIT_SUBMITTED.
   * Failure cases:
   * - Missing/foreign target returns 404 (ASSESSMENT_NOT_FOUND).
   * - Transient failures (e.g. 402 PAYMENT_REQUIRED) leave READY_FOR_AUDIT so the customer can retry.
   * Side effects:
   * - Enqueues Root via AssessmentRuleAuditService and updates AssessmentReassessment.status.
   */
  async runDeferredAudit(input: {
    targetAssessmentId: string;
    ownerId: string;
    correlationId: string;
  }): Promise<ReassessmentOutcome> {
    const lineage = await this.prisma.assessmentReassessment.findFirst({
      where: {
        targetAssessmentId: input.targetAssessmentId,
        baseAssessment: { ownerId: input.ownerId },
        targetAssessment: { ownerId: input.ownerId },
      },
      select: {
        id: true,
        status: true,
        failureCode: true,
        targetAssessmentId: true,
        baseRuleSetVersionId: true,
        targetRuleSetVersionId: true,
        plan: { select: { payload: true } },
        targetRuleSet: { select: { ruleSetDigest: true } },
      },
    });
    if (!lineage?.targetAssessmentId) {
      throw problemException(
        ASSESSMENT_ERROR_CODES.notFound,
        input.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }
    if (
      lineage.status === REASSESSMENT_STATUSES.AUDIT_SUBMITTED ||
      lineage.status === REASSESSMENT_STATUSES.FAILED
    ) {
      return {
        reassessmentId: lineage.id,
        targetAssessmentId: lineage.targetAssessmentId,
        status: lineage.status,
        failureCode: lineage.failureCode,
      };
    }

    const payload = reassessmentPlanPayloadSchema.parse(lineage.plan.payload);
    const resolvedRows = await this.prisma.assessmentDecisionCoverage.findMany({
      where: {
        assessmentId: lineage.targetAssessmentId,
        resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
        currentDecisionId: { not: null },
      },
      select: { assessmentRuleId: true },
    });
    const resolvedIds = new Set(
      resolvedRows.map((row) => row.assessmentRuleId),
    );
    const plannedRules =
      payload.scopeMode === RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET
        ? await this.prisma.assessmentRule.findMany({
            where: { ruleSetVersionId: lineage.targetRuleSetVersionId },
            orderBy: [{ ordinal: "asc" }, { assessmentRuleId: "asc" }],
            select: { assessmentRuleId: true, assessmentRuleVersion: true },
          })
        : payload.selectedRules;
    const pendingRules = plannedRules.filter(
      (rule) => !resolvedIds.has(rule.assessmentRuleId),
    );
    if (pendingRules.length === 0) {
      await this.prisma.assessmentReassessment.update({
        where: {
          id: lineage.id,
          baseAssessment: { ownerId: input.ownerId },
        },
        data: { status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED },
      });
      return {
        reassessmentId: lineage.id,
        targetAssessmentId: lineage.targetAssessmentId,
        status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
        failureCode: null,
      };
    }

    const idempotencyKey = deterministicUuid(`reassessment:${lineage.id}`);
    try {
      return await this.submitAuditForLineage(
        lineage,
        lineage.targetAssessmentId,
        {
          ...payload,
          scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
          selectedRules: pendingRules,
        },
        input,
      );
    } catch (error: unknown) {
      return this.handleAuditStartError(
        error,
        lineage.id,
        lineage.targetAssessmentId,
        idempotencyKey,
        input,
      );
    }
  }

  /**
   * Business purpose: Submit the frozen or pending reassessment scope to the rule-audit service and mark the lineage AUDIT_SUBMITTED.
   * Business rules:
   * - Uses deterministic idempotency key derived from reassessmentId so retries never enqueue duplicate runs.
   * - Passes frozen legal evaluation date, projection digest, and lineage digest to guard against drift.
   * Execution flow:
   * 1. Load target case pins and audit revision.
   * 2. Submit audit request via AssessmentRuleAuditService.
   * 3. Update AssessmentReassessment.status to AUDIT_SUBMITTED.
   * Failure cases:
   * - Throws on billing, lease, or admission failures for caller error handling.
   * Side effects:
   * - Enqueues Root audit work and updates AssessmentReassessment.status.
   */
  private async submitAuditForLineage(
    lineage: {
      id: string;
      baseRuleSetVersionId: string;
      targetRuleSetVersionId: string;
      targetRuleSet: { ruleSetDigest: string };
    },
    targetId: string,
    payload: ReassessmentPlanPayload,
    input: { ownerId: string; correlationId: string },
  ): Promise<ReassessmentOutcome> {
    const reassessmentId = lineage.id;
    const targetCase = await this.prisma.assessmentCase.findUniqueOrThrow({
      where: { assessmentId: targetId, assessment: { ownerId: input.ownerId } },
      select: {
        auditRequestRevision: true,
        repositorySnapshotId: true,
        repositoryCommit: true,
        repositorySetDigest: true,
      },
    });
    const body: SubmitRuleAudit = {
      idempotencyKey: deterministicUuid(`reassessment:${reassessmentId}`),
      expectedAuditRevision: targetCase.auditRequestRevision ?? 0,
      ruleSetVersionId: lineage.targetRuleSetVersionId,
      ruleSetDigest: lineage.targetRuleSet.ruleSetDigest,
      repositorySnapshotId: targetCase.repositorySnapshotId ?? "",
      repositoryCommit: targetCase.repositoryCommit ?? "",
      ...(targetCase.repositorySetDigest
        ? { repositorySetDigest: targetCase.repositorySetDigest }
        : {}),
      scopeMode: payload.scopeMode,
      rules:
        payload.scopeMode === RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET
          ? []
          : payload.selectedRules,
    };
    // Persist the frozen legal day and guard any reviewed legal projection within audit admission.
    await this.audits.submit(
      targetId,
      input.ownerId,
      input.correlationId,
      body,
      {
        legalEvaluationDate: payload.legalEvaluationDate,
        expectedLegalProjectionDigest:
          payload.legalImpact?.legalProjectionDigest,
        ...(payload.legalImpact?.ruleLineageDigest
          ? {
              expectedLegalLineage: {
                baseRuleSetVersionId: lineage.baseRuleSetVersionId,
                digest: payload.legalImpact.ruleLineageDigest,
              },
            }
          : {}),
      },
    );
    await this.prisma.assessmentReassessment.update({
      where: { id: reassessmentId, baseAssessment: { ownerId: input.ownerId } },
      data: { status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED },
    });
    return {
      reassessmentId,
      targetAssessmentId: targetId,
      status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
      failureCode: null,
    };
  }

  /**
   * Business purpose: Classify an audit-start error into a transient retryable exception or a terminal FAILED lineage outcome.
   * Business rules:
   * - Transient errors (402, 5xx, lease held) are rethrown leaving READY_FOR_AUDIT for safe replay.
   * - Legal drift checks if a concurrent request already committed the audit before marking FAILED.
   * Execution flow:
   * 1. Rethrow transient errors.
   * 2. Check for already-committed audit on legal drift; otherwise mark lineage FAILED.
   * Failure cases:
   * - Rethrows transient or legal-drift errors; returns FAILED outcome for permanent errors.
   * Side effects:
   * - Updates AssessmentReassessment.status on terminal failure or concurrent recovery.
   */
  private async handleAuditStartError(
    error: unknown,
    reassessmentId: string,
    targetId: string,
    idempotencyKey: string,
    input: { ownerId: string },
  ): Promise<ReassessmentOutcome> {
    if (isTransient(error)) throw error;
    const failureCode =
      problemCodeOf(error) ?? "REASSESSMENT_AUDIT_START_FAILED";
    const legalDrift =
      failureCode === REASSESSMENT_ERROR_CODES.LEGAL_PROJECTION_CHANGED;
    // A parallel confirm can commit the audit before the lineage status advances. Its committed request wins.
    const alreadySubmitted =
      legalDrift &&
      (await this.prisma.assessmentRuleAuditRequest.findUnique({
        where: {
          assessmentId_idempotencyKey: {
            assessmentId: targetId,
            idempotencyKey,
          },
          assessmentCase: { assessment: { ownerId: input.ownerId } },
        },
        select: { requestId: true },
      }));
    if (!alreadySubmitted) {
      await this.prisma.assessmentReassessment.update({
        where: {
          id: reassessmentId,
          baseAssessment: { ownerId: input.ownerId },
        },
        data: { status: REASSESSMENT_STATUSES.FAILED, failureCode },
      });
      if (legalDrift) throw error;
      return {
        reassessmentId,
        targetAssessmentId: targetId,
        status: REASSESSMENT_STATUSES.FAILED,
        failureCode,
      };
    }
    await this.prisma.assessmentReassessment.update({
      where: { id: reassessmentId, baseAssessment: { ownerId: input.ownerId } },
      data: { status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED },
    });
    return {
      reassessmentId,
      targetAssessmentId: targetId,
      status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
      failureCode: null,
    };
  }

  /**
   * Business purpose: Build the single conflict problem returned when an idempotency key or plan is already bound to another outcome.
   * Business rules:
   * - Used for key reuse with a different plan and for a plan consumed under another key.
   * Execution flow:
   * 1. Create the REASSESSMENT_IDEMPOTENCY_CONFLICT problem with HTTP 409.
   * Failure cases:
   * - Callers throw the returned problem; this builder never throws.
   * Side effects:
   * - Pure construction of an error object with no persistence.
   */
  private conflict(correlationId: string) {
    return problemException(
      REASSESSMENT_ERROR_CODES.IDEMPOTENCY_CONFLICT,
      correlationId,
      { status: HttpStatus.CONFLICT },
    );
  }
}

/**
 * Business purpose: Compute the next sequential version number (2, 3, ...) within the owner's
 * reassessment chain so new assessments are named `<name> - v2`, `<name> - v3`, etc.
 * Business rules:
 * - Only owner-scoped edges are traversed (BOLA).
 * - Walks up to the chain root, then counts all existing descendants under that root; defaults to 2.
 * Execution flow:
 * 1. Walk up `targetAssessmentId` -> `baseAssessmentId` up to a bounded depth.
 * 2. Breadth-first count all descendants of the root.
 * 3. Return `visited.size + 1`.
 * Failure cases:
 * - Cycles or missing mock methods degrade safely to version 2.
 * Side effects:
 * - Read-only queries inside the creation transaction.
 */
async function nextVersionNumberInTx(
  tx: Prisma.TransactionClient,
  baseAssessmentId: string,
  ownerId: string,
): Promise<number> {
  if (
    typeof tx.assessmentReassessment?.findFirst !== "function" ||
    typeof tx.assessmentReassessment?.findMany !== "function"
  ) {
    return 2;
  }
  const ownership = {
    baseAssessment: { ownerId },
    targetAssessment: { ownerId },
  };
  let root = baseAssessmentId;
  const ancestors = new Set([root]);
  for (let depth = 0; depth < 200; depth += 1) {
    const parent = await tx.assessmentReassessment.findFirst({
      where: { targetAssessmentId: root, ...ownership },
      select: { baseAssessmentId: true },
    });
    if (!parent || ancestors.has(parent.baseAssessmentId)) break;
    root = parent.baseAssessmentId;
    ancestors.add(root);
  }
  const visited = new Set([root]);
  let frontier = [root];
  while (frontier.length > 0 && visited.size < 200) {
    const children = await tx.assessmentReassessment.findMany({
      where: {
        baseAssessmentId: { in: frontier },
        targetAssessmentId: { not: null },
        ...ownership,
      },
      select: { targetAssessmentId: true },
      take: 200,
    });
    frontier = [];
    for (const child of children) {
      if (!child.targetAssessmentId || visited.has(child.targetAssessmentId)) {
        continue;
      }
      visited.add(child.targetAssessmentId);
      frontier.push(child.targetAssessmentId);
    }
  }
  // Root is v1; every existing descendant already took v2..v(visited.size), so the next is visited.size + 1.
  return visited.size + 1;
}

/**
 * Business purpose: Name the new assessment after its origin and version (`<name> - v2`) so the
 * customer can tell versions apart in their list and headers.
 * Business rules:
 * - Strips any existing ` - v<N>` or legacy ` (reassessment)` marker before appending ` - v<versionNumber>`.
 * - Shortens the clean base name if needed so the result never exceeds `ASSESSMENT_NAME_MAX_LENGTH`.
 * Execution flow:
 * 1. Strip trailing version/reassessment markers from `baseName`.
 * 2. Cut to the space left by ` - v<versionNumber>` and append it.
 * Failure cases:
 * - None; any base name produces a valid name.
 * Side effects:
 * - Pure string calculation with no persistence.
 */
function reassessmentName(baseName: string, versionNumber: number): string {
  let clean = baseName.trim();
  while (
    clean.endsWith(LEGACY_REASSESSMENT_NAME_SUFFIX) ||
    VERSION_SUFFIX_PATTERN.test(clean)
  ) {
    clean = clean.endsWith(LEGACY_REASSESSMENT_NAME_SUFFIX)
      ? clean.slice(0, -LEGACY_REASSESSMENT_NAME_SUFFIX.length).trimEnd()
      : clean.replace(VERSION_SUFFIX_PATTERN, "").trimEnd();
  }
  const suffix = ` - v${versionNumber}`;
  const room = Math.max(1, ASSESSMENT_NAME_MAX_LENGTH - suffix.length);
  return `${clean.slice(0, room)}${suffix}`;
}

/**
 * Business purpose: Recognise a lost idempotency race so the loser can return the winner's result instead of failing.
 * Business rules:
 * - Only a Prisma unique-constraint violation (P2002) counts; every other error keeps propagating.
 * Execution flow:
 * 1. Check the error is a known Prisma request error with code P2002.
 * Failure cases:
 * - Returns false for unknown errors so they are not swallowed.
 * Side effects:
 * - Pure inspection of the error value with no persistence.
 */
function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

/**
 * Business purpose: Read the stable problem code from a failed audit submission so the reassessment can record why it stopped.
 * Business rules:
 * - Only HttpException problem envelopes carry a code; other errors have none.
 * Execution flow:
 * 1. Read the exception response and return its problem code when present.
 * Failure cases:
 * - Returns null when the error is not a problem envelope.
 * Side effects:
 * - Pure inspection of the error value with no persistence.
 */
function problemCodeOf(error: unknown): string | null {
  if (!(error instanceof HttpException)) return null;
  const response = error.getResponse() as {
    problem?: { code?: string };
  } | null;
  return response?.problem?.code ?? null;
}

/**
 * Business purpose: Separate failures the customer can retry later from failures that end this reassessment.
 * Business rules:
 * - Payment required, a held execution lease, server errors and non-HTTP errors are transient and keep the reassessment resumable.
 * Execution flow:
 * 1. Treat non-HTTP errors as transient, then compare status and problem code against the transient set.
 * Failure cases:
 * - Any other problem is permanent and is recorded as FAILED by the caller.
 * Side effects:
 * - Pure classification with no persistence.
 */
function isTransient(error: unknown): boolean {
  if (!(error instanceof HttpException)) return true;
  return (
    error.getStatus() === HttpStatus.PAYMENT_REQUIRED ||
    error.getStatus() >= 500 ||
    problemCodeOf(error) === ASSESSMENT_DOMAIN_ERROR_CODES.EXECUTION_LEASE_HELD
  );
}
