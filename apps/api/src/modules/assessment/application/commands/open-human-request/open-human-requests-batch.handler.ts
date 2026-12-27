import { randomUUID } from "node:crypto";
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  AGENTIC_RUNTIME_TRANSITION_GUARDS,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  ASSESSMENT_LIFECYCLE_STATES,
  DECISION_RESOLUTION_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  BLOCKER_REASONS,
  assessmentBlockerSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  ASSESSMENT_DECISION_RECORD_STATES,
  HUMAN_RESOLUTION_BOOLEAN_VALUES,
  HUMAN_RESOLUTION_CONTROL_TYPES,
  ASSESSMENT_FACT_AUTHORITIES,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_RECORD_STATES,
  type OpenAssessmentHumanRequestResult,
  type OpenAssessmentHumanRequestsBatchResult,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import { HttpStatus, Optional } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { isCustomerSafe } from "../../../domain/customer-safe-text.js";
import { criterionIdsOf } from "../../../domain/rule-criteria.js";
import { canonicalJson, sha256Hex } from "../../../domain/domain-ids.js";
import { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import { AssessmentLifecycleCoordinator } from "../../services/assessment-lifecycle-coordinator.service.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import {
  AssessmentCaseSupport,
  ROOT_AUDIT_ACTOR,
  invalid,
} from "../../../infrastructure/persistence/assessment-case-support.service.js";
import { resolveAssessmentFactNeedInTx } from "../../../infrastructure/persistence/assessment-fact-need.js";
import {
  canonicalHumanRequestDependencies,
  hasSameHumanFactScope,
  humanRequestDependenciesOf,
} from "../../../infrastructure/persistence/assessment-human-request-dependencies.js";
import { OpenHumanRequestsBatchCommand } from "./open-human-requests-batch.command.js";
import { evidenceBelongsToPinnedSet } from "../../../domain/decision-validator.js";
import { findSemanticDuplicateAcceptedFact } from "../../../domain/fact-semantic-dedup.js";
import { NotificationLifecycleService } from "../../../../notifications/application/services/notification-lifecycle.service.js";

