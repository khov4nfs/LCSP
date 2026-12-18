import { describe, expect, it } from "@jest/globals";
import { REASSESSMENT_TRIGGER_TYPES } from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  COMPLIANCE_MONITOR_RUN_STATUSES,
  GITHUB_WEBHOOK_DELIVERY_OUTCOMES,
} from "@lcsp/contracts/compliance-monitoring";
import {
  ComplianceChangeEventKind as PrismaComplianceChangeEventKind,
  ComplianceChangeEventState as PrismaComplianceChangeEventState,
  ComplianceExecutionPolicy as PrismaComplianceExecutionPolicy,
  ComplianceFreshnessStatus as PrismaComplianceFreshnessStatus,
  ComplianceMonitorPauseReason as PrismaComplianceMonitorPauseReason,
  ComplianceMonitorRepositoryState as PrismaComplianceMonitorRepositoryState,
  ComplianceMonitorRunStatus as PrismaComplianceMonitorRunStatus,
  GithubWebhookDeliveryOutcome as PrismaGithubWebhookDeliveryOutcome,
  ReassessmentTriggerType as PrismaReassessmentTriggerType,
} from "@prisma/client";
import {
  fromPrismaComplianceChangeEventKind,
  fromPrismaComplianceChangeEventState,
  fromPrismaComplianceExecutionPolicy,
  fromPrismaComplianceFreshnessStatus,
  fromPrismaComplianceMonitorPauseReason,
  fromPrismaComplianceMonitorRepositoryState,
  fromPrismaComplianceMonitorRunStatus,
  fromPrismaGithubWebhookDeliveryOutcome,
  fromPrismaReassessmentTriggerType,
  toPrismaComplianceChangeEventKind,
  toPrismaComplianceChangeEventState,
  toPrismaComplianceExecutionPolicy,
  toPrismaComplianceFreshnessStatus,
  toPrismaComplianceMonitorPauseReason,
  toPrismaComplianceMonitorRepositoryState,
  toPrismaComplianceMonitorRunStatus,
  toPrismaGithubWebhookDeliveryOutcome,
  toPrismaReassessmentTriggerType,
} from "./prisma-enum-mappers.js";

describe("compliance monitoring enum mappers", () => {
  it.each([
    [
      COMPLIANCE_EXECUTION_POLICIES,
      PrismaComplianceExecutionPolicy,
      toPrismaComplianceExecutionPolicy,
      fromPrismaComplianceExecutionPolicy,
    ],
    [
      COMPLIANCE_FRESHNESS_STATUSES,
      PrismaComplianceFreshnessStatus,
      toPrismaComplianceFreshnessStatus,
      fromPrismaComplianceFreshnessStatus,
    ],
    [
      COMPLIANCE_CHANGE_EVENT_KINDS,
      PrismaComplianceChangeEventKind,
      toPrismaComplianceChangeEventKind,
      fromPrismaComplianceChangeEventKind,
    ],
    [
      COMPLIANCE_CHANGE_EVENT_STATES,
      PrismaComplianceChangeEventState,
      toPrismaComplianceChangeEventState,
      fromPrismaComplianceChangeEventState,
    ],
    [
      COMPLIANCE_MONITOR_PAUSE_REASONS,
      PrismaComplianceMonitorPauseReason,
      toPrismaComplianceMonitorPauseReason,
      fromPrismaComplianceMonitorPauseReason,
    ],
    [
      COMPLIANCE_MONITOR_REPOSITORY_STATES,
      PrismaComplianceMonitorRepositoryState,
      toPrismaComplianceMonitorRepositoryState,
      fromPrismaComplianceMonitorRepositoryState,
    ],
    [
      COMPLIANCE_MONITOR_RUN_STATUSES,
      PrismaComplianceMonitorRunStatus,
      toPrismaComplianceMonitorRunStatus,
      fromPrismaComplianceMonitorRunStatus,
    ],
    [
      GITHUB_WEBHOOK_DELIVERY_OUTCOMES,
      PrismaGithubWebhookDeliveryOutcome,
      toPrismaGithubWebhookDeliveryOutcome,
      fromPrismaGithubWebhookDeliveryOutcome,
    ],
    [
      REASSESSMENT_TRIGGER_TYPES,
      PrismaReassessmentTriggerType,
      toPrismaReassessmentTriggerType,
      fromPrismaReassessmentTriggerType,
    ],
  ] as const)(
    "round-trips every value and covers both value sets exactly",
    (contract, prismaEnum, toPrisma, fromPrisma) => {
      expect(Object.values(prismaEnum).sort()).toEqual(
        Object.values(contract).sort(),
      );
      for (const value of Object.values(contract)) {
        const mapped = (toPrisma as (input: string) => string)(value);
        expect(mapped).toBe(value);
        expect((fromPrisma as (input: string) => string)(mapped)).toBe(value);
      }
    },
  );

  it("rejects an unknown or prototype key instead of passing it through", () => {
    expect(() => toPrismaComplianceExecutionPolicy("MAYBE" as never)).toThrow();
    expect(() =>
      toPrismaComplianceFreshnessStatus("constructor" as never),
    ).toThrow();
    expect(() =>
      fromPrismaReassessmentTriggerType("toString" as never),
    ).toThrow();
  });
});
