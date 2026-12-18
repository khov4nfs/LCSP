import { describe, expect, it } from "@jest/globals";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  COMPLIANCE_MONITOR_RUN_STATUSES,
  COMPLIANCE_MONITORING_ACTIONS,
  COMPLIANCE_MONITORING_ERROR_CODES,
  GITHUB_WEBHOOK_DELIVERY_OUTCOMES,
  budgetPolicySchema,
  complianceChangeEventSchema,
  createComplianceMonitorRequestSchema,
  legalScopePolicySchema,
  updateComplianceMonitorRequestSchema,
} from "../src/compliance-monitoring/index.ts";
import { REASSESSMENT_TRIGGER_TYPES } from "../src/assessment-domain/reassessment.ts";

const SCREAMING_SNAKE_CASE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u;
const BASELINE = "11111111-1111-4111-8111-111111111111";

describe("compliance monitoring contract", () => {
  it("uses SCREAMING_SNAKE_CASE value sets whose values equal their keys", () => {
    for (const values of [
      COMPLIANCE_EXECUTION_POLICIES,
      COMPLIANCE_FRESHNESS_STATUSES,
      COMPLIANCE_CHANGE_EVENT_KINDS,
      COMPLIANCE_CHANGE_EVENT_STATES,
      COMPLIANCE_MONITOR_PAUSE_REASONS,
      COMPLIANCE_MONITOR_REPOSITORY_STATES,
      COMPLIANCE_MONITOR_RUN_STATUSES,
      GITHUB_WEBHOOK_DELIVERY_OUTCOMES,
    ]) {
      for (const [key, value] of Object.entries(values)) {
        expect(value).toMatch(SCREAMING_SNAKE_CASE);
        expect(value).toBe(key);
      }
    }
  });

  it("prefixes every error code with the module name", () => {
    for (const [key, value] of Object.entries(
      COMPLIANCE_MONITORING_ERROR_CODES,
    )) {
      expect(value).toBe(`COMPLIANCE_MONITORING_${key}`);
    }
    expect(COMPLIANCE_MONITORING_ACTIONS.manage).toBe(
      "compliance-monitoring:manage",
    );
  });

  it("extends the reassessment triggers with the three monitored triggers", () => {
    expect(REASSESSMENT_TRIGGER_TYPES.MONITORED_CODE_REASSESSMENT).toBe(
      "MONITORED_CODE_REASSESSMENT",
    );
    expect(REASSESSMENT_TRIGGER_TYPES.MONITORED_LEGAL_REASSESSMENT).toBe(
      "MONITORED_LEGAL_REASSESSMENT",
    );
    expect(
      REASSESSMENT_TRIGGER_TYPES.MONITORED_CODE_AND_LEGAL_REASSESSMENT,
    ).toBe("MONITORED_CODE_AND_LEGAL_REASSESSMENT");
  });

  it("rejects a zero monthly credit cap and unknown policy keys", () => {
    expect(
      budgetPolicySchema.safeParse({ monthlyCreditCap: 0 }).success,
    ).toBe(false);
    expect(
      budgetPolicySchema.safeParse({ monthlyCreditCap: 100, extra: 1 })
        .success,
    ).toBe(false);
    expect(
      budgetPolicySchema.safeParse({
        monthlyCreditCap: 100,
        maxConcurrentReassessments: 6,
      }).success,
    ).toBe(false);
    expect(budgetPolicySchema.parse({ monthlyCreditCap: 100 })).toEqual({
      monthlyCreditCap: 100,
      maxConcurrentReassessments: 1,
    });
  });

  it("keeps the legal scope policy strict", () => {
    expect(
      legalScopePolicySchema.safeParse({
        trackRuleSetActivation: true,
        trackEffectDates: false,
      }).success,
    ).toBe(true);
    expect(
      legalScopePolicySchema.safeParse({ trackRuleSetActivation: true })
        .success,
    ).toBe(false);
    expect(
      legalScopePolicySchema.safeParse({
        trackRuleSetActivation: true,
        trackEffectDates: true,
        other: true,
      }).success,
    ).toBe(false);
  });

  it("defaults a created monitor to notify-only monitoring of git and legal changes", () => {
    const parsed = createComplianceMonitorRequestSchema.parse({
      baselineAssessmentId: BASELINE,
    });
    expect(parsed.executionPolicy).toBe(
      COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY,
    );
    expect(parsed.monitorGitChanges).toBe(true);
    expect(parsed.monitorLegalChanges).toBe(true);
    expect(parsed.repositories).toBeUndefined();
  });

  it("rejects unknown create fields, an empty repository selection and a non-UUID baseline", () => {
    expect(
      createComplianceMonitorRequestSchema.safeParse({
        baselineAssessmentId: BASELINE,
        ownerId: "someone-else",
      }).success,
    ).toBe(false);
    expect(
      createComplianceMonitorRequestSchema.safeParse({
        baselineAssessmentId: BASELINE,
        repositories: [],
      }).success,
    ).toBe(false);
    expect(
      createComplianceMonitorRequestSchema.safeParse({
        baselineAssessmentId: "not-a-uuid",
      }).success,
    ).toBe(false);
  });

  it("requires an updatedAt and at least one change on update", () => {
    expect(
      updateComplianceMonitorRequestSchema.safeParse({
        executionPolicy: COMPLIANCE_EXECUTION_POLICIES.REQUIRE_APPROVAL,
      }).success,
    ).toBe(false);
    expect(
      updateComplianceMonitorRequestSchema.safeParse({
        updatedAt: "2026-12-18T00:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      updateComplianceMonitorRequestSchema.safeParse({
        updatedAt: "2026-12-18T00:00:00.000Z",
        monitorGitChanges: false,
      }).success,
    ).toBe(true);
  });

  it("validates a change event list item", () => {
    const parsed = complianceChangeEventSchema.safeParse({
      id: BASELINE,
      monitorId: BASELINE,
      kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
      state: COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
      payload: { repositories: {} },
      planSummary: null,
      reassessmentId: null,
      settleAt: null,
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(parsed.success).toBe(true);
  });
});