@CommandHandler(OpenHumanRequestsBatchCommand)
export class OpenHumanRequestsBatchHandler implements ICommandHandler<OpenHumanRequestsBatchCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authority: AssessmentRuntimeAuthority,
    private readonly support: AssessmentCaseSupport,
    private readonly events: AssessmentEventAppender,
    private readonly audit: AuditWriterService,
    private readonly coordinator: AssessmentLifecycleCoordinator,
    @Optional()
    private readonly notificationLifecycle?: NotificationLifecycleService,
  ) {}

  /**
   * Business purpose: Register a single material factual question or replay previously registered requests.
   *
   * Business rules:
   * - Every declared dependency in each batch request must belong to the active audit's authorized rule scope.
   * - All batch requests must target the exact pinned case revision; revision mismatch rejects the entire batch.
   * - Each request is verified for anchor validity (criterion or condition), customer-safe text, and control type consistency.
   * - Typed FactNeeds deduplicate wording/locales but never merge different tenant, assessment, subject, deployment, scope, timeframe or value schemas.
   * - Every investigated discovery range must bind to an integrity-valid immutable discovery record at current repository pins.
   * - If any request is an open blocker and the assessment is currently ACTIVE, transition to WAITING_FOR_HUMAN occurs once.
   * - Only the single-request command may register a new question, and only if the case has no OPEN question.
   * - Replayed requests with matching idempotency return identical request identities without duplicate creation.
   *
   * Execution flow:
   * 1. Authorize the agent lease and load pins under a single transaction.
   * 2. Lock the assessment case and verify the case revision against every request.
   * 3. For each request, check idempotency receipts, validate criteria/customer-safe text and discovery provenance, then persist or reuse its FactNeed and dependencies.
   * 4. Move affected coverage rows to WAITING_FOR_INPUT.
   * 5. If at least one request remains open and the assessment is ACTIVE, transition to WAITING_FOR_HUMAN once.
   * 6. Return the array of open request results.
   *
   * Failure cases:
   * - A new batch registration or a second open question returns a conflict without committing changes.
   * - Stale case revisions, unauthorized dependencies, invented discovery provenance, unsafe wording, or conflicting idempotency keys reject the batch atomically.
   *
   * Side effects:
   * - Atomically persists human requests, dependency links, coverage state updates, audit records, and events; creates no compliance verdicts.
   */
  async execute(
    input: OpenHumanRequestsBatchCommand,
    fromSingleRequest = false,
  ): Promise<OpenAssessmentHumanRequestsBatchResult> {
    const requests = input.batch.requests;
    return this.prisma.$transaction(async (tx) => {
      const run = await this.authority.authorizeInTx(tx, {
        ...input,
        requireActive: false,
      });

      const blocker = assessmentBlockerSchema.safeParse({
        reason: run.blockerReason,
        reference: run.blockerReference,
      });
      const blockedHumanWait =
        run.lifecycleState === ASSESSMENT_LIFECYCLE_STATES.BLOCKED &&
        blocker.success &&
        blocker.data.reason === BLOCKER_REASONS.HUMAN_FACT_UNRESOLVABLE;
      if (
        ![
          ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
          ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
        ].some((state) => state === run.lifecycleState) &&
        !blockedHumanWait
      ) {
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.NOT_ACTIVE,
          input.correlationId,
          { status: HttpStatus.CONFLICT },
        );
      }

      await this.support.lockCase(tx, input.assessmentId);
      const pins = await this.support.loadPins(
        tx,
        input.assessmentId,
        input.correlationId,
        true,
      );

      const results: OpenAssessmentHumanRequestResult[] = [];
      const newlyOpenedRequestIds: string[] = [];
      let hasWaiting = false;
      const assessmentOwner = requests.some((request) => request.factNeed)
        ? await tx.assessment.findUniqueOrThrow({
            where: { id: input.assessmentId },
            select: { ownerId: true },
          })
        : null;

      // Phase 1: Pre-validation of all requests in batch before performing writes
      type ValidatedItem = {
        request: (typeof requests)[number];
        dependencies: ReturnType<typeof canonicalHumanRequestDependencies>;
        requestDigest: string;
        coverageRows: Map<
          string,
          Awaited<ReturnType<AssessmentCaseSupport["requireCoverage"]>>
        >;
        source: Prisma.AssessmentHumanRequestGetPayload<{
          include: { dependencies: true };
        }> | null;
        factNeed: Awaited<
          ReturnType<typeof resolveAssessmentFactNeedInTx>
        > | null;
        sourceRequestId: string | null;
      };
      const validatedItems: ValidatedItem[] = [];
      // Why: Bridge structural delegate lookup without failing TypeScript's strict overlap check against Prisma v7 TransactionClient.
      // How: Narrow through `unknown` cleanly before reading optional `assessmentCaseFact`.
      // Invariants: Runtime fallback to `[]` when the delegate is absent in minimal mocks remains unchanged.
      const factDelegate = (
        tx as unknown as {
          assessmentCaseFact?: {
            findMany: (args: {
              where: Record<string, unknown>;
              select: Record<string, boolean>;
            }) => Promise<Array<{ factId: string; statement: string }>>;
          };
        }
      ).assessmentCaseFact;
      const acceptedFacts = factDelegate?.findMany
        ? await factDelegate.findMany({
            where: {
              assessmentId: input.assessmentId,
              state: ASSESSMENT_RECORD_STATES.ACCEPTED,
            },
            select: { factId: true, statement: true },
          })
        : [];

      for (const request of requests) {
        const dependencies = canonicalHumanRequestDependencies(
          {
            assessmentRuleId: request.assessmentRuleId,
            criterionIds: request.criterionIds,
          },
          request.dependencies,
        );
        for (const dependency of dependencies) {
          await this.authority.requireSelectedRuleMembershipInTx(
            tx,
            run,
            dependency.assessmentRuleId,
            input.correlationId,
          );
        }

        const {
          expectedCaseRevision: _revision,
          idempotencyKey: _key,
          ...content
        } = request;
        void _revision;
        void _key;
        const requestDigest = sha256Hex(canonicalJson(content));

        if (pins.caseRevision !== request.expectedCaseRevision) {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.CASE_REVISION_STALE,
            input.correlationId,
            {
              status: HttpStatus.CONFLICT,
              meta: { currentCaseRevision: pins.caseRevision },
            },
          );
        }

        const coverageRows = new Map<
          string,
          Awaited<ReturnType<AssessmentCaseSupport["requireCoverage"]>>
        >();
        for (const dependency of dependencies) {
          const coverage = await this.support.requireCoverage(
            tx,
            input.assessmentId,
            dependency.assessmentRuleId,
            input.correlationId,
          );
          coverageRows.set(dependency.assessmentRuleId, coverage);
          const rule = await tx.assessmentRule.findUniqueOrThrow({
            where: {
              ruleSetVersionId_assessmentRuleId: {
                ruleSetVersionId: pins.ruleSetVersionId,
                assessmentRuleId: dependency.assessmentRuleId,
              },
            },
            select: { criteria: true },
          });
          const knownCriteria = new Set(criterionIdsOf(rule.criteria));
          if (dependency.criterionIds.some((id) => !knownCriteria.has(id))) {
            throw problemException(
              ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
              input.correlationId,
              {
                status: HttpStatus.UNPROCESSABLE_ENTITY,
                meta: { unknownCriterion: true },
              },
            );
          }
        }
        // Why: Reject duplicate human questions when an ACCEPTED fact on the current snapshot
        // already resolves the same semantic statement (Task 10).
        if (
          !request.sourceRequestId &&
          !request.factNeed &&
          acceptedFacts.length > 0
        ) {
          const duplicateFact = findSemanticDuplicateAcceptedFact(
            `${request.question} ${request.unresolvedFact}`,
            acceptedFacts,
          );
          if (duplicateFact) {
            throw problemException(
              ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
              input.correlationId,
              {
                status: HttpStatus.UNPROCESSABLE_ENTITY,
                meta: { duplicateOfFactId: duplicateFact.factId },
              },
            );
          }
        }

        // Stored choice values are the only valid structured answers. Recommendations
        // stay attached to a choice and never resolve a request.
        const choiceValues = request.choices.map((choice) => choice.value);
        const control = request.controlType;
        if (
          !Object.values(HUMAN_RESOLUTION_CONTROL_TYPES).some(
            (type) => type === request.controlType,
          ) ||
          (control === HUMAN_RESOLUTION_CONTROL_TYPES.FREE_TEXT
            ? choiceValues.length > 0
            : choiceValues.length === 0) ||
          (control === HUMAN_RESOLUTION_CONTROL_TYPES.BOOLEAN &&
            (choiceValues.length !== 2 ||
              !Object.values(HUMAN_RESOLUTION_BOOLEAN_VALUES).every((value) =>
                choiceValues.includes(value),
              ))) ||
          (control === HUMAN_RESOLUTION_CONTROL_TYPES.MULTI_SELECT &&
            choiceValues.some((value) => value.includes(","))) ||
          request.choices.filter((choice) => choice.recommended).length > 1 ||
          new Set(choiceValues).size !== choiceValues.length
        ) {
          // Return only repair flags, never the rejected customer text or choices.
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
            input.correlationId,
            {
              status: HttpStatus.UNPROCESSABLE_ENTITY,
              meta: { invalidChoices: true },
            },
          );
        }
        if (
          !isCustomerSafe(
            [
              request.question,
              request.unresolvedFact,
              ...request.choices.map((c) => c.label),
            ],
            await this.support.ruleSetIdentifiers(tx, pins.ruleSetVersionId),
          )
        ) {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
            input.correlationId,
            {
              status: HttpStatus.UNPROCESSABLE_ENTITY,
              meta: { unsafeCustomerText: true },
            },
          );
        }

        const factNeed =
          request.factNeed && assessmentOwner
            ? await resolveAssessmentFactNeedInTx(tx, {
                assessmentId: input.assessmentId,
                tenantOwnerId: assessmentOwner.ownerId,
                repositorySnapshotId: pins.repositorySnapshotId,
                repositoryCommit: pins.repositoryCommit,
                sourcePathPrefix: pins.sourcePathPrefix,
                repositories: pins.repositories,
                factNeed: request.factNeed,
                controlType: request.controlType,
                choices: request.choices,
                correlationId: input.correlationId,
              })
            : null;
        if (
          request.sourceRequestId &&
          factNeed?.linkedRequestId &&
          request.sourceRequestId !== factNeed.linkedRequestId
        ) {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
            input.correlationId,
            {
              status: HttpStatus.UNPROCESSABLE_ENTITY,
              meta: { sourceMismatch: true },
            },
          );
        }
        const sourceRequestId =
          factNeed?.linkedRequestId ?? request.sourceRequestId ?? null;
        const source = sourceRequestId
          ? await tx.assessmentHumanRequest.findFirst({
              where: {
                assessmentId: input.assessmentId,
                requestId: sourceRequestId,
              },
              include: { dependencies: true },
            })
          : null;
        const typedScopeMatches = Boolean(
          factNeed && source?.factNeedId === factNeed.factNeedId,
        );
        if (
          sourceRequestId &&
          (!source ||
            (source.threadId !== run.threadId &&
              (source.status !== HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED ||
                !typedScopeMatches)) ||
            ![
              HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
              HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
            ].some((status) => status === source.status) ||
            (!typedScopeMatches && !hasSameHumanFactScope(source, request)) ||
            (source.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN &&
              source.caseRevision !== pins.caseRevision))
        ) {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
            input.correlationId,
            {
              status: HttpStatus.UNPROCESSABLE_ENTITY,
              meta: { sourceMismatch: true },
            },
          );
        }
        if (source?.status === HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED) {
          const fact = source.resolvedFactId
            ? await tx.assessmentCaseFact.findFirst({
                where: {
                  assessmentId: input.assessmentId,
                  factId: source.resolvedFactId,
                },
                include: { evidenceLinks: { include: { evidence: true } } },
              })
            : null;
          if (
            !fact ||
            fact.state !== ASSESSMENT_RECORD_STATES.ACCEPTED ||
            fact.authority !== ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED ||
            fact.caseRevision > pins.caseRevision ||
            fact.caseRevision <= source.caseRevision ||
            fact.evidenceLinks.length === 0 ||
            fact.evidenceLinks.some(
              ({ evidence }) =>
                evidence.type !== ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER ||
                evidence.assessmentId !== input.assessmentId ||
                evidence.state !== ASSESSMENT_RECORD_STATES.ACCEPTED ||
                !evidenceBelongsToPinnedSet(evidence, pins),
            )
          ) {
            throw invalid(
              ASSESSMENT_DOMAIN_ERROR_CODES.EVIDENCE_REFERENCE_INVALID,
              input.correlationId,
            );
          }
        }

        validatedItems.push({
          request,
          dependencies,
          requestDigest,
          coverageRows,
          source,
          factNeed,
          sourceRequestId,
        });
      }

      // Phase 2: Persistence and state mutation
      for (const {
        request,
        dependencies,
        requestDigest,
        coverageRows,
        factNeed,
        source,
        sourceRequestId,
      } of validatedItems) {
        const receipt = await tx.assessmentHumanRequestRegistration.findUnique({
          where: {
            assessmentId_idempotencyKey: {
              assessmentId: input.assessmentId,
              idempotencyKey: request.idempotencyKey,
            },
          },
        });
        if (receipt) {
          if (receipt.requestDigest !== requestDigest) {
            throw problemException(
              ASSESSMENT_DOMAIN_ERROR_CODES.IDEMPOTENCY_CONFLICT,
              input.correlationId,
              { status: HttpStatus.CONFLICT },
            );
          }
          results.push({
            requestId: receipt.requestId,
            caseRevision: receipt.caseRevision,
            requestRevision: receipt.requestRevision,
            ...(factNeed ? { factNeedId: factNeed.factNeedId } : {}),
          });
          continue;
        }

        const replay = await tx.assessmentHumanRequest.findUnique({
          where: {
            assessmentId_idempotencyKey: {
              assessmentId: input.assessmentId,
              idempotencyKey: request.idempotencyKey,
            },
          },
        });
        if (replay) {
          if (replay.requestDigest !== requestDigest) {
            throw problemException(
              ASSESSMENT_DOMAIN_ERROR_CODES.IDEMPOTENCY_CONFLICT,
              input.correlationId,
              { status: HttpStatus.CONFLICT },
            );
          }
          results.push({
            requestId: replay.requestId,
            caseRevision: replay.caseRevision,
            requestRevision: replay.requestRevision,
            ...(replay.factNeedId ? { factNeedId: replay.factNeedId } : {}),
          });
          continue;
        }

        // The batch endpoint can replay receipts but cannot register new work.
        // Check for an OPEN question under the same case lock used by answers and
        // competing opens. Exact replay and validated source sharing create no second question.
        if (
          !fromSingleRequest ||
          requests.length !== 1 ||
          (!source &&
            (await tx.assessmentHumanRequest.findFirst({
              where: {
                assessmentId: input.assessmentId,
                status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
              },
              select: { requestId: true },
            })))
        ) {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
            input.correlationId,
            { status: HttpStatus.CONFLICT },
          );
        }

        const previousDependencies = source
          ? humanRequestDependenciesOf(source)
          : [];
        const affectedDependencies = dependencies.filter((dependency) => {
          const previous = previousDependencies.find(
            (entry) => entry.assessmentRuleId === dependency.assessmentRuleId,
          );
          return (
            !previous ||
            dependency.criterionIds.some(
              (id) => !previous.criterionIds.includes(id),
            )
          );
        });

        const requestId = source?.requestId ?? randomUUID();
        const waiting =
          !source || source.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN;
        if (waiting) {
          hasWaiting = true;
        }

        for (const dependency of affectedDependencies) {
          const coverage = coverageRows.get(dependency.assessmentRuleId)!;
          if (
            coverage.resolutionState === DECISION_RESOLUTION_STATES.RESOLVED
          ) {
            await tx.assessmentRuleDecision.updateMany({
              where: {
                assessmentId: input.assessmentId,
                assessmentRuleId: dependency.assessmentRuleId,
                state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
              },
              data: {
                state: ASSESSMENT_DECISION_RECORD_STATES.INVALIDATED,
                invalidatedAt: new Date(),
              },
            });
            await tx.assessmentDecisionCoverage.update({
              where: {
                assessmentId_assessmentRuleId: {
                  assessmentId: input.assessmentId,
                  assessmentRuleId: dependency.assessmentRuleId,
                },
              },
              data: {
                resolutionState: DECISION_RESOLUTION_STATES.INVALIDATED,
              },
            });
            coverage.resolutionState = DECISION_RESOLUTION_STATES.INVALIDATED;
          }
          if (waiting) {
            await this.support.moveCoverageToWaiting(tx, {
              assessmentId: input.assessmentId,
              assessmentRuleId: dependency.assessmentRuleId,
              from: coverage.resolutionState,
            });
          } else if (
            coverage.resolutionState === DECISION_RESOLUTION_STATES.PENDING ||
            coverage.resolutionState === DECISION_RESOLUTION_STATES.INVALIDATED
          ) {
            await tx.assessmentDecisionCoverage.update({
              where: {
                assessmentId_assessmentRuleId: {
                  assessmentId: input.assessmentId,
                  assessmentRuleId: dependency.assessmentRuleId,
                },
              },
              data: {
                resolutionState: DECISION_RESOLUTION_STATES.INVESTIGATING,
              },
            });
          }
        }

        if (!source) {
          await tx.assessmentHumanRequest.create({
            data: {
              requestId,
              assessmentId: input.assessmentId,
              threadId: run.threadId,
              caseRevision: pins.caseRevision,
              assessmentRuleId: request.assessmentRuleId,
              criterionIds: request.criterionIds,
              question: request.question,
              unresolvedFact: request.unresolvedFact,
              decisionImpact: request.decisionImpact,
              resolutionAttempts: request.resolutionAttempts,
              controlType: request.controlType,
              choices: request.choices,
              factNeedId: factNeed?.factNeedId ?? null,
              idempotencyKey: request.idempotencyKey,
              requestDigest,
            },
          });
          newlyOpenedRequestIds.push(requestId);
        }
        if (source && factNeed && source.factNeedId === null) {
          await tx.assessmentHumanRequest.update({
            where: { requestId: source.requestId },
            data: { factNeedId: factNeed.factNeedId },
          });
        }

        for (const dependency of dependencies) {
          const previous = previousDependencies.find(
            (entry) => entry.assessmentRuleId === dependency.assessmentRuleId,
          );
          const criterionIds = [
            ...new Set([
              ...(previous?.criterionIds ?? []),
              ...dependency.criterionIds,
            ]),
          ].sort();
          await tx.assessmentHumanRequestDependency.upsert({
            where: {
              requestId_assessmentRuleId: {
                requestId,
                assessmentRuleId: dependency.assessmentRuleId,
              },
            },
            create: {
              requestId,
              assessmentId: input.assessmentId,
              ...dependency,
              criterionIds,
            },
            update: { criterionIds },
          });
        }

        const result = {
          requestId,
          caseRevision: pins.caseRevision,
          requestRevision: source?.requestRevision ?? 0,
          ...(factNeed ? { factNeedId: factNeed.factNeedId } : {}),
        };
        await tx.assessmentHumanRequestRegistration.create({
          data: {
            assessmentId: input.assessmentId,
            idempotencyKey: request.idempotencyKey,
            requestDigest,
            requestId,
            caseRevision: pins.caseRevision,
            requestRevision: source?.requestRevision ?? 0,
          },
        });

        if (!source) {
          await this.events.appendInTx(tx, {
            assessmentId: input.assessmentId,
            correlationId: input.correlationId,
            eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.HUMAN_RESOLUTION_CHANGED,
            actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
            executionId: run.executionId,
            payload: {
              requestId,
              fromStatus: null,
              toStatus: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
              caseRevision: pins.caseRevision,
            },
            auditActor: ROOT_AUDIT_ACTOR,
          });
        }

        await this.audit.writeInTx(
          {
            eventType: ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.HUMAN_REQUEST_OPENED,
            actorId: ROOT_AUDIT_ACTOR.id,
            actor: ROOT_AUDIT_ACTOR,
            assessmentId: input.assessmentId,
            resourceType: AUDIT_RESOURCE_TYPES.assessment,
            resourceId: input.assessmentId,
            decision: AUDIT_DECISIONS.allow,
            correlationId: input.correlationId,
            redactionStatus: AUDIT_REDACTION_STATUSES.none,
            payload: {
              requestId,
              assessmentRuleId: request.assessmentRuleId,
              dependencies,
              sourceRequestId,
              factNeedId: factNeed?.factNeedId ?? null,
            },
          },
          tx,
        );

        results.push(result);
      }

      if (
        hasWaiting &&
        run.lifecycleState === ASSESSMENT_LIFECYCLE_STATES.ACTIVE
      ) {
        await this.coordinator.transitionVerifiedInTx(
          {
            assessmentId: input.assessmentId,
            expectedRevision: run.lifecycleRevision,
            toState: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
            correlationId: input.correlationId,
            actorId: ROOT_AUDIT_ACTOR.id,
          },
          tx,
          [AGENTIC_RUNTIME_TRANSITION_GUARDS.OPEN_MATERIAL_HUMAN_REQUEST],
          ROOT_AUDIT_ACTOR,
        );
      }

      // Why: Sequential open_human_request tool calls during the same active agent execution must consolidate
      // email notification delivery rather than firing one SMTP email per tool invocation.
      // How: Key the batch by `execution:${run.executionId}` whenever an executionId exists so all questions
      // opened in the same turn share one Notification.batchKey and one outbox idempotencyKey; fall back to
      // the per-request idempotencyKey only when executionId is unavailable.
      // Invariant: Separate future executions (new executionId after resume) still get distinct batchKeys.
      if (newlyOpenedRequestIds.length > 0 && this.notificationLifecycle) {
        const batchKey = run.executionId
          ? `execution:${run.executionId}`
          : `assessment:${input.assessmentId}:${requests[0]?.idempotencyKey ?? newlyOpenedRequestIds[0]}`;
        await this.notificationLifecycle.recordHumanRequestBatchInTx(tx, {
          assessmentId: input.assessmentId,
          batchKey,
          humanRequestIds: newlyOpenedRequestIds,
          correlationId: input.correlationId,
          actorId: ROOT_AUDIT_ACTOR.id,
        });
      }

      return { requests: results };
    });
  }
}
