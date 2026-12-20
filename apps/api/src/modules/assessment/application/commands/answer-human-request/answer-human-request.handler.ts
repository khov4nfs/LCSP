import { randomUUID } from "node:crypto";
import { normalizeAnswerText } from "../../../../../platform/text/safe-answer-text.js";
import {
  AGENT_EXECUTION_STATES,
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  AGENTIC_RUNTIME_TRANSITION_GUARDS,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  ASSESSMENT_LIFECYCLE_STATES,
  BLOCKER_REASONS,
  DECISION_RESOLUTION_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  assessmentBlockerSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  ASSESSMENT_DOMAIN_LIMITS,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_FACT_AUTHORITIES,
  ASSESSMENT_FACT_KINDS,
  ASSESSMENT_ROOT_COMMAND_TYPES,
  HUMAN_FACT_PROPOSAL_STATUSES,
  HUMAN_RESOLUTION_CONTROL_TYPES,
  HUMAN_RESOLUTION_BOOLEAN_VALUES,
  HUMAN_RESOLUTION_MULTI_SELECT_SEPARATOR,
  humanAnswerAuditSchema,
  type AnswerAssessmentHumanRequestResult,
  type HumanFactGuardFailure,
  type NormalizedFactNeedAnswer,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import {
  buildOutboxMessageInput,
  OUTBOX_AGGREGATE_TYPES,
} from "@lcsp/contracts/outbox";
import { NOTIFICATION_RESOLUTION_STATES } from "@lcsp/contracts/notifications";
import { HttpStatus, Optional } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { AssessmentFactNeedStatus } from "@prisma/client";
import { z } from "zod";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { OutboxRepository } from "../../../../../platform/outbox/outbox.repository.js";
import { canonicalJson, sha256Hex } from "../../../domain/domain-ids.js";
import { AssessmentCaseSupport } from "../../../infrastructure/persistence/assessment-case-support.service.js";
import { AssessmentHumanRequestSupport } from "../../../infrastructure/persistence/assessment-human-request-support.service.js";
import { humanRequestDependenciesOf } from "../../../infrastructure/persistence/assessment-human-request-dependencies.js";
import {
  humanRequestScopeWhere,
  loadHumanRequestRuleScopeInTx,
} from "../../../infrastructure/persistence/assessment-human-request-scope.js";
import { buildHumanAnswerReviewAuthorization } from "../../services/assessment-human-answer-review.js";
import { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import { AssessmentEvidenceInvalidation } from "../../services/assessment-evidence-invalidation.service.js";
import { AssessmentLifecycleCoordinator } from "../../services/assessment-lifecycle-coordinator.service.js";
import { AnswerHumanRequestCommand } from "./answer-human-request.command.js";
import { inspectHumanFactAnswer, topicOf } from "./human-fact-integrity.js";
import { normalizeFactNeedAnswer } from "./normalize-fact-need-answer.js";
import { NotificationLifecycleService } from "../../../../notifications/application/services/notification-lifecycle.service.js";

/** Facts only. Owner/request/case CAS, answer history, evidence/fact and conditional same-thread
 * resume commit atomically. Unknown answers remain unresolved and may schedule a review-only Root continuation. */
@CommandHandler(AnswerHumanRequestCommand)
export class AnswerHumanRequestHandler implements ICommandHandler<AnswerHumanRequestCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly support: AssessmentHumanRequestSupport,
    private readonly cases: AssessmentCaseSupport,
    private readonly events: AssessmentEventAppender,
    private readonly invalidation: AssessmentEvidenceInvalidation,
    private readonly coordinator: AssessmentLifecycleCoordinator,
    private readonly outbox: OutboxRepository,
    private readonly audit: AuditWriterService,
    @Optional()
    private readonly notificationLifecycle?: NotificationLifecycleService,
  ) {}

  /**
   * Business purpose: Record a customer's answer and let the same Assessment resume or review it under checkpoint authority.
   *
   * Business rules:
   * - Only the Assessment owner may answer an open request at the current request and case revisions and its bound native checkpoint.
   * - Exact idempotent replays preserve the original result; a conflicting payload or actor is rejected.
   * - A known answer supplies human-owned text, while the agent-authored question remains explicitly labelled context rather than a customer assertion.
   * - Typed choice answers snapshot their canonical value and label in immutable evidence while preserving raw answer value.
   * - Typed FactNeed answers are normalized against their declared value schema before proposal creation.
   * - Original answers and request digests remain in audit history; free-text facts use canonical text with visible control labels.
   * - Clear proposals are accepted with their evidence/fact atomically; ambiguous or conflicting proposals remain pending without case mutation.
   * - Pending-review historical answers are audit history, not conflicting accepted facts; legacy resolved responses without proposal metadata retain their existing conservative guard.
   * - Unknown answers keep the request open and create no accepted fact or case revision.
   * - Once every open dependency has an explicit unknown or uncertainty-held proposal at the current checkpoint, enqueue one review-only continuation while preserving WAITING_FOR_HUMAN.
   * - A shared request resolves one fact; only dependencies in the current audit return to investigation after their other open requests resolve, while unrelated dependency-complete decisions remain accepted.
   * - A typed FactNeed resolves to the same accepted human fact atomically; legacy requests without a FactNeed keep their historical behavior.
   * - Historical requests outside selected membership neither authorize an answer nor block this audit's continuation.
   * - A WAITING_FOR_HUMAN or HUMAN_FACT_UNRESOLVABLE-BLOCKED runtime left RUNNING with an expired/fenced lease, or settled FAILED with no live lease (even when a failed review turn captured a newer native checkpoint or crash preceded checkpoint binding), accepts customer answers and re-dispatches under a revision-scoped key; live leases remain rejected.
   *
   * Execution flow:
   * 1. Lock the owned Assessment and validate replay identity, revisions, checkpoint, selected choice and typed value.
   * 2. Normalize the answer and classify material ambiguity/conflict into an immutable pending or accepted fact proposal.
   * 3. For an accepted proposal, advance the case revision, invalidate any whole-case final report, persist answer evidence/fact, and resolve any linked FactNeed.
   * 4. Append checkpoint-bound history, update coverage only for acceptance, and enqueue continuation when all blockers resolve or all open dependencies are eligible for review.
   *
   * Failure cases:
   * - Missing, closed, stale, conflicting or checkpoint-mismatched requests are rejected with the existing domain problem codes.
   * - Invalid typed values and choices reject before proposal persistence; ambiguous/conflicting material answers remain pending and non-authoritative.
   * - Transaction failure rolls back proposals, facts, history, lifecycle and outbox effects together.
   *
   * Side effects:
   * - Atomically persists a non-unknown answer proposal and answer audit history; only an accepted proposal writes evidence/fact links, invalidates a stale final-report projection, and may transition the lifecycle.
   * - Preserves historical answers and decision packets; it does not interpret the answer or author a compliance decision.
   */
  execute(
    input: AnswerHumanRequestCommand,
  ): Promise<AnswerAssessmentHumanRequestResult> {
    const requestDigest = sha256Hex(canonicalJson(input.request));
    const actor = { id: input.actor.userId, type: AUDIT_ACTOR_TYPES.user };
    const reject = (code: string) =>
      problemException(code, input.correlationId, {
        status: HttpStatus.CONFLICT,
      });
    return this.prisma.$transaction(async (tx) => {
      const assessment = await this.support.requireOwner(tx, input, true);
      const row = await tx.assessmentHumanRequest.findFirst({
        where: { assessmentId: input.assessmentId, requestId: input.requestId },
        include: { dependencies: true, factNeed: true },
      });
      if (!row)
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_NOT_FOUND,
          input.correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      const auditRequestId = assessment.runtime?.currentAuditRequestId;
      const ruleScope = await loadHumanRequestRuleScopeInTx(tx, {
        assessmentId: input.assessmentId,
        auditRequestId,
        correlationId: input.correlationId,
      });
      const activeDependencies = humanRequestDependenciesOf(row).filter(
        (dependency) =>
          ruleScope === null || ruleScope.includes(dependency.assessmentRuleId),
      );
      if (activeDependencies.length === 0)
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
          input.correlationId,
          { status: HttpStatus.FORBIDDEN },
        );
      const humanRequestWhere = humanRequestScopeWhere(
        input.assessmentId,
        ruleScope,
      );
      const answers = z.array(humanAnswerAuditSchema).parse(row.answers);
      const replay = answers.find(
        (answer) => answer.idempotencyKey === input.request.idempotencyKey,
      );
      if (replay) {
        if (
          replay.actorId !== actor.id ||
          replay.requestDigest !== requestDigest
        )
          throw reject(ASSESSMENT_DOMAIN_ERROR_CODES.IDEMPOTENCY_CONFLICT);
        const unresolvedReplay =
          replay.doesNotKnow ||
          replay.proposalStatus === HUMAN_FACT_PROPOSAL_STATUSES.pendingReview;
        return {
          requestId: row.requestId,
          requestRevision: replay.requestRevision,
          caseRevision: replay.caseRevision,
          status: unresolvedReplay
            ? HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN
            : HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
          factId: unresolvedReplay ? null : row.resolvedFactId,
          resumed: false,
          replayed: true,
          ...(replay.proposalId ? { proposalId: replay.proposalId } : {}),
          ...(replay.proposalStatus
            ? { proposalStatus: replay.proposalStatus }
            : {}),
          ...(replay.guardFailure !== undefined
            ? { guardFailure: replay.guardFailure }
            : {}),
        };
      }
      if (row.status !== HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN)
        throw reject(ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_CLOSED);
      if (row.requestRevision !== input.request.expectedRequestRevision)
        throw reject(
          ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_REVISION_STALE,
        );
      await this.cases.lockCase(tx, input.assessmentId);
      const pins = await this.cases.loadPins(
        tx,
        input.assessmentId,
        input.correlationId,
      );
      if (pins.caseRevision !== input.request.expectedCaseRevision)
        throw reject(ASSESSMENT_DOMAIN_ERROR_CODES.CASE_REVISION_STALE);
      const runtime = assessment.runtime;
      const blocker = assessmentBlockerSchema.safeParse({
        reason: assessment.blockerReason,
        reference: assessment.blockerReference,
      });
      const blockedHumanWait =
        assessment.lifecycleState === ASSESSMENT_LIFECYCLE_STATES.BLOCKED &&
        blocker.success &&
        blocker.data.reason === BLOCKER_REASONS.HUMAN_FACT_UNRESOLVABLE;
      const inHumanWaitLifecycle =
        assessment.lifecycleState ===
          ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN || blockedHumanWait;

      // Why: A Root run that died or failed while waiting for a customer (or during human-answer review)
      //   leaves the lifecycle in WAITING_FOR_HUMAN / HUMAN_FACT_UNRESOLVABLE BLOCKED with either an
      //   orphaned dead-lease RUNNING state or a non-leased FAILED state. Rejecting those answers strands
      //   the assessment because rule-audit retries require ACTIVE lifecycle state.
      // How: Treat non-leased FAILED and dead-lease RUNNING human-wait states as recoverable human waits,
      //   allowing checkpoint binding via `runtime.checkpointId`, the active turn's `humanAnswerReview`
      //   origin checkpoint when review failed at a newer checkpoint, or unbound crash recovery when `!row.checkpointId`.
      // Invariant: Live leases (`RUNNING` with unexpired `leaseExpiresAt`) and non-crashed checkpoint mismatches still throw 409 CHECKPOINT_INVALID.
      const orphanedHumanWait =
        !!runtime &&
        runtime.executionState === AGENT_EXECUTION_STATES.RUNNING &&
        inHumanWaitLifecycle &&
        ((runtime.leaseToken === null && runtime.leaseExpiresAt === null) ||
          (runtime.leaseExpiresAt !== null &&
            runtime.leaseExpiresAt <= new Date()));
      const failedHumanWait =
        !!runtime &&
        runtime.executionState === AGENT_EXECUTION_STATES.FAILED &&
        !runtime.leaseToken &&
        inHumanWaitLifecycle;
      const recoveredHumanWait = orphanedHumanWait || failedHumanWait;
      const awaitingHuman =
        recoveredHumanWait ||
        runtime?.executionState === AGENT_EXECUTION_STATES.INTERRUPTED;

      let reviewOriginCheckpointId: string | null = null;
      if (
        failedHumanWait &&
        runtime.currentExecutionId &&
        row.checkpointId &&
        row.checkpointId !== runtime.checkpointId
      ) {
        const turnDelegate = (
          tx as unknown as {
            assessmentRuntimeTurn?: {
              findUnique?: (args: {
                where: { id: string };
                select: {
                  assessmentId: boolean;
                  threadId: boolean;
                  contextJson: boolean;
                };
              }) => Promise<{
                assessmentId: string;
                threadId: string;
                contextJson: unknown;
              } | null>;
            };
          }
        ).assessmentRuntimeTurn;
        const turn = turnDelegate?.findUnique
          ? await turnDelegate.findUnique({
              where: { id: runtime.currentExecutionId },
              select: {
                assessmentId: true,
                threadId: true,
                contextJson: true,
              },
            })
          : null;
        const contextJson =
          turn?.contextJson &&
          typeof turn.contextJson === "object" &&
          !Array.isArray(turn.contextJson)
            ? (turn.contextJson as Record<string, unknown>)
            : null;
        const review =
          contextJson?.humanAnswerReview &&
          typeof contextJson.humanAnswerReview === "object" &&
          !Array.isArray(contextJson.humanAnswerReview)
            ? (contextJson.humanAnswerReview as Record<string, unknown>)
            : null;
        if (
          turn?.assessmentId === input.assessmentId &&
          turn.threadId === row.threadId &&
          typeof review?.checkpointId === "string" &&
          review.checkpointId === row.checkpointId
        ) {
          reviewOriginCheckpointId = review.checkpointId;
        }
      }

      const checkpointMatched =
        Boolean(
          row.checkpointId && row.checkpointId === runtime?.checkpointId,
        ) ||
        Boolean(
          reviewOriginCheckpointId &&
          row.checkpointId === reviewOriginCheckpointId,
        ) ||
        (recoveredHumanWait && !row.checkpointId);

      if (
        !runtime ||
        runtime.threadId !== row.threadId ||
        !checkpointMatched ||
        !(
          awaitingHuman ||
          runtime.executionState === AGENT_EXECUTION_STATES.PAUSED
        )
      ) {
        throw reject(ASSESSMENT_DOMAIN_ERROR_CODES.CHECKPOINT_INVALID);
      }
      const answer = input.request.doesNotKnow ? null : input.request.answer;
      // Validate submitted IDs against the frozen options before writing any evidence.
      // The advisory option plays no role in acceptance or answer attribution.
      const choices = z
        .array(z.object({ value: z.string(), label: z.string() }))
        .parse(row.choices);
      // Stored requests can have no choices. The customer then gets true/false for BOOLEAN
      // and free text for MULTI_SELECT, so accept exactly those answers.
      const offeredValues =
        row.controlType === HUMAN_RESOLUTION_CONTROL_TYPES.BOOLEAN &&
        choices.length === 0
          ? Object.values<string>(HUMAN_RESOLUTION_BOOLEAN_VALUES)
          : choices.map((choice) => choice.value);
      const multiSelect =
        row.controlType === HUMAN_RESOLUTION_CONTROL_TYPES.MULTI_SELECT &&
        choices.length > 0;
      const selectedValues =
        answer === null
          ? []
          : multiSelect
            ? answer.split(HUMAN_RESOLUTION_MULTI_SELECT_SEPARATOR)
            : [answer];
      const structured =
        multiSelect ||
        row.controlType === HUMAN_RESOLUTION_CONTROL_TYPES.SINGLE_SELECT ||
        row.controlType === HUMAN_RESOLUTION_CONTROL_TYPES.BOOLEAN;
      // Preserve exact option IDs and audit values. Only free-text interpretation uses canonical text.
      const safeAnswer =
        answer === null || structured ? answer : normalizeAnswerText(answer);
      // Visible labels can expand text. Reject before writes rather than exceed the existing fact contract.
      if (
        safeAnswer !== null &&
        (!safeAnswer.trim() ||
          safeAnswer.length > ASSESSMENT_DOMAIN_LIMITS.MAX_STATEMENT_LENGTH)
      ) {
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_ANSWER_INVALID,
          input.correlationId,
          { status: HttpStatus.UNPROCESSABLE_ENTITY },
        );
      }
      const selectedChoices = choices.filter((choice) =>
        selectedValues.includes(choice.value),
      );
      if (
        structured &&
        answer !== null &&
        (new Set(selectedValues).size !== selectedValues.length ||
          !selectedValues.every((value) => offeredValues.includes(value)))
      ) {
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_ANSWER_INVALID,
          input.correlationId,
          { status: HttpStatus.UNPROCESSABLE_ENTITY },
        );
      }
      let factId: string | null = null;
      let evidenceId: string | null = null;
      let caseRevision = pins.caseRevision;
      const requestRevision = row.requestRevision + 1;
      const selectedChoice = multiSelect ? null : (selectedChoices[0] ?? null);
      let normalizedAnswer: NormalizedFactNeedAnswer | null = null;
      let guardFailure: HumanFactGuardFailure | null =
        answer !== null
          ? inspectHumanFactAnswer(row.question, safeAnswer!, [])
          : null;
      if (answer !== null && row.factNeed && guardFailure === null) {
        try {
          normalizedAnswer = normalizeFactNeedAnswer(row.factNeed, safeAnswer!);
        } catch {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_ANSWER_INVALID,
            input.correlationId,
            { status: HttpStatus.UNPROCESSABLE_ENTITY },
          );
        }
      }
      const answerTopic = answer !== null ? topicOf(row.question) : null;
      if (answer !== null && answerTopic) {
        const priorRows = await tx.assessmentHumanRequest.findMany({
          where: {
            assessmentId: input.assessmentId,
            status: HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
            NOT: { requestId: row.requestId },
          },
          select: { question: true, answers: true },
        });
        const priorAnswers: Array<{ question: string; answer: string }> = [];
        for (const prior of priorRows) {
          const parsed = z
            .array(humanAnswerAuditSchema)
            .safeParse(prior.answers);
          if (!parsed.success) {
            throw problemException(
              ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
              input.correlationId,
              { status: HttpStatus.CONFLICT },
            );
          }
          for (const entry of parsed.data) {
            // A pending proposal remains in immutable history but must not
            // contradict the accepted correction on a resolved request.
            if (
              entry.answer !== null &&
              !entry.doesNotKnow &&
              entry.proposalStatus !==
                HUMAN_FACT_PROPOSAL_STATUSES.pendingReview
            ) {
              priorAnswers.push({
                question: prior.question,
                answer: normalizeAnswerText(entry.answer),
              });
            }
          }
        }
        guardFailure = inspectHumanFactAnswer(
          row.question,
          safeAnswer!,
          priorAnswers,
        );
      }
      const proposalId = answer !== null ? randomUUID() : null;
      const proposalStatus =
        answer === null
          ? null
          : guardFailure
            ? HUMAN_FACT_PROPOSAL_STATUSES.pendingReview
            : HUMAN_FACT_PROPOSAL_STATUSES.accepted;
      if (answer !== null && guardFailure === null) {
        caseRevision += 1;
        await tx.assessmentCase.update({
          where: { assessmentId: input.assessmentId },
          data: { caseRevision },
        });
        await this.invalidation.invalidateFinalReportInTx(
          tx,
          input.assessmentId,
        );
        evidenceId = randomUUID();
        const payload = {
          requestId: row.requestId,
          actorId: actor.id,
          // Evidence consumed by the agent uses canonical text; proposal and audit keep the submission.
          answer: safeAnswer,
          selectedChoice: selectedChoice
            ? { value: selectedChoice.value, label: selectedChoice.label }
            : null,
          controlType: row.controlType,
          normalizedAnswer,
          caseRevision,
          requestRevision,
        };
        await tx.assessmentEvidence.create({
          data: {
            evidenceId,
            assessmentId: input.assessmentId,
            type: ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER,
            repositoryCommit: pins.repositoryCommit,
            contentSha256: `sha256:${sha256Hex(canonicalJson(payload))}`,
            payload,
          },
        });
        factId = randomUUID();
        // Keep the original submission in the audit payload and expose the selected
        // labels as customer facts for the resumed investigation.
        const answerDisplay =
          selectedChoices.length > 0
            ? selectedChoices
                .map((choice) => `${choice.label} (${choice.value})`)
                .join(HUMAN_RESOLUTION_MULTI_SELECT_SEPARATOR)
            : safeAnswer;
        await tx.assessmentCaseFact.create({
          data: {
            factId,
            assessmentId: input.assessmentId,
            caseRevision,
            kind: ASSESSMENT_FACT_KINDS.FACT,
            authority: ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED,
            statement: `Customer answer: ${answerDisplay}\nAgent-authored question (context only): ${row.question}`,
          },
        });
        await tx.assessmentCaseFactEvidence.create({
          data: { assessmentId: input.assessmentId, factId, evidenceId },
        });
        if (row.factNeedId) {
          const resolved = await tx.assessmentFactNeed.updateMany({
            where: {
              factNeedId: row.factNeedId,
              assessmentId: input.assessmentId,
              status: AssessmentFactNeedStatus.OPEN,
            },
            data: {
              status: AssessmentFactNeedStatus.RESOLVED,
              resolvedFactId: factId,
              resolvedAt: new Date(),
            },
          });
          if (resolved.count !== 1) {
            throw problemException(
              ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_INVALID,
              input.correlationId,
              { status: HttpStatus.CONFLICT },
            );
          }
        }
        await this.events.appendInTx(tx, {
          assessmentId: input.assessmentId,
          correlationId: input.correlationId,
          eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.EVIDENCE_ACCEPTED,
          actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
          payload: {
            evidenceId,
            caseRevision,
          },
          auditActor: actor,
        });
      }
      if (answer !== null && proposalId && proposalStatus) {
        const proposalCheckpointId =
          row.checkpointId ?? runtime.checkpointId ?? row.threadId;
        await tx.assessmentHumanFactProposal.create({
          data: {
            proposalId,
            assessmentId: input.assessmentId,
            requestId: row.requestId,
            factNeedId: row.factNeedId,
            caseRevision,
            requestRevision,
            checkpointId: proposalCheckpointId,
            idempotencyKey: input.request.idempotencyKey,
            requestDigest,
            actorId: actor.id,
            rawAnswer: {
              answer,
              selectedChoice: selectedChoice
                ? {
                    value: selectedChoice.value,
                    label: selectedChoice.label,
                  }
                : null,
              controlType: row.controlType,
            },
            ...(normalizedAnswer ? { normalizedAnswer } : {}),
            status: proposalStatus,
            guardFailure,
            acceptedEvidenceId: evidenceId,
            acceptedFactId: factId,
          },
        });
      }
      const status =
        answer !== null && guardFailure === null
          ? HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED
          : HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN;
      await tx.assessmentHumanRequest.update({
        where: { requestId: row.requestId },
        data: {
          requestRevision,
          status,
          answers: [
            ...answers,
            {
              idempotencyKey: input.request.idempotencyKey,
              requestDigest,
              actorId: actor.id,
              answeredAt: new Date().toISOString(),
              caseRevision,
              requestRevision,
              doesNotKnow: answer === null,
              answer,
              normalizedAnswer,
              selectedChoice: selectedChoice
                ? { value: selectedChoice.value, label: selectedChoice.label }
                : null,
              ...(row.checkpointId ? { checkpointId: row.checkpointId } : {}),
              ...(proposalId ? { proposalId } : {}),
              ...(proposalStatus ? { proposalStatus } : {}),
              ...(guardFailure ? { guardFailure } : {}),
            },
          ],
          ...(factId ? { resolvedFactId: factId, resolvedAt: new Date() } : {}),
        },
      });
      if (factId) {
        for (const dependency of activeDependencies) {
          const remaining = await tx.assessmentHumanRequestDependency.count({
            where: {
              assessmentId: input.assessmentId,
              assessmentRuleId: dependency.assessmentRuleId,
              request: { status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN },
            },
          });
          if (remaining === 0) {
            await tx.assessmentDecisionCoverage.updateMany({
              where: {
                assessmentId: input.assessmentId,
                assessmentRuleId: dependency.assessmentRuleId,
                resolutionState: DECISION_RESOLUTION_STATES.WAITING_FOR_INPUT,
              },
              data: {
                resolutionState: DECISION_RESOLUTION_STATES.INVESTIGATING,
              },
            });
          }
        }
      }
      if (factId) {
        await this.events.appendInTx(tx, {
          assessmentId: input.assessmentId,
          correlationId: input.correlationId,
          eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.HUMAN_RESOLUTION_CHANGED,
          actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
          payload: {
            requestId: row.requestId,
            fromStatus: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
            toStatus: status,
            caseRevision,
          },
          auditActor: actor,
        });
        // Why: Close the associated HITL notification and clear unread state when an accepted fact resolves the HumanRequest.
        // How: Leaves `doesNotKnow` and pending-proposal answers OPEN/unread, while terminal resolution marks null `readAt` as read and preserves prior `readAt`.
        // Invariant: Notification resolution and read synchronization participate atomically in the answer transaction.
        await this.notificationLifecycle?.syncHumanRequestResolutionInTx(tx, {
          assessmentId: input.assessmentId,
          humanRequestIds: [row.requestId],
          toResolutionState: NOTIFICATION_RESOLUTION_STATES.resolved,
          resolvedAt: new Date(),
        });
      }
      await this.audit.writeInTx(
        {
          eventType: ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.HUMAN_ANSWER_RECORDED,
          actorId: actor.id,
          actor,
          assessmentId: input.assessmentId,
          resourceType: AUDIT_RESOURCE_TYPES.assessment,
          resourceId: input.assessmentId,
          decision: AUDIT_DECISIONS.allow,
          correlationId: input.correlationId,
          redactionStatus: AUDIT_REDACTION_STATUSES.none,
          payload: {
            requestId: row.requestId,
            requestRevision,
            caseRevision,
            doesNotKnow: answer === null,
            proposalStatus,
            guardFailure,
          },
        },
        tx,
      );
      let resumed = false;
      const openCount = await tx.assessmentHumanRequest.count({
        where: {
          ...humanRequestWhere,
          status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
        },
      });
      const resolvedHumanBlocker =
        assessment.lifecycleState === ASSESSMENT_LIFECYCLE_STATES.BLOCKED &&
        blocker.success &&
        blocker.data.reason === BLOCKER_REASONS.HUMAN_FACT_UNRESOLVABLE &&
        (await tx.assessmentHumanRequest.count({
          where: {
            ...humanRequestWhere,
            requestId: blocker.data.reference.humanResolutionRequestId,
            status: HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
          },
        })) === 1;
      const checkpointKeySegment =
        reviewOriginCheckpointId ?? runtime.checkpointId ?? "unbound";
      const recoveryKeySuffix = recoveredHumanWait
        ? `:recovered:${requestRevision}`
        : "";
      if (
        factId &&
        openCount === 0 &&
        (assessment.lifecycleState ===
          ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN ||
          resolvedHumanBlocker) &&
        awaitingHuman
      ) {
        await this.coordinator.transitionVerifiedInTx(
          {
            assessmentId: input.assessmentId,
            expectedRevision: assessment.lifecycleRevision!,
            toState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
            correlationId: input.correlationId,
            actorId: actor.id,
          },
          tx,
          [
            AGENTIC_RUNTIME_TRANSITION_GUARDS.PINNED_RUNTIME_INPUTS_READY,
            AGENTIC_RUNTIME_TRANSITION_GUARDS.ALL_CHECKPOINT_BLOCKERS_RESOLVED,
            AGENTIC_RUNTIME_TRANSITION_GUARDS.SAME_ASSESSMENT_ROOT_THREAD,
            ...(resolvedHumanBlocker
              ? [
                  AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_NEW_RESOLVABLE_INPUT_ACCEPTED,
                ]
              : []),
          ],
          actor,
        );
        await this.outbox.enqueue(
          buildOutboxMessageInput({
            aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
            aggregateId: input.assessmentId,
            assessmentId: input.assessmentId,
            eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
            correlationId: input.correlationId,
            causationId: input.correlationId,
            actor,
            result: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
            redactionStatus: AUDIT_REDACTION_STATUSES.none,
            idempotencyKey: `human-resume:${input.assessmentId}:${checkpointKeySegment}${recoveryKeySuffix}`,
            payload: {
              assessmentId: input.assessmentId,
            },
          }),
          tx,
        );
        resumed = true;
      }
      if (
        !resumed &&
        openCount > 0 &&
        assessment.lifecycleState ===
          ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN &&
        awaitingHuman
      ) {
        const review = buildHumanAnswerReviewAuthorization(
          await tx.assessmentHumanRequest.findMany({
            where: {
              ...humanRequestWhere,
              status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
            },
          }),
          {
            assessmentId: input.assessmentId,
            threadId: runtime.threadId,
            checkpointId:
              reviewOriginCheckpointId ?? runtime.checkpointId ?? null,
          },
        );
        if (review) {
          await this.outbox.enqueue(
            buildOutboxMessageInput({
              aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
              aggregateId: input.assessmentId,
              assessmentId: input.assessmentId,
              eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
              correlationId: input.correlationId,
              causationId: input.correlationId,
              actor,
              result: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
              redactionStatus: AUDIT_REDACTION_STATUSES.none,
              idempotencyKey: `human-review:${input.assessmentId}:${checkpointKeySegment}${recoveryKeySuffix}`,
              payload: {
                assessmentId: input.assessmentId,
              },
            }),
            tx,
          );
          resumed = true;
        }
      }
      return {
        requestId: row.requestId,
        requestRevision,
        caseRevision,
        status,
        factId,
        resumed,
        replayed: false,
        ...(proposalId ? { proposalId } : {}),
        ...(proposalStatus ? { proposalStatus } : {}),
        ...(guardFailure ? { guardFailure } : {}),
      };
    });
  }
}
