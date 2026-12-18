import {
  budgetPolicySchema,
  complianceChangeEventSchema,
  complianceMonitorSchema,
  legalScopePolicySchema,
  type ComplianceChangeEvent,
  type ComplianceMonitor,
} from "@lcsp/contracts/compliance-monitoring";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

import {
  fromPrismaComplianceChangeEventKind,
  fromPrismaComplianceChangeEventState,
  fromPrismaComplianceExecutionPolicy,
  fromPrismaComplianceFreshnessStatus,
  fromPrismaComplianceMonitorPauseReason,
  fromPrismaComplianceMonitorRepositoryState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";

/** Relations every monitor read loads, in a stable order. */
export const MONITOR_INCLUDE = {
  repositories: { orderBy: { repositoryKey: "asc" } },
} as const satisfies Prisma.ComplianceMonitorInclude;

export type MonitorRow = Prisma.ComplianceMonitorGetPayload<{
  include: typeof MONITOR_INCLUDE;
}>;

const freshnessReasonsSchema = z.array(z.string());

/**
 * Business purpose: Present a stored monitor to its owner in the public contract shape, so the API never leaks
 * persistence enums or the owner identity.
 * Business rules:
 * - Only the contract fields are exposed; freshness `CURRENT` is reported as stored, never upgraded.
 * Execution flow:
 * 1. Translate stored enums to contract values.
 * 2. Parse the stored JSON policies.
 * 3. Validate the result.
 * Failure cases:
 * - A stored row that violates the contract throws (a data integrity defect, never a customer error).
 * Side effects:
 * - None; pure translation.
 */
export function toComplianceMonitorView(row: MonitorRow): ComplianceMonitor {
  return complianceMonitorSchema.parse({
    id: row.id,
    baselineAssessmentId: row.baselineAssessmentId,
    executionPolicy: fromPrismaComplianceExecutionPolicy(row.executionPolicy),
    enabled: row.enabled,
    monitorGitChanges: row.monitorGitChanges,
    monitorLegalChanges: row.monitorLegalChanges,
    budgetPolicy:
      row.budgetPolicy === null
        ? null
        : budgetPolicySchema.parse(row.budgetPolicy),
    legalScopePolicy: legalScopePolicySchema.parse(row.legalScopePolicy),
    autoReassessConsentedAt: row.autoReassessConsentedAt?.toISOString() ?? null,
    pausedReason:
      row.pausedReason === null
        ? null
        : fromPrismaComplianceMonitorPauseReason(row.pausedReason),
    freshness: {
      status: fromPrismaComplianceFreshnessStatus(row.freshnessStatus),
      reasons: freshnessReasonsSchema.parse(row.freshnessReasons),
      evaluatedAt: row.freshnessEvaluatedAt.toISOString(),
    },
    repositories: row.repositories.map((repository) => ({
      repositoryKey: repository.repositoryKey,
      repositoryFullName: repository.repositoryFullName,
      branch: repository.branch,
      baselineCommit: repository.baselineCommit,
      lastObservedCommit: repository.lastObservedCommit,
      lastObservedAt: repository.lastObservedAt?.toISOString() ?? null,
      state: fromPrismaComplianceMonitorRepositoryState(repository.state),
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

/**
 * Business purpose: Present one change event to the owner of its monitor in the public contract shape.
 * Business rules:
 * - Only contract fields are exposed (no owner identity); payload and summary are advisory JSON objects.
 * Execution flow:
 * 1. Translate stored enums.
 * 2. Pass the JSON columns through as objects.
 * 3. Validate the result.
 * Failure cases:
 * - A stored row that violates the contract throws (a data integrity defect).
 * Side effects:
 * - None; pure translation.
 */
export function toChangeEventView(
  row: Prisma.ComplianceChangeEventGetPayload<object>,
): ComplianceChangeEvent {
  return complianceChangeEventSchema.parse({
    id: row.id,
    monitorId: row.monitorId,
    kind: fromPrismaComplianceChangeEventKind(row.kind),
    state: fromPrismaComplianceChangeEventState(row.state),
    payload: row.payload,
    planSummary: row.planSummary,
    reassessmentId: row.reassessmentId,
    settleAt: row.settleAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}
