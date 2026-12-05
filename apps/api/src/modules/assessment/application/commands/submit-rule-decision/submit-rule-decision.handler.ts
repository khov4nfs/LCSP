import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  DECISION_RESOLUTION_STATES,
  decisionDependencyIds,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  ruleDecisionSchema,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import { HttpStatus } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { randomUUID } from "node:crypto";
import { AuditWriterService } from "../../../../../platform/audit/audit-writer.service.js";
import { evaluateRuleDecisionGate } from "../../../domain/autonomous-decision-gate.js";
import { canonicalJson, sha256Hex } from "../../../domain/domain-ids.js";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import {
  AssessmentCaseSupport,
  ROOT_AUDIT_ACTOR,
} from "../../../infrastructure/persistence/assessment-case-support.service.js";
import { humanRequestScopeWhere } from "../../../infrastructure/persistence/assessment-human-request-scope.js";
import { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import {
  SubmitRuleDecisionCommand,
  type SubmitRuleDecisionResult,
} from "./submit-rule-decision.command.js";

@CommandHandler(SubmitRuleDecisionCommand)
export class SubmitRuleDecisionHandler implements ICommandHandler<SubmitRuleDecisionCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authority: AssessmentRuntimeAuthority,
    private readonly support: AssessmentCaseSupport,
    private readonly events: AssessmentEventAppender,
    private readonly audit: AuditWriterService,
  ) {}

  /**
   * Business purpose: Accept one Root-authored rule decision only when its current case and source authority validate.
   *
   * Business rules:
   * - The leased Root owns the semantic finding; pins, source-addressed scope, references and revisions must validate.
   * - A selected request authorizes writes only for its immutable members; prior coverage and replay keys cannot widen that set.
   * - Exact native replays retain their original identity but cannot bypass current validation or revive invalidated work.
   *
   * Execution flow:
   * 1. Authorize and lock the case, then verify replay identity and current validation context.
   * 2. Return an eligible replay, or compare revisions and atomically persist the next decision, its exact support dependency ledger, and coverage.
   * 3. Append domain and audit records for a newly accepted effect.
   *
   * Failure cases:
   * - Invalid authority, conflicting idempotency, stale revisions or unsupported references reject without partial writes.
   *
   * Side effects:
   * - New decisions supersede prior accepted records and update immutable dependency edges, coverage, events, and audit in one transaction; valid replays write nothing.
   */
  async execute(
    input: SubmitRuleDecisionCommand,
  ): Promise<SubmitRuleDecisionResult> {
    const request = input.request;
    const decision: RuleDecision = ruleDecisionSchema.parse(request.decision);
    const requestDigest = sha256Hex(canonicalJson(request));
    return this.prisma.$transaction(async (tx) => {
      const run = await this.authority.authorizeInTx(tx, input);
      await this.authority.requireSelectedRuleMembershipInTx(
        tx,
        run,
        decision.assessmentRuleId,
        input.correlationId,
      );
      const pins = await this.support.loadPins(
        tx,
        input.assessmentId,
        input.correlationId,
        true,
      );
      await this.support.lockCase(tx, input.assessmentId);

      const replay = await tx.assessmentRuleDecision.findUnique({
        where: {
          assessmentId_idempotencyKey: {
            assessmentId: input.assessmentId,
            idempotencyKey: request.idempotencyKey,
          },
        },
      });
      if (replay) {
        // Native tool replay reloads the current revision. The immutable semantic packet,
        // rather than its pre-write CAS value, identifies the already accepted effect.
        if (canonicalJson(replay.decision) !== canonicalJson(decision)) {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.IDEMPOTENCY_CONFLICT,
            input.correlationId,
            { status: HttpStatus.CONFLICT },
          );
        }
        if (replay.state !== ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED) {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
            input.correlationId,
            { status: HttpStatus.CONFLICT },
          );
        }
        // A stored effect is still historical truth, but must satisfy current pins and validation
        // before native replay presents it as a currently supported decision.
      }

      const coverage = await this.support.requireCoverage(
        tx,
        input.assessmentId,
        decision.assessmentRuleId,
        input.correlationId,
      );
      if (
        coverage.resolutionState ===
        DECISION_RESOLUTION_STATES.WAITING_FOR_INPUT
      ) {
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
          input.correlationId,
          { status: HttpStatus.CONFLICT },
        );
      }
      const openHumanDependency = await tx.assessmentHumanRequest.findFirst({
        where: {
          ...humanRequestScopeWhere(input.assessmentId, [
            decision.assessmentRuleId,
          ]),
          status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
        },
        select: { requestId: true },
      });
      if (openHumanDependency) {
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
          input.correlationId,
          { status: HttpStatus.CONFLICT },
        );
      }
      const auditMember = run.auditRequestId
        ? await tx.assessmentRuleAuditItem.findUnique({
            where: {
              requestId_assessmentRuleId: {
                requestId: run.auditRequestId,
                assessmentRuleId: decision.assessmentRuleId,
              },
            },
            select: { reusedDecisionId: true },
          })
        : null;
      if (
        auditMember?.reusedDecisionId != null &&
        auditMember.reusedDecisionId === coverage.currentDecisionId &&
        !replay
      ) {
        const reusedDecision = await tx.assessmentRuleDecision.findUnique({
          where: { decisionId: auditMember.reusedDecisionId },
          select: { state: true },
        });
        if (
          coverage.resolutionState === DECISION_RESOLUTION_STATES.RESOLVED &&
          reusedDecision?.state === ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED
        ) {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
            input.correlationId,
            { status: HttpStatus.CONFLICT },
          );
        }
      }
      const context = await this.support.buildValidationContext(tx, {
        assessmentId: input.assessmentId,
        pins,
        decision,
      });
      // Why: Enforce the Server-Owned Autonomous Decision Gate (Task 03) on every rule decision.
      // How: Reject structural/pin/semantic failures with 422, and persist honest sufficiency &
      // counterevidence trace status derived from server-owned records (never optimistic defaults).
      const gateResult = evaluateRuleDecisionGate(decision, context);
      if (
        gateResult.validationFailures.length > 0 ||
        gateResult.semanticFailures.length > 0
      ) {
        const failureTokens = [
          ...gateResult.validationFailures.map(
            (failure) => `${failure.code}:${failure.ref}`,
          ),
          ...gateResult.semanticFailures,
        ];
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_VALIDATION_FAILED,
          input.correlationId,
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            // Meta values are scalar; each entry is "<FAILURE_CODE>:<ref>".
            meta: {
              failures: failureTokens.join(",").slice(0, 2000),
            },
          },
        );
      }

      if (replay) {
        return {
          decisionId: replay.decisionId,
          decisionRevision: replay.decisionRevision,
          replayed: true,
        };
      }

      const previous = await tx.assessmentRuleDecision.findFirst({
        where: {
          assessmentId: input.assessmentId,
          assessmentRuleId: decision.assessmentRuleId,
          scopeId: decision.scopeId,
        },
        orderBy: { decisionRevision: "desc" },
        select: { decisionId: true, decisionRevision: true, state: true },
      });
      const latestRevision = previous?.decisionRevision ?? 0;
      if (request.expectedDecisionRevision !== latestRevision) {
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
          input.correlationId,
          {
            status: HttpStatus.CONFLICT,
            meta: { currentDecisionRevision: latestRevision },
          },
        );
      }
      if (previous?.state === ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED) {
        await tx.assessmentRuleDecision.update({
          where: { decisionId: previous.decisionId },
          data: {
            state: ASSESSMENT_DECISION_RECORD_STATES.SUPERSEDED,
            supersededAt: new Date(),
          },
        });
      }
      const decisionId = randomUUID();
      const decisionRevision = latestRevision + 1;
      const dependencies = decisionDependencyIds(decision);
      await tx.assessmentRuleDecision.create({
        data: {
          decisionId,
          assessmentId: input.assessmentId,
          auditRequestId: run.auditRequestId,
          ruleSetVersionId: pins.ruleSetVersionId,
          assessmentRuleId: decision.assessmentRuleId,
          assessmentRuleVersion: decision.assessmentRuleVersion,
          scopeId: decision.scopeId,
          decisionRevision,
          applicability: decision.applicability,
          compliance: decision.compliance,
          repositoryCommit: pins.repositoryCommit,
          repositorySetDigest: pins.repositorySetDigest,
          caseRevision: pins.caseRevision,
          idempotencyKey: request.idempotencyKey,
          requestDigest,
          decision: decision,
          dependencyGraphComplete: true,
        },
      });
      if (dependencies.evidenceIds.length > 0) {
        await tx.assessmentDecisionEvidenceDependency.createMany({
          data: dependencies.evidenceIds.map((evidenceId) => ({
            assessmentId: input.assessmentId,
            decisionId,
            evidenceId,
          })),
        });
      }
      if (dependencies.factIds.length > 0) {
        await tx.assessmentDecisionFactDependency.createMany({
          data: dependencies.factIds.map((factId) => ({
            assessmentId: input.assessmentId,
            decisionId,
            factId,
          })),
        });
      }
      // Why: Persist an independently queryable DecisionTraceRecord (Task 14) alongside the decision.
      // How: Insert into AssessmentDecisionTrace inside the same transaction when the delegate is present.
      const traceDelegate = (
        tx as {
          assessmentDecisionTrace?: {
            create: (args: {
              data: Record<string, unknown>;
            }) => Promise<unknown>;
          };
        }
      ).assessmentDecisionTrace;
      if (traceDelegate?.create) {
        await traceDelegate.create({
          data: {
            traceId: randomUUID(),
            assessmentId: input.assessmentId,
            decisionId,
            ...gateResult.traceRecord,
          },
        });
      }
      await this.support.advanceCoverageToResolved(tx, {
        assessmentId: input.assessmentId,
        assessmentRuleId: decision.assessmentRuleId,
        from: coverage.resolutionState,
        decisionId,
        decisionRevision,
      });
      await this.events.appendInTx(tx, {
        assessmentId: input.assessmentId,
        correlationId: input.correlationId,
        eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.DECISION_ACCEPTED,
        actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
        executionId: run.executionId,
        payload: {
          decisionId,
          assessmentRuleId: decision.assessmentRuleId,
          decisionRevision,
        },
        auditActor: ROOT_AUDIT_ACTOR,
      });
      await this.audit.writeInTx(
        {
          eventType: ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.RULE_DECISION_ACCEPTED,
          actorId: ROOT_AUDIT_ACTOR.id,
          actor: ROOT_AUDIT_ACTOR,
          assessmentId: input.assessmentId,
          resourceType: AUDIT_RESOURCE_TYPES.assessment,
          resourceId: input.assessmentId,
          decision: AUDIT_DECISIONS.allow,
          correlationId: input.correlationId,
          redactionStatus: AUDIT_REDACTION_STATUSES.none,
          payload: {
            decisionId,
            assessmentRuleId: decision.assessmentRuleId,
            decisionRevision,
            applicability: decision.applicability,
            decisionTrace: gateResult.traceRecord,
          },
        },
        tx,
      );
      return { decisionId, decisionRevision, replayed: false };
    });
  }
}
