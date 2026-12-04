// Shared storage keeps observations separate from financial settlement authority.
import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
import { HUMAN_RESOLUTION_REQUEST_STATUSES } from "@lcsp/contracts/assessment";
import { AUTH_ACCOUNT_STATUSES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_ROOT_COMMAND_TYPES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  assessmentRootContextSchema,
  type AssessmentRootContext,
  WORKLOAD_SCOPES,
  evaluateBudgetAdmission,
  resolveConfiguredBudgetLimits,
  applyBudgetExtension,
  assessmentBudgetExtensionSchema,
  type AssessmentBudgetExtension,
  LEGACY_BUDGET_EXTENSION_ALLOWANCE,
} from "@lcsp/contracts/assessment-domain";
import { resolveResponseLanguage } from "@lcsp/contracts/shared/locale";
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import { HttpStatus } from "@nestjs/common";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";

import { Prisma } from "@prisma/client";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { AssessmentCaseSupport } from "../../../infrastructure/persistence/assessment-case-support.service.js";
import { humanRequestDependenciesOf } from "../../../infrastructure/persistence/assessment-human-request-dependencies.js";
import { factNeedViewOf } from "../../../infrastructure/persistence/assessment-fact-need.js";
import {
  humanRequestHasRuleInScope,
  humanRequestScopeWhere,
} from "../../../infrastructure/persistence/assessment-human-request-scope.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import { calculateConsecutiveTurnsWithoutProgress } from "../../services/assessment-progress-tracker.js";
import { GetRootContextQuery } from "./get-root-context.query.js";

