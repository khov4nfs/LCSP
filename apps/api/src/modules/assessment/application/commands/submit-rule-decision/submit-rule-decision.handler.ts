import {
  DECISION_RESOLUTION_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  decisionDependencyIds,
  ruleDecisionSchema,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
} from "@lcsp/contracts/assessment-domain";
import { HttpStatus } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { AuditWriterService } from "../../../../../platform/audit/audit-writer.service.js";
import { evaluateRuleDecisionGate } from "../../../domain/autonomous-decision-gate.js";
import { canonicalJson, sha256Hex } from "../../../domain/domain-ids.js";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { AssessmentCaseSupport } from "../../../infrastructure/persistence/assessment-case-support.service.js";
import { humanRequestScopeWhere } from "../../../infrastructure/persistence/assessment-human-request-scope.js";
import { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import {
  SubmitRuleDecisionCommand,
  type SubmitRuleDecisionResult,
} from "./submit-rule-decision.command.js";

import { RuleDecisionRecorder } from "./rule-decision-recorder.js";

@CommandHandler(SubmitRuleDecisionCommand)
export class SubmitRuleDecisionHandler implements ICommandHandler<SubmitRuleDecisionCommand> {
  private readonly recorder: RuleDecisionRecorder;

  constructor(
    private readonly prisma: PrismaService,
    private readonly authority: AssessmentRuntimeAuthority,
    private readonly support: AssessmentCaseSupport,
    events: AssessmentEventAppender,
    audit: AuditWriterService,
  ) {
    this.recorder = new RuleDecisionRecorder(support, events, audit);
  }

  /**
   * Business purpose: Accept one Root-authored rule decision only when its current case and source authority validate.
   *
   * Business rules:
   * - The leased Root owns the semantic finding; pins, source-addressed scope, references and revisions must validate.
   * - A selected request authorizes writes only for its immutable members; prior coverage and replay keys cannot widen that set.
   * - Exact native replays retain their original identity but cannot bypass current validation or revive invalidated work.
   * - A rule the auditor concluded it cannot settle (INSUFFICIENT_EVIDENCE) is persisted only when the decision gate accepts it as a deferral backed by recorded search coverage; otherwise it is rejected like any unsupported decision.
   *
   * Execution flow:
   * 1. Authorize and lock the case, then verify replay identity and current validation context.
   * 2. Return an eligible replay, or delegate the next revision and its dependency, coverage and audit writes to the shared recorder.
   *
   * Failure cases:
   * - Invalid authority, conflicting idempotency, stale revisions or unsupported references reject without partial writes.
   *
   * Side effects:
   * - Replacing an accepted decision within the same audit requires a newly cited evidence or fact ID.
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
      // A fresh audit can reassess the same evidence. Within one audit,
      // rephrasing or rearranging citations cannot supersede an accepted result.
      if (
        !replay &&
        run.auditRequestId &&
        coverage.currentDecisionId &&
        coverage.resolutionState === DECISION_RESOLUTION_STATES.RESOLVED
      ) {
        const current = await tx.assessmentRuleDecision.findFirst({
          where: {
            decisionId: coverage.currentDecisionId,
            assessmentId: input.assessmentId,
            auditRequestId: run.auditRequestId,
            state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
          },
          select: { decision: true },
        });
        if (current) {
          const prior = ruleDecisionSchema.safeParse(current.decision);
          const next = decisionDependencyIds(decision);
          const previous = prior.success
            ? decisionDependencyIds(prior.data)
            : null;
          if (
            !previous ||
            (!next.evidenceIds.some(
              (id) => !previous.evidenceIds.includes(id),
            ) &&
              !next.factIds.some((id) => !previous.factIds.includes(id)))
          ) {
            throw problemException(
              ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
              input.correlationId,
              {
                status: HttpStatus.CONFLICT,
                meta: { reason: "NEW_DECISION_EVIDENCE_REQUIRED" },
              },
            );
          }
        }
      }
      const context = await this.support.buildValidationContext(tx, {
        assessmentId: input.assessmentId,
        pins,
        decision,
      });
      // Why: Enforce the Server-Owned Autonomous Decision Gate invariant (Req 1).
      // How: A decision with gateResult.accepted === false MUST NEVER be persisted as accepted,
      // advance coverage to RESOLVED, or emit DECISION_ACCEPTED.
      const gateResult = evaluateRuleDecisionGate(decision, context);
      if (!gateResult.accepted) {
        const failureTokens = [
          ...gateResult.validationFailures.map(
            (failure) => `${failure.code}:${failure.ref}`,
          ),
          ...gateResult.semanticFailures,
          ...gateResult.sufficiency.failedCriteria.map(
            (c) => `SUFFICIENCY_${c}`,
          ),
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

      // Both decision sources use the same domain writes after their own authorization and validation.
      const recorded = await this.recorder.recordAcceptedInTx(tx, {
        assessmentId: input.assessmentId,
        correlationId: input.correlationId,
        auditRequestId: run.auditRequestId,
        pins,
        decision,
        requestDigest,
        idempotencyKey: request.idempotencyKey,
        expectedDecisionRevision: request.expectedDecisionRevision,
        gateResult,
        coverageState: coverage.resolutionState,
        executionId: run.executionId,
      });
      return { ...recorded, replayed: false };
    });
  }
}
