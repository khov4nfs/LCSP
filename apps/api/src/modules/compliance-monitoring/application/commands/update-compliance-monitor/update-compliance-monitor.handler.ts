import {
  COMPLIANCE_MONITORING_ERROR_CODES,
  budgetPolicySchema,
  type BudgetPolicy,
  type ComplianceMonitor,
} from "@lcsp/contracts/compliance-monitoring";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { Prisma } from "@prisma/client";

import {
  fromPrismaComplianceExecutionPolicy,
  toPrismaComplianceExecutionPolicy,
} from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import {
  CONSENT_ACTIONS,
  evaluateExecutionPolicy,
} from "../../../domain/monitor-policy.js";
import {
  MONITOR_INCLUDE,
  toComplianceMonitorView,
} from "../../shared/compliance-monitor.mapper.js";
import { monitoringProblem } from "../../shared/monitor-problems.js";
import { UpdateComplianceMonitorCommand } from "./update-compliance-monitor.command.js";

@CommandHandler(UpdateComplianceMonitorCommand)
export class UpdateComplianceMonitorHandler implements ICommandHandler<UpdateComplianceMonitorCommand> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Let a customer change how a monitor reacts (policy, budget, scope) without losing a concurrent
   * change made from another tab, and without ever enabling automatic spending by accident.
   * Business rules:
   * - Only the owner of the monitor may change it; another owner's monitor looks missing (404).
   * - The client must send the `updatedAt` it last read; a different stored value means someone else changed the
   *   monitor first and the update is refused (409), so nothing is silently overwritten.
   * - Moving to AUTO_REASSESS re-asserts consent (`consentToAutoReassess: true`, stamped by the server) and needs a
   *   budget policy; leaving AUTO_REASSESS forgets the consent; a standing consent survives budget-only changes.
   * - Monitored repositories, the baseline and the pause state are not changed here.
   * Execution flow:
   * 1. Load the owner's monitor and compare the client's `updatedAt` with the stored one.
   * 2. Decide the resulting execution policy, consent and budget (pure decision).
   * 3. Apply only the supplied fields with a compare-and-set on `updatedAt`, then return the stored monitor.
   * Failure cases:
   * - MONITOR_NOT_FOUND (404); MONITOR_STALE (409, also when a concurrent write wins between read and write);
   *   AUTO_REASSESS_NOT_CONSENTED and BUDGET_POLICY_REQUIRED (422).
   * Side effects:
   * - Updates one monitor row in a transaction. Nothing else is written and no reassessment starts.
   */
  async execute(
    command: UpdateComplianceMonitorCommand,
  ): Promise<ComplianceMonitor> {
    const { ownerId, monitorId, input, correlationId } = command;
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.complianceMonitor.findFirst({
        where: { id: monitorId, ownerId },
        include: MONITOR_INCLUDE,
      });
      if (!row) {
        throw monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
          correlationId,
        );
      }
      if (row.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
        throw monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_STALE,
          correlationId,
        );
      }

      const previousPolicy = fromPrismaComplianceExecutionPolicy(
        row.executionPolicy,
      );
      const storedBudget: BudgetPolicy | null =
        row.budgetPolicy === null
          ? null
          : budgetPolicySchema.parse(row.budgetPolicy);
      const nextBudget =
        input.budgetPolicy === undefined ? storedBudget : input.budgetPolicy;
      const nextPolicy = input.executionPolicy ?? previousPolicy;
      const decision = evaluateExecutionPolicy({
        executionPolicy: nextPolicy,
        previousExecutionPolicy: previousPolicy,
        consentToAutoReassess: input.consentToAutoReassess,
        hasStandingConsent: row.autoReassessConsentedAt !== null,
        budgetPolicy: nextBudget,
      });
      if (!decision.ok) throw monitoringProblem(decision.code, correlationId);

      const applied = await tx.complianceMonitor.updateMany({
        where: { id: monitorId, ownerId, updatedAt: row.updatedAt },
        data: {
          executionPolicy: toPrismaComplianceExecutionPolicy(nextPolicy),
          budgetPolicy: nextBudget ?? Prisma.DbNull,
          ...(decision.consent === CONSENT_ACTIONS.STAMP
            ? { autoReassessConsentedAt: new Date() }
            : {}),
          ...(decision.consent === CONSENT_ACTIONS.CLEAR
            ? { autoReassessConsentedAt: null }
            : {}),
          ...(input.legalScopePolicy === undefined
            ? {}
            : { legalScopePolicy: input.legalScopePolicy }),
          ...(input.monitorGitChanges === undefined
            ? {}
            : { monitorGitChanges: input.monitorGitChanges }),
          ...(input.monitorLegalChanges === undefined
            ? {}
            : { monitorLegalChanges: input.monitorLegalChanges }),
        },
      });
      if (applied.count !== 1) {
        throw monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_STALE,
          correlationId,
        );
      }
      const updated = await tx.complianceMonitor.findFirstOrThrow({
        where: { id: monitorId, ownerId },
        include: MONITOR_INCLUDE,
      });
      return toComplianceMonitorView(updated);
    });
  }
}
