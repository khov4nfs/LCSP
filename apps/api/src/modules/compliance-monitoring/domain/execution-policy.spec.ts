import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_EXECUTION_POLICIES,
} from "@lcsp/contracts/compliance-monitoring";

import {
  decide,
  EXECUTION_DECISIONS,
  type PolicyBudgetState,
  type PolicyMonitor,
  type PolicyPlan,
} from "./execution-policy.js";

const event = {
  kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
};
const consentedAuto: PolicyMonitor = {
  executionPolicy: COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS,
  autoReassessConsentedAt: new Date("2026-12-01T00:00:00.000Z"),
  budgetPolicy: { monthlyCreditCap: 100, maxConcurrentReassessments: 1 },
};
const cleanPlan: PolicyPlan = {
  estimatedCredits: 30,
  hasReviewOrUnmappedRules: false,
};
const healthy: PolicyBudgetState = {
  monthSpendCredits: 20,
  runningRuns: 0,
  circuitOpen: false,
  walletSpendable: true,
};

describe("execution policy", () => {
  it("NOTIFY_ONLY only notifies, whatever the budget says", () => {
    const monitor: PolicyMonitor = {
      ...consentedAuto,
      executionPolicy: COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY,
    };
    expect(decide(monitor, event, cleanPlan, healthy)).toBe(
      EXECUTION_DECISIONS.NOTIFY,
    );
    expect(
      decide(
        monitor,
        event,
        { estimatedCredits: 5000, hasReviewOrUnmappedRules: true },
        { ...healthy, monthSpendCredits: 5000, circuitOpen: true },
      ),
    ).toBe(EXECUTION_DECISIONS.NOTIFY);
  });

  it("REQUIRE_APPROVAL always awaits approval, even with consent and budget", () => {
    expect(
      decide(
        {
          ...consentedAuto,
          executionPolicy: COMPLIANCE_EXECUTION_POLICIES.REQUIRE_APPROVAL,
        },
        event,
        cleanPlan,
        healthy,
      ),
    ).toBe(EXECUTION_DECISIONS.AWAIT_APPROVAL);
  });

  it("AUTO_REASSESS with consent, budget and a clean plan executes", () => {
    expect(decide(consentedAuto, event, cleanPlan, healthy)).toBe(
      EXECUTION_DECISIONS.AUTO_EXECUTE,
    );
  });

  it("never executes AUTO_REASSESS without recorded consent (no self-execution without opt-in)", () => {
    const optedOut = { ...consentedAuto, autoReassessConsentedAt: null };
    expect(decide(optedOut, event, cleanPlan, healthy)).not.toBe(
      EXECUTION_DECISIONS.AUTO_EXECUTE,
    );
    expect(decide(optedOut, event, cleanPlan, healthy)).toBe(
      EXECUTION_DECISIONS.AWAIT_APPROVAL,
    );
    // Even a free, tiny plan on an idle monitor with an empty ledger needs the opt-in.
    expect(
      decide(
        optedOut,
        event,
        { estimatedCredits: 0, hasReviewOrUnmappedRules: false },
        { ...healthy, monthSpendCredits: 0 },
      ),
    ).toBe(EXECUTION_DECISIONS.AWAIT_APPROVAL);
  });

  it("never executes without a budget policy", () => {
    expect(
      decide(
        { ...consentedAuto, budgetPolicy: null },
        event,
        cleanPlan,
        healthy,
      ),
    ).toBe(EXECUTION_DECISIONS.AWAIT_APPROVAL);
  });

  it("downgrades a plan with review or unmapped rules to approval", () => {
    expect(
      decide(
        consentedAuto,
        event,
        { ...cleanPlan, hasReviewOrUnmappedRules: true },
        healthy,
      ),
    ).toBe(EXECUTION_DECISIONS.AWAIT_APPROVAL);
  });

  it("downgrades an unknown estimate to approval", () => {
    expect(
      decide(
        consentedAuto,
        event,
        { ...cleanPlan, estimatedCredits: null },
        healthy,
      ),
    ).toBe(EXECUTION_DECISIONS.AWAIT_APPROVAL);
  });

  it("pauses when spend plus estimate would exceed the monthly cap, and allows exactly the cap", () => {
    expect(
      decide(consentedAuto, event, cleanPlan, {
        ...healthy,
        monthSpendCredits: 71,
      }),
    ).toBe(EXECUTION_DECISIONS.PAUSE);
    expect(
      decide(consentedAuto, event, cleanPlan, {
        ...healthy,
        monthSpendCredits: 70,
      }),
    ).toBe(EXECUTION_DECISIONS.AUTO_EXECUTE);
  });

  it("pauses when the month's spend already reached the cap, even with an unknown estimate", () => {
    expect(
      decide(
        consentedAuto,
        event,
        { ...cleanPlan, estimatedCredits: null },
        { ...healthy, monthSpendCredits: 100 },
      ),
    ).toBe(EXECUTION_DECISIONS.PAUSE);
  });

  it("downgrades to approval when the concurrency limit is reached", () => {
    expect(
      decide(consentedAuto, event, cleanPlan, { ...healthy, runningRuns: 1 }),
    ).toBe(EXECUTION_DECISIONS.AWAIT_APPROVAL);
    expect(
      decide(
        {
          ...consentedAuto,
          budgetPolicy: {
            monthlyCreditCap: 100,
            maxConcurrentReassessments: 2,
          },
        },
        event,
        cleanPlan,
        { ...healthy, runningRuns: 1 },
      ),
    ).toBe(EXECUTION_DECISIONS.AUTO_EXECUTE);
  });

  it("downgrades to approval when the circuit is open or the wallet is empty", () => {
    expect(
      decide(consentedAuto, event, cleanPlan, {
        ...healthy,
        circuitOpen: true,
      }),
    ).toBe(EXECUTION_DECISIONS.AWAIT_APPROVAL);
    expect(
      decide(consentedAuto, event, cleanPlan, {
        ...healthy,
        walletSpendable: false,
      }),
    ).toBe(EXECUTION_DECISIONS.AWAIT_APPROVAL);
  });

  it("reports review rules as approval, not as a budget pause, even over the cap", () => {
    expect(
      decide(
        consentedAuto,
        event,
        { estimatedCredits: 500, hasReviewOrUnmappedRules: true },
        { ...healthy, monthSpendCredits: 90 },
      ),
    ).toBe(EXECUTION_DECISIONS.AWAIT_APPROVAL);
  });

  it("never auto-executes reserved or manual event kinds", () => {
    for (const kind of [
      COMPLIANCE_CHANGE_EVENT_KINDS.BUSINESS_FACT_EXPIRED,
      COMPLIANCE_CHANGE_EVENT_KINDS.COMPLIANCE_REASSESSMENT_REQUESTED,
    ]) {
      expect(decide(consentedAuto, { kind }, cleanPlan, healthy)).toBe(
        EXECUTION_DECISIONS.AWAIT_APPROVAL,
      );
    }
  });

  it("auto-executes legal event kinds like code events", () => {
    expect(
      decide(
        consentedAuto,
        { kind: COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED },
        cleanPlan,
        healthy,
      ),
    ).toBe(EXECUTION_DECISIONS.AUTO_EXECUTE);
  });
});