function extractSavedLocale(data: unknown): string | undefined {
  if (typeof data === "string") {
    const trimmed = data.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return undefined;
  }
  const record = data as Record<string, unknown>;
  const raw =
    record.responseLanguage ??
    record.response_language ??
    record.locale ??
    record.language ??
    record.lcsp_locale;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

@QueryHandler(GetRootContextQuery)
export class GetRootContextHandler implements IQueryHandler<GetRootContextQuery> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authority: AssessmentRuntimeAuthority,
    private readonly support: AssessmentCaseSupport,
  ) {}

  /**
   * Business purpose: Give the leased Root pinned source scope, authorized rules and factual human feedback for its current audit.
   * Business rules:
   * - Selected membership comes from the assessment's immutable request; a missing selected request never widens to full scope.
   * - The source prefix comes from the immutable snapshot, and open human blockers must have a dependency in this audit.
   * - The context carries the whole pinned repository set and its digest so the Root can prove every cited repository
   *   is pinned; the scalar repository fields keep describing the primary repository for workers that predate the set.
   * - Human answer history remains separate from accepted facts; UNKNOWN grants no fact or compliance authority.
   * - Reconciles cumulative LLM usage against configured budget limits, evaluates admission, and applies versioned extensions in lineage order. An active Admin owner is metered without cumulative account limits; an Admin operating a customer assessment does not change the owner policy.
   * Execution flow:
   * 1. Authorize the Root and load immutable case pins and the exact selected request.
   * 2. Read authorized coverage, facts, evidence, scoped human dependencies and saved locale.
   * 3. Calculate cumulative usage, evaluate budget admission against effective limits with extensions, and return validated context.
   * Failure cases:
   * - Invalid lease, foreign or missing request, missing pins or malformed persisted data rejects without granting authority.
   * Side effects:
   * - May persist migrated legacy budget extension to blockerReference for controlled migration; otherwise read-only transaction.
   */
  async execute(input: GetRootContextQuery): Promise<AssessmentRootContext> {
    return this.prisma.$transaction(async (tx) => {
      const run = await this.authority.authorizeInTx(tx, {
        ...input,
        requireActive: false,
      });
      const pins = await this.support.loadPins(
        tx,
        input.assessmentId,
        input.correlationId,
      );
      const auditRequest = run.auditRequestId
        ? await tx.assessmentRuleAuditRequest.findUnique({
            where: { requestId: run.auditRequestId },
            include: { rules: { orderBy: { ordinal: "asc" } } },
          })
        : null;
      if (
        run.auditRequestId &&
        (!auditRequest ||
          auditRequest.assessmentId !== input.assessmentId ||
          auditRequest.rules.length === 0)
      )
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
          input.correlationId,
          { status: HttpStatus.FORBIDDEN },
        );
      const selectedRuleIds = auditRequest?.rules.map(
        (rule) => rule.assessmentRuleId,
      );
      const ruleScope = selectedRuleIds ?? null;
      const [
        coverage,
        facts,
        evidence,
        humanRequests,
        currentTurn,
        latestTurn,
        latestOutbox,
        latestEvent,
      ] = await Promise.all([
        tx.assessmentDecisionCoverage.findMany({
          where: { assessmentId: input.assessmentId },
          orderBy: { assessmentRuleId: "asc" },
        }),
        tx.assessmentCaseFact.findMany({
          where: { assessmentId: input.assessmentId },
          orderBy: { caseRevision: "asc" },
          include: { evidenceLinks: { select: { evidenceId: true } } },
        }),
        tx.assessmentEvidence.findMany({
          where: { assessmentId: input.assessmentId },
          orderBy: { createdAt: "asc" },
        }),
        tx.assessmentHumanRequest.findMany({
          where: {
            ...humanRequestScopeWhere(input.assessmentId, ruleScope),
            threadId: run.threadId,
          },
          include: { dependencies: true, factNeed: true },
          orderBy: { createdAt: "asc" },
        }),
        tx.assessmentRuntimeTurn?.findUnique
          ? tx.assessmentRuntimeTurn.findUnique({
              where: { id: run.executionId },
              select: { contextJson: true },
            })
          : Promise.resolve(null),
        tx.assessmentRuntimeTurn?.findFirst
          ? tx.assessmentRuntimeTurn.findFirst({
              where: {
                assessmentId: input.assessmentId,
                threadId: run.threadId,
              },
              orderBy: { createdAt: "desc" },
              select: { contextJson: true },
            })
          : Promise.resolve(null),
        tx.outboxMessage?.findFirst
          ? tx.outboxMessage.findFirst({
              where: {
                aggregateId: input.assessmentId,
                eventType: ASSESSMENT_ROOT_COMMAND_TYPES["ROOT_REQUESTED"],
              },
              orderBy: { createdAt: "desc" },
              select: { payload: true },
            })
          : Promise.resolve(null),
        tx.assessmentEvent?.findFirst
          ? tx.assessmentEvent.findFirst({
              where: {
                assessmentId: input.assessmentId,
                threadId: run.threadId,
              },
              orderBy: { sequence: "desc" },
              select: { payload: true },
            })
          : Promise.resolve(null),
      ]);

      const savedLocale =
        extractSavedLocale(input.responseLanguage) ??
        extractSavedLocale(currentTurn?.contextJson) ??
        extractSavedLocale(latestTurn?.contextJson) ??
        extractSavedLocale(latestOutbox?.payload) ??
        extractSavedLocale(latestEvent?.payload);

      const responseLanguage = resolveResponseLanguage(savedLocale);
      const scopedHumanRequests = humanRequests.filter((request) =>
        humanRequestHasRuleInScope(request, ruleScope),
      );

      const usageAggregate = tx.modelUsageReceipt?.aggregate
        ? await tx.modelUsageReceipt.aggregate({
            where: {
              recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY,
              assessmentId: input.assessmentId,
            },
            _sum: {
              inputTokens: true,
              outputTokens: true,
              totalTokens: true,
            },
            _count: {
              id: true,
            },
          })
        : null;

      const consecutiveTurnsWithoutProgress =
        await calculateConsecutiveTurnsWithoutProgress(tx, input.assessmentId);

      const blockerRef =
        run.blockerReference &&
        typeof run.blockerReference === "object" &&
        !Array.isArray(run.blockerReference)
          ? (run.blockerReference as Record<string, unknown>)
          : {};

      const rawExt = blockerRef.budgetExtension;
      const parsedExt =
        rawExt && typeof rawExt === "object"
          ? assessmentBudgetExtensionSchema.safeParse(rawExt)
          : null;
      const extension = parsedExt?.success ? parsedExt.data : null;

      const budgetExtended = blockerRef.budgetExtended === true;

      // Why: R2 retired `NO_PROGRESS_LIMIT_EXCEEDED` as an assessment blocker and removed
      // `overrideNoProgress`. Diagnostic `noProgressLimit` telemetry is resolved without overrides.
      // Why: An active Admin owner is metered without cumulative account quotas.
      // How: Read the authoritative owner after lease authorization; resolve only diagnostic
      // configuration for that owner, ignoring stale cumulative quota variables.
      // Invariants: Customer-owned assessments retain limits even if operated by an Admin;
      // provider admission, source pins, lease checks and usage recording remain unchanged.
      const assessment = await tx.assessment.findUnique({
        where: { id: input.assessmentId },
        select: { owner: { select: { role: true, accessStatus: true } } },
      });
      const adminMetered =
        assessment?.owner.role === AUTH_USER_ROLES.admin &&
        assessment.owner.accessStatus === AUTH_ACCOUNT_STATUSES.active;
      const baseLimits = resolveConfiguredBudgetLimits(
        adminMetered
          ? {
              LCSP_ASSESSMENT_NO_PROGRESS_LIMIT:
                process.env.LCSP_ASSESSMENT_NO_PROGRESS_LIMIT,
            }
          : process.env,
        WORKLOAD_SCOPES.ASSESSMENT_ROOT,
      );

      const cumulativeUsage = {
        modelCalls: usageAggregate?._count?.id ?? 0,
        inputTokens: Number(usageAggregate?._sum?.inputTokens ?? 0),
        outputTokens: Number(usageAggregate?._sum?.outputTokens ?? 0),
        totalTokens: Number(usageAggregate?._sum?.totalTokens ?? 0),
        consecutiveTurnsWithoutProgress,
      };

      // Collect all authorized extensions from versioned history and active extension
      const allExtensions: AssessmentBudgetExtension[] = [];
      const seenVersions = new Set<number>();

      if (Array.isArray(blockerRef.budgetExtensionHistory)) {
        for (const item of blockerRef.budgetExtensionHistory) {
          const parsed = assessmentBudgetExtensionSchema.safeParse(item);
          if (parsed.success && !seenVersions.has(parsed.data.version)) {
            seenVersions.add(parsed.data.version);
            allExtensions.push(parsed.data);
          }
        }
      }
      if (extension && !seenVersions.has(extension.version)) {
        seenVersions.add(extension.version);
        allExtensions.push(extension);
      }
      allExtensions.sort((a, b) => a.version - b.version);

      // Apply authoritative versioned budget extensions in version order
      let limits = baseLimits;
      for (const ext of allExtensions) {
        limits = applyBudgetExtension(limits, ext);
      }

      // Support legacy budgetExtended boolean by applying fixed auditable extension allowance
      // and persisting it to blockerReference for controlled migration (never dynamic usage+headroom)
      if (budgetExtended && allExtensions.length === 0) {
        limits = applyBudgetExtension(
          baseLimits,
          LEGACY_BUDGET_EXTENSION_ALLOWANCE,
        );
        const migratedBlocker: Prisma.InputJsonValue = {
          ...blockerRef,
          budgetExtension:
            LEGACY_BUDGET_EXTENSION_ALLOWANCE as unknown as Prisma.InputJsonObject,
        };
        await tx.assessment.update({
          where: { id: input.assessmentId },
          data: { blockerReference: migratedBlocker },
        });
      }

      const admission = evaluateBudgetAdmission(limits, cumulativeUsage);

      const budgetState = {
        workloadScope: WORKLOAD_SCOPES.ASSESSMENT_ROOT,
        limits,
        cumulativeUsage,
        status: admission.status,
      };

      return assessmentRootContextSchema.parse({
        assessmentId: input.assessmentId,
        threadId: run.threadId,
        lifecycleState: run.lifecycleState,
        lifecycleRevision: run.lifecycleRevision,
        caseRevision: pins.caseRevision,
        ruleSetVersionId: pins.ruleSetVersionId,
        repositorySnapshotId: pins.repositorySnapshotId,
        repositoryId: pins.repositoryId,
        repositoryScanJobId: pins.repositoryScanJobId,
        repositoryCommit: pins.repositoryCommit,
        sourcePathPrefix: pins.sourcePathPrefix,
        repositorySetDigest: pins.repositorySetDigest,
        repositories: pins.repositories,
        decisionScopeId: ASSESSMENT_DECISION_SCOPE,
        auditRequest: auditRequest
          ? {
              requestId: auditRequest.requestId,
              scopeMode: auditRequest.scopeMode,
              status: auditRequest.status,
              selectedRuleIds,
            }
          : null,
        coverage: coverage
          .filter(
            (row) =>
              !selectedRuleIds ||
              selectedRuleIds.includes(row.assessmentRuleId),
          )
          .map((row) => ({
            assessmentRuleId: row.assessmentRuleId,
            assessmentRuleVersion: row.assessmentRuleVersion,
            resolutionState: row.resolutionState,
            currentDecisionId: row.currentDecisionId,
            decisionRevision: row.decisionRevision,
          })),
        facts: facts.map((fact) => ({
          factId: fact.factId,
          assessmentId: fact.assessmentId,
          caseRevision: fact.caseRevision,
          kind: fact.kind,
          authority: fact.authority,
          state: fact.state,
          statement: fact.statement,
          evidenceIds: fact.evidenceLinks.map((link) => link.evidenceId),
          createdAt: fact.createdAt.toISOString(),
        })),
        evidence: evidence.map((row) => ({
          evidenceId: row.evidenceId,
          assessmentId: row.assessmentId,
          type: row.type,
          state: row.state,
          repositoryCommit: row.repositoryCommit,
          repositoryKey: row.repositoryKey ?? null,
          contentSha256: row.contentSha256,
          payload: row.payload as Record<string, unknown>,
          createdAt: row.createdAt.toISOString(),
        })),
        openHumanRequestIds: scopedHumanRequests
          .filter(
            (row) => row.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
          )
          .map((row) => row.requestId),
        humanRequests: scopedHumanRequests.map((row) => ({
          requestId: row.requestId,
          requestRevision: row.requestRevision,
          openedCaseRevision: row.caseRevision,
          status: row.status,
          assessmentRuleId: row.assessmentRuleId,
          criterionIds: row.criterionIds,
          question: row.question,
          unresolvedFact: row.unresolvedFact,
          decisionImpact: row.decisionImpact,
          resolutionAttempts: row.resolutionAttempts,
          controlType: row.controlType,
          choices: row.choices,
          checkpointId: row.checkpointId,
          resolvedFactId: row.resolvedFactId,
          answers: row.answers,
          dependencies: humanRequestDependenciesOf(row),
          ...(row.factNeed ? { factNeed: factNeedViewOf(row.factNeed) } : {}),
        })),
        responseLanguage,
        budgetState,
      });
    });
  }
}
