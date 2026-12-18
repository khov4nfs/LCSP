import { describe, expect, it } from "@jest/globals";
import {
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_MONITORING_ERROR_CODES,
} from "@lcsp/contracts/compliance-monitoring";
import {
  CONSENT_ACTIONS,
  evaluateExecutionPolicy,
  selectMonitoredRepositories,
  type BaselineRepositoryPin,
} from "./monitor-policy.js";

const BUDGET = { monthlyCreditCap: 100, maxConcurrentReassessments: 1 };
const pin = (
  key: string,
  branch: string | null,
  commit = "ABCDEF",
): BaselineRepositoryPin => ({
  repositoryKey: key,
  connectionId: `conn-${key}`,
  repositoryFullName: `acme/${key}`,
  repositoryCommit: commit,
  snapshotBranch: branch,
});

describe("evaluateExecutionPolicy", () => {
  it("accepts non-automatic policies without consent and clears any standing consent", () => {
    for (const executionPolicy of [
      COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY,
      COMPLIANCE_EXECUTION_POLICIES.REQUIRE_APPROVAL,
    ]) {
      expect(
        evaluateExecutionPolicy({
          executionPolicy,
          previousExecutionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
          consentToAutoReassess: undefined,
          hasStandingConsent: true,
          budgetPolicy: null,
        }),
      ).toEqual({ ok: true, consent: CONSENT_ACTIONS.CLEAR });
    }
  });

  it("refuses automatic reassessment without an explicit consent", () => {
    expect(
      evaluateExecutionPolicy({
        executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
        previousExecutionPolicy: null,
        consentToAutoReassess: false,
        hasStandingConsent: false,
        budgetPolicy: BUDGET,
      }),
    ).toEqual({
      ok: false,
      code: COMPLIANCE_MONITORING_ERROR_CODES.AUTO_REASSESS_NOT_CONSENTED,
    });
  });

  it("refuses automatic reassessment without a budget policy", () => {
    expect(
      evaluateExecutionPolicy({
        executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
        previousExecutionPolicy: null,
        consentToAutoReassess: true,
        hasStandingConsent: false,
        budgetPolicy: null,
      }),
    ).toEqual({
      ok: false,
      code: COMPLIANCE_MONITORING_ERROR_CODES.BUDGET_POLICY_REQUIRED,
    });
  });

  it("stamps the consent when the policy becomes automatic", () => {
    expect(
      evaluateExecutionPolicy({
        executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
        previousExecutionPolicy: COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY,
        consentToAutoReassess: true,
        hasStandingConsent: true,
        budgetPolicy: BUDGET,
      }),
    ).toEqual({ ok: true, consent: CONSENT_ACTIONS.STAMP });
  });

  it("keeps a standing consent when an automatic monitor only changes its budget", () => {
    expect(
      evaluateExecutionPolicy({
        executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
        previousExecutionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
        consentToAutoReassess: undefined,
        hasStandingConsent: true,
        budgetPolicy: BUDGET,
      }),
    ).toEqual({ ok: true, consent: CONSENT_ACTIONS.KEEP });
  });
});

describe("selectMonitoredRepositories", () => {
  it("monitors every baseline repository on its pinned branch when nothing is selected", () => {
    const result = selectMonitoredRepositories(
      [pin("a", "main"), pin("b", "release")],
      undefined,
    );
    expect(result).toEqual({
      ok: true,
      repositories: [
        {
          repositoryKey: "a",
          connectionId: "conn-a",
          repositoryFullName: "acme/a",
          branch: "main",
          baselineCommit: "abcdef",
        },
        {
          repositoryKey: "b",
          connectionId: "conn-b",
          repositoryFullName: "acme/b",
          branch: "release",
          baselineCommit: "abcdef",
        },
      ],
    });
  });

  it("lets the caller choose a subset and override the branch", () => {
    const result = selectMonitoredRepositories(
      [pin("a", "main"), pin("b", "release")],
      [{ repositoryKey: "b", branch: "develop" }],
    );
    expect(result.ok && result.repositories).toEqual([
      expect.objectContaining({ repositoryKey: "b", branch: "develop" }),
    ]);
  });

  it("rejects an unknown or repeated repository", () => {
    const baseline = [pin("a", "main")];
    expect(
      selectMonitoredRepositories(baseline, [{ repositoryKey: "zzz" }]),
    ).toEqual({
      ok: false,
      code: COMPLIANCE_MONITORING_ERROR_CODES.REPOSITORY_NOT_IN_BASELINE,
    });
    expect(
      selectMonitoredRepositories(baseline, [
        { repositoryKey: "a" },
        { repositoryKey: "a" },
      ]),
    ).toEqual({
      ok: false,
      code: COMPLIANCE_MONITORING_ERROR_CODES.REPOSITORY_NOT_IN_BASELINE,
    });
  });

  it("never falls back to a default branch when the baseline has no branch", () => {
    expect(
      selectMonitoredRepositories([pin("a", null)], undefined),
    ).toEqual({
      ok: false,
      code: COMPLIANCE_MONITORING_ERROR_CODES.BRANCH_REQUIRED,
    });
    expect(
      selectMonitoredRepositories([pin("a", null)], [
        { repositoryKey: "a", branch: "main" },
      ]).ok,
    ).toBe(true);
  });
});
