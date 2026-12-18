import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  COMPLIANCE_FRESHNESS_REASONS,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITORING_ERROR_CODES,
  DEFAULT_LEGAL_SCOPE_POLICY,
  type ComplianceMonitor,
} from "@lcsp/contracts/compliance-monitoring";
import { HttpStatus } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { Prisma } from "@prisma/client";

import { toPrismaComplianceExecutionPolicy, toPrismaComplianceFreshnessStatus } from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { isReassessmentBaseEligibleInTx } from "../../../../assessment/application/services/reassessment-plan.service.js";
import {
  CONSENT_ACTIONS,
  evaluateExecutionPolicy,
  selectMonitoredRepositories,
  type BaselineRepositoryPin,
} from "../../../domain/monitor-policy.js";
import {
  MONITOR_INCLUDE,
  toComplianceMonitorView,
} from "../../shared/compliance-monitor.mapper.js";
import { monitoringProblem } from "../../shared/monitor-problems.js";
import { CreateComplianceMonitorCommand } from "./create-compliance-monitor.command.js";

/** Postgres unique-violation code surfaced by Prisma. */
const UNIQUE_VIOLATION = "P2002";

@CommandHandler(CreateComplianceMonitorCommand)
export class CreateComplianceMonitorHandler implements ICommandHandler<CreateComplianceMonitorCommand> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Let a customer subscribe a finished assessment to continuous compliance monitoring, so they
   * learn when the code or the law moves away from what was assessed, without ever re-running anything unasked.
   * Business rules:
   * - Only the owner of the baseline assessment may subscribe it; another owner's assessment looks missing (404).
   * - The baseline must be a valid reassessment base (finished, or active with a closed rule run) and have pinned
   *   repositories, otherwise 409 BASELINE_NOT_ELIGIBLE.
   * - Monitored repositories are taken from the baseline's pinned repositories (a subset is allowed); the branch is the
   *   caller's choice or the baseline snapshot's branch and is never the repository default branch.
   * - The policy defaults to NOTIFY_ONLY. AUTO_REASSESS needs an explicit `consentToAutoReassess: true` (the server
   *   stamps the consent time) and a budget policy with a monthly cap.
   * - There is at most one monitor per owner and baseline.
   * - A new monitor starts enabled with freshness CURRENT ("no material change observed"), never "compliant".
   * Execution flow:
   * 1. Validate the execution policy, consent and budget (pure decision).
   * 2. In one transaction lock the owner's baseline assessment and read its pinned repositories.
   * 3. Check eligibility, resolve the monitored repositories and branches, and reject a duplicate monitor.
   * 4. Create the monitor with its repository rows and return it in the contract shape.
   * Failure cases:
   * - ASSESSMENT_NOT_FOUND (404) for a missing or foreign baseline; BASELINE_NOT_ELIGIBLE (409);
   *   REPOSITORY_NOT_IN_BASELINE, BRANCH_REQUIRED, AUTO_REASSESS_NOT_CONSENTED, BUDGET_POLICY_REQUIRED (422);
   *   MONITOR_ALREADY_EXISTS (409, also when a concurrent request wins the unique index).
   * Side effects:
   * - Writes one monitor and its repository rows in a transaction. The baseline assessment is only locked, never changed;
   *   no provider is contacted and no reassessment starts.
   */
  async execute(
    command: CreateComplianceMonitorCommand,
  ): Promise<ComplianceMonitor> {
    const { ownerId, input, correlationId, now } = command;
    const budgetPolicy = input.budgetPolicy ?? null;
    const policy = evaluateExecutionPolicy({
      executionPolicy: input.executionPolicy,
      previousExecutionPolicy: null,
      consentToAutoReassess: input.consentToAutoReassess,
      hasStandingConsent: false,
      budgetPolicy,
    });
    if (!policy.ok) throw monitoringProblem(policy.code, correlationId);

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT 1 FROM "Assessment" WHERE "id" = ${input.baselineAssessmentId} AND "ownerId" = ${ownerId} FOR UPDATE`,
        );
        const baseline = await tx.assessment.findFirst({
          where: { id: input.baselineAssessmentId, ownerId },
          select: {
            lifecycleState: true,
            domainCase: {
              select: {
                auditMode: true,
                repositories: {
                  orderBy: { ordinal: "asc" },
                  select: {
                    repositoryKey: true,
                    connectionId: true,
                    repositoryFullName: true,
                    repositoryCommit: true,
                    snapshot: { select: { branch: true } },
                  },
                },
              },
            },
          },
        });
        if (!baseline) {
          throw problemException(
            ASSESSMENT_ERROR_CODES.notFound,
            correlationId,
            { status: HttpStatus.NOT_FOUND },
          );
        }
        const pins: BaselineRepositoryPin[] =
          baseline.domainCase?.repositories.map((pin) => ({
            repositoryKey: pin.repositoryKey,
            connectionId: pin.connectionId,
            repositoryFullName: pin.repositoryFullName,
            repositoryCommit: pin.repositoryCommit,
            snapshotBranch: pin.snapshot?.branch ?? null,
          })) ?? [];
        if (
          pins.length === 0 ||
          !(await isReassessmentBaseEligibleInTx(tx, {
            id: input.baselineAssessmentId,
            lifecycleState: baseline.lifecycleState,
            auditMode: baseline.domainCase?.auditMode,
          }))
        ) {
          throw monitoringProblem(
            COMPLIANCE_MONITORING_ERROR_CODES.BASELINE_NOT_ELIGIBLE,
            correlationId,
          );
        }
        const selection = selectMonitoredRepositories(
          pins,
          input.repositories,
        );
        if (!selection.ok) {
          throw monitoringProblem(selection.code, correlationId);
        }
        const existing = await tx.complianceMonitor.findFirst({
          where: { ownerId, baselineAssessmentId: input.baselineAssessmentId },
          select: { id: true },
        });
        if (existing) {
          throw monitoringProblem(
            COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_ALREADY_EXISTS,
            correlationId,
          );
        }
        const row = await tx.complianceMonitor.create({
          data: {
            ownerId,
            baselineAssessmentId: input.baselineAssessmentId,
            executionPolicy: toPrismaComplianceExecutionPolicy(
              input.executionPolicy,
            ),
            enabled: true,
            monitorGitChanges: input.monitorGitChanges,
            monitorLegalChanges: input.monitorLegalChanges,
            budgetPolicy: budgetPolicy ?? Prisma.DbNull,
            legalScopePolicy:
              input.legalScopePolicy ?? DEFAULT_LEGAL_SCOPE_POLICY,
            autoReassessConsentedAt:
              policy.consent === CONSENT_ACTIONS.STAMP ? now : null,
            freshnessStatus: toPrismaComplianceFreshnessStatus(
              COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
            ),
            freshnessReasons: [
              COMPLIANCE_FRESHNESS_REASONS.NO_MATERIAL_CHANGE_OBSERVED,
            ],
            freshnessEvaluatedAt: now,
            nextLegalCheckAt: now,
            repositories: {
              create: selection.repositories.map((repository) => ({
                repositoryKey: repository.repositoryKey,
                connectionId: repository.connectionId,
                repositoryFullName: repository.repositoryFullName,
                branch: repository.branch,
                baselineCommit: repository.baselineCommit,
                nextCheckAt: now,
              })),
            },
          },
          include: MONITOR_INCLUDE,
        });
        return toComplianceMonitorView(row);
      });
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === UNIQUE_VIOLATION
      ) {
        throw monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_ALREADY_EXISTS,
          correlationId,
        );
      }
      throw error;
    }
  }
}
