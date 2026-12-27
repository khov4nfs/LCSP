import type { Prisma } from "@prisma/client";
import { advanceRiskPhase } from "../../services/assessment-risk-phase.js";
import {
  AGENTIC_RUNTIME_TRANSITION_GUARDS,
  ASSESSMENT_LIFECYCLE_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_COMPLETION_BLOCKER_CODES,
  RISK_PHASE_STATES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_AUDIT_STATUSES,
  assessmentCompletionGateResultSchema,
} from "@lcsp/contracts/assessment-domain";
import { AUDIT_ACTOR_IDS, AUDIT_ACTOR_TYPES } from "@lcsp/contracts/audit";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { AssessmentCompletionGate } from "../../services/assessment-completion-gate.service.js";
import { AssessmentLifecycleCoordinator } from "../../services/assessment-lifecycle-coordinator.service.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import { humanRequestScopeWhere } from "../../../infrastructure/persistence/assessment-human-request-scope.js";
import { RequestAssessmentFinalizationCommand } from "./request-assessment-finalization.command.js";

const ORCHESTRATOR = {
  id: AUDIT_ACTOR_IDS.assessmentOrchestrator,
  type: AUDIT_ACTOR_TYPES.service,
} as const;

@CommandHandler(RequestAssessmentFinalizationCommand)
export class RequestAssessmentFinalizationHandler implements ICommandHandler<RequestAssessmentFinalizationCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authority: AssessmentRuntimeAuthority,
    private readonly completionGate: AssessmentCompletionGate,
    private readonly coordinator: AssessmentLifecycleCoordinator,
  ) {}

  /**
   * Business purpose: Confirm completion of the authorized audit scope using persisted decisions.
   * Business rules:
   * - A selected request completes when every member has a currently supported validated decision and no open human blocker.
   * - An older decision is reusable only when its exact normalized dependency ledger is complete and its cited support still validates.
   * - A full request keeps the whole Rule Set completion gate and FINALIZING lifecycle transition.
   * Execution flow:
   * 1. Authorize the leased Root and load its request.
   * 2. Validate selected coverage and evidence or inspect full coverage.
   * 3. Complete the selected request or transition the full assessment when its gate has no blockers.
   * Failure cases:
   * - Missing, stale or unverified decisions return blockers; invalid leases reject transactionally.
   * Side effects:
   * - Updates selected request status or full lifecycle in one transaction; creates no fake decisions.
   */
  execute(command: RequestAssessmentFinalizationCommand) {
    /**
     * Business purpose: Close only the audit scope covered by current validated decisions.
     * Business rules:
     * - Require the active lease, pinned versions, resolved human dependencies and completed risk assessment.
     * Execution flow:
     * 1. Resolve the authorized scope and check shared questions.
     * 2. Inspect the pinned snapshot once and verify selected membership.
     * 3. Advance risk, then complete the request or enter full finalization.
     * Failure cases:
     * - Blockers preserve unfinished work. Exceptions roll back the transaction.
     * Side effects:
     * - Persists risk state, request completion or the lifecycle transition atomically.
     */
    const finalize = async (tx: Prisma.TransactionClient) => {
      const run = await this.authority.authorizeInTx(tx, {
        assessmentId: command.assessmentId,
        leaseToken: command.leaseToken,
        correlationId: command.correlationId,
        requireActive: false,
      });
      const auditRequest = run.auditRequestId
        ? await tx.assessmentRuleAuditRequest.findUnique({
            where: { requestId: run.auditRequestId },
            include: { rules: true },
          })
        : null;
      if (auditRequest?.scopeMode === RULE_AUDIT_SCOPE_MODES.SELECTED_RULES) {
        const blockers: Array<{
          code: (typeof ASSESSMENT_COMPLETION_BLOCKER_CODES)[keyof typeof ASSESSMENT_COMPLETION_BLOCKER_CODES];
          reference?: string;
        }> = [];
        const ruleIds = auditRequest.rules.map((item) => item.assessmentRuleId);
        const ruleIdSet = new Set(ruleIds);
        const open = await tx.assessmentHumanRequest.findMany({
          where: {
            ...humanRequestScopeWhere(command.assessmentId, ruleIds),
            status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
          },
          select: {
            assessmentRuleId: true,
            dependencies: { select: { assessmentRuleId: true } },
          },
        });
        for (const request of open) {
          const matchingRule = ruleIdSet.has(request.assessmentRuleId)
            ? request.assessmentRuleId
            : (request.dependencies.find((d) =>
                ruleIdSet.has(d.assessmentRuleId),
              )?.assessmentRuleId ?? request.assessmentRuleId);
          blockers.push({
            code: ASSESSMENT_COMPLETION_BLOCKER_CODES.OPEN_HUMAN_REQUEST,
            reference: matchingRule,
          });
        }
        if (blockers.length > 0) {
          return assessmentCompletionGateResultSchema.parse({
            lifecycleState: run.lifecycleState,
            blockers,
          });
        }
        // Why: Selected-rule audits must also persist statutory AI risk classification and per-finding
        // risk levels so partial/selected reports are complete without requiring full-rule-set finalization.
        // How: Run advanceRiskPhase against the partial snapshot (`allowPartial: true`) while keeping
        // lifecycleState ACTIVE so additional rules can still be audited later.
        const inspection = await this.completionGate.inspectInTx(
          tx,
          command.assessmentId,
          { allowPartial: true },
        );
        // Partial inspection omits stale decisions. Require every selected version
        // in that same validated snapshot before advancing its risk phase.
        const snapshot = inspection.snapshot;
        if (!snapshot) {
          return assessmentCompletionGateResultSchema.parse({
            lifecycleState: run.lifecycleState,
            blockers: inspection.blockers.length
              ? inspection.blockers
              : [
                  {
                    code: ASSESSMENT_COMPLETION_BLOCKER_CODES.DECISION_UNRESOLVED,
                  },
                ],
          });
        }
        const validated = new Map(
          snapshot.decisions.map(({ decision }) => [
            decision.assessmentRuleId,
            decision.assessmentRuleVersion,
          ]),
        );
        for (const item of auditRequest.rules) {
          if (
            snapshot.pins.ruleSetVersionId !== auditRequest.ruleSetVersionId ||
            validated.get(item.assessmentRuleId) !== item.assessmentRuleVersion
          ) {
            blockers.push({
              code: validated.has(item.assessmentRuleId)
                ? ASSESSMENT_COMPLETION_BLOCKER_CODES.STALE_DECISION
                : ASSESSMENT_COMPLETION_BLOCKER_CODES.DECISION_UNRESOLVED,
              reference: item.assessmentRuleId,
            });
          }
        }
        if (blockers.length)
          return assessmentCompletionGateResultSchema.parse({
            lifecycleState: run.lifecycleState,
            blockers,
          });
        const riskPhase = await advanceRiskPhase(
          tx,
          command.assessmentId,
          snapshot,
          command.request.riskAssessment,
        );
        if (riskPhase.state !== RISK_PHASE_STATES.COMPLETED) {
          return assessmentCompletionGateResultSchema.parse({
            lifecycleState: run.lifecycleState,
            riskPhase,
            blockers: [
              {
                code: ASSESSMENT_COMPLETION_BLOCKER_CODES.RISK_ASSESSMENT_REQUIRED,
              },
            ],
          });
        }
        if (auditRequest.status !== RULE_AUDIT_STATUSES.COMPLETED)
          await tx.assessmentRuleAuditRequest.update({
            where: { requestId: auditRequest.requestId },
            data: {
              status: RULE_AUDIT_STATUSES.COMPLETED,
              completedAt: new Date(),
            },
          });
        return assessmentCompletionGateResultSchema.parse({
          lifecycleState: run.lifecycleState,
          riskPhase,
          blockers: [],
        });
      }
      const inspection = await this.completionGate.inspectInTx(
        tx,
        command.assessmentId,
      );
      let lifecycleState = inspection.lifecycleState;
      if (
        inspection.blockers.length === 0 &&
        lifecycleState === ASSESSMENT_LIFECYCLE_STATES.ACTIVE
      ) {
        if (!inspection.snapshot)
          return assessmentCompletionGateResultSchema.parse({
            lifecycleState,
            blockers: [
              {
                code: ASSESSMENT_COMPLETION_BLOCKER_CODES.RISK_ASSESSMENT_REQUIRED,
              },
            ],
          });
        const riskPhase = await advanceRiskPhase(
          tx,
          command.assessmentId,
          inspection.snapshot,
          command.request.riskAssessment,
        );
        // Why: Enforce canonical risk-phase completion using the shared contract constant.
        if (riskPhase.state !== RISK_PHASE_STATES.COMPLETED)
          return assessmentCompletionGateResultSchema.parse({
            lifecycleState,
            riskPhase,
            blockers: [
              {
                code: ASSESSMENT_COMPLETION_BLOCKER_CODES.RISK_ASSESSMENT_REQUIRED,
              },
            ],
          });
        await this.coordinator.transitionVerifiedInTx(
          {
            assessmentId: command.assessmentId,
            expectedRevision: run.lifecycleRevision,
            toState: ASSESSMENT_LIFECYCLE_STATES.FINALIZING,
            correlationId: command.correlationId,
            actorId: ORCHESTRATOR.id,
          },
          tx,
          [AGENTIC_RUNTIME_TRANSITION_GUARDS.COMPLETION_GATE_ZERO_BLOCKERS],
          ORCHESTRATOR,
        );
        lifecycleState = ASSESSMENT_LIFECYCLE_STATES.FINALIZING;
        return assessmentCompletionGateResultSchema.parse({
          lifecycleState,
          riskPhase,
          blockers: [],
        });
      }
      return assessmentCompletionGateResultSchema.parse({
        lifecycleState,
        blockers: inspection.blockers,
      });
    };
    // Bound the entire pinned audit like report submission, including lock waits.
    return this.prisma.$transaction(finalize, {
      timeout: 60_000,
      maxWait: 10_000,
    });
  }
}
