import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  decisionDependencyIds,
  type DecisionResolutionState,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  type DecisionExecutionMethod,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_ACTOR_IDS,
  AUDIT_ACTOR_TYPES,
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import { HttpStatus } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import type { AuditWriterService } from "../../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import type { AutonomousDecisionGateResult } from "../../../domain/autonomous-decision-gate.js";
import {
  ROOT_AUDIT_ACTOR,
  type AssessmentCaseSupport,
  type PinnedCase,
} from "../../../infrastructure/persistence/assessment-case-support.service.js";
import type { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";

// Server revalidation has its own audit actor because there is no leased Root for this write.
export const DECISION_REUSE_AUDIT_ACTOR = {
  id: AUDIT_ACTOR_IDS.assessmentOrchestrator,
  type: AUDIT_ACTOR_TYPES.service,
} as const;

interface RecordAcceptedDecision {
  assessmentId: string;
  correlationId: string;
  auditRequestId: string | null;
  pins: Pick<
    PinnedCase,
    | "ruleSetVersionId"
    | "repositoryCommit"
    | "repositorySetDigest"
    | "caseRevision"
  >;
  decision: RuleDecision;
  requestDigest: string;
  idempotencyKey: string;
  expectedDecisionRevision: number;
  gateResult: AutonomousDecisionGateResult;
  coverageState: DecisionResolutionState;
  executionId?: string;
  provenance?: {
    derivedFromDecisionId: string;
    executionMethod: DecisionExecutionMethod;
    validationReceiptId: string;
  };
}

export class RuleDecisionRecorder {
  constructor(
    private readonly support: AssessmentCaseSupport,
    private readonly events: AssessmentEventAppender,
    private readonly audit: AuditWriterService,
  ) {}

  /**
   * Business purpose: Persist an accepted decision with the same integrity records for Root and reassessment.
   * Business rules:
   * - The caller has locked the assessment case, authorized the write and evaluated the current gate.
   * Execution flow:
   * 1. Verify the accepted gate and caller's revision, then supersede any previous accepted decision.
   * 2. Write the decision, exact dependencies and trace, resolve coverage, then emit event and audit records.
   * Failure cases:
   * - A rejected gate or stale revision fails before writes. Later failures roll back the enclosing transaction.
   * Side effects:
   * - All records are written in the supplied transaction for the target assessment.
   */
  async recordAcceptedInTx(
    tx: Prisma.TransactionClient,
    input: RecordAcceptedDecision,
  ) {
    const { decision, pins, gateResult } = input;
    if (!gateResult.accepted) {
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_VALIDATION_FAILED,
        input.correlationId,
        { status: HttpStatus.UNPROCESSABLE_ENTITY },
      );
    }
    const actor = input.provenance
      ? DECISION_REUSE_AUDIT_ACTOR
      : ROOT_AUDIT_ACTOR;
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
    if (input.expectedDecisionRevision !== latestRevision) {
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
        where: {
          decisionId: previous.decisionId,
          assessmentId: input.assessmentId,
        },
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
        auditRequestId: input.auditRequestId,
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
        idempotencyKey: input.idempotencyKey,
        requestDigest: input.requestDigest,
        decision: decision,
        dependencyGraphComplete: true,
        // Ordinary Root decisions use the database default. Reuse supplies immutable lineage.
        ...input.provenance,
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
    // Why: Ensure accepted decisions and their verification traces are transactionally consistent (Req 4).
    // How: Persist AssessmentDecisionTrace unconditionally inside the same transaction.
    await tx.assessmentDecisionTrace.create({
      data: {
        traceId: randomUUID(),
        assessmentId: input.assessmentId,
        decisionId,
        ...gateResult.traceRecord,
      },
    });
    await this.support.advanceCoverageToResolved(tx, {
      assessmentId: input.assessmentId,
      assessmentRuleId: decision.assessmentRuleId,
      from: input.coverageState,
      decisionId,
      decisionRevision,
    });
    await this.events.appendInTx(tx, {
      assessmentId: input.assessmentId,
      correlationId: input.correlationId,
      eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.DECISION_ACCEPTED,
      actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
      ...(input.executionId ? { executionId: input.executionId } : {}),
      payload: {
        decisionId,
        assessmentRuleId: decision.assessmentRuleId,
        decisionRevision,
      },
      auditActor: actor,
    });
    await this.audit.writeInTx(
      {
        eventType: ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.RULE_DECISION_ACCEPTED,
        actorId: actor.id,
        actor: actor,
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
    return { decisionId, decisionRevision };
  }
}
