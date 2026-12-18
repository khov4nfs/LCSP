import { describe, expect, it } from "@jest/globals";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_FRESHNESS_REASONS,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
} from "@lcsp/contracts/compliance-monitoring";

import {
  LEGAL_DIVERGENCES,
  projectFreshness,
  type FreshnessProjectionInput,
} from "./freshness-projection.js";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

function input(
  overrides: Partial<FreshnessProjectionInput> = {},
): FreshnessProjectionInput {
  return {
    monitor: { enabled: true, pausedReason: null },
    repositories: [
      {
        state: COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
        lastObservedCommit: BASE,
        baselineCommit: BASE,
      },
    ],
    openEvents: [],
    runningReassessment: false,
    legalDivergence: LEGAL_DIVERGENCES.NONE,
    ...overrides,
  };
}

const codeEvent = {
  kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
  state: COMPLIANCE_CHANGE_EVENT_STATES.READY,
};
const legalEvent = {
  kind: COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
  state: COMPLIANCE_CHANGE_EVENT_STATES.READY,
};

describe("projectFreshness statuses", () => {
  it("is CURRENT with the no-material-change reason when nothing was observed", () => {
    expect(projectFreshness(input())).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
      reasons: [COMPLIANCE_FRESHNESS_REASONS.NO_MATERIAL_CHANGE_OBSERVED],
    });
  });

  it("is CURRENT for a repository never observed and for a user-paused monitor", () => {
    expect(
      projectFreshness(
        input({
          monitor: {
            enabled: false,
            pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.USER,
          },
          repositories: [
            {
              state: COMPLIANCE_MONITOR_REPOSITORY_STATES.PAUSED,
              lastObservedCommit: null,
              baselineCommit: BASE,
            },
          ],
        }),
      ).status,
    ).toBe(COMPLIANCE_FRESHNESS_STATUSES.CURRENT);
  });

  it("is CODE_OUTDATED from an open code event or from an observed head that differs from the baseline", () => {
    expect(projectFreshness(input({ openEvents: [codeEvent] }))).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED,
      reasons: [COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_CODE_CHANGED],
    });
    expect(
      projectFreshness(
        input({
          repositories: [
            {
              state: COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
              lastObservedCommit: HEAD,
              baselineCommit: BASE,
            },
          ],
        }),
      ).status,
    ).toBe(COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED);
  });

  it("ignores settled events", () => {
    expect(
      projectFreshness(
        input({
          openEvents: [
            { ...codeEvent, state: COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED },
            { ...codeEvent, state: COMPLIANCE_CHANGE_EVENT_STATES.DISMISSED },
          ],
        }),
      ).status,
    ).toBe(COMPLIANCE_FRESHNESS_STATUSES.CURRENT);
  });

  it("is LAW_OUTDATED from a legal event or a legal divergence", () => {
    expect(projectFreshness(input({ openEvents: [legalEvent] }))).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.LAW_OUTDATED,
      reasons: [COMPLIANCE_FRESHNESS_REASONS.LEGAL_RULES_CHANGED],
    });
    expect(
      projectFreshness(input({ legalDivergence: LEGAL_DIVERGENCES.OUTDATED }))
        .status,
    ).toBe(COMPLIANCE_FRESHNESS_STATUSES.LAW_OUTDATED);
  });

  it("is CODE_OUTDATED with both reasons when code and law changed", () => {
    expect(
      projectFreshness(input({ openEvents: [codeEvent, legalEvent] })),
    ).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED,
      reasons: [
        COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_CODE_CHANGED,
        COMPLIANCE_FRESHNESS_REASONS.LEGAL_RULES_CHANGED,
      ],
    });
  });

  it("is REVIEW_REQUIRED for a plan that needs a human or a deleted branch", () => {
    expect(
      projectFreshness(
        input({ openEvents: [{ ...codeEvent, requiresReview: true }] }),
      ),
    ).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.REVIEW_REQUIRED,
      reasons: [
        COMPLIANCE_FRESHNESS_REASONS.PLAN_REQUIRES_REVIEW,
        COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_CODE_CHANGED,
      ],
    });
    expect(
      projectFreshness(
        input({
          monitor: {
            enabled: false,
            pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.BRANCH_DELETED,
          },
          repositories: [
            {
              state: COMPLIANCE_MONITOR_REPOSITORY_STATES.BRANCH_DELETED,
              lastObservedCommit: BASE,
              baselineCommit: BASE,
            },
          ],
        }),
      ),
    ).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.REVIEW_REQUIRED,
      reasons: [COMPLIANCE_FRESHNESS_REASONS.BRANCH_DELETED],
    });
  });

  it("is REASSESSMENT_RUNNING while a reassessment runs", () => {
    expect(projectFreshness(input({ runningReassessment: true }))).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.REASSESSMENT_RUNNING,
      reasons: [COMPLIANCE_FRESHNESS_REASONS.REASSESSMENT_IN_PROGRESS],
    });
  });

  it.each([
    [
      COMPLIANCE_MONITOR_PAUSE_REASONS.REPOSITORY_ACCESS_LOST,
      COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_ACCESS_LOST,
    ],
    [
      COMPLIANCE_MONITOR_PAUSE_REASONS.CIRCUIT_OPEN,
      COMPLIANCE_FRESHNESS_REASONS.MONITOR_CIRCUIT_OPEN,
    ],
    [
      COMPLIANCE_MONITOR_PAUSE_REASONS.BUDGET_EXHAUSTED,
      COMPLIANCE_FRESHNESS_REASONS.MONITOR_BUDGET_EXHAUSTED,
    ],
    [
      COMPLIANCE_MONITOR_PAUSE_REASONS.BASELINE_INELIGIBLE,
      COMPLIANCE_FRESHNESS_REASONS.BASELINE_INELIGIBLE,
    ],
  ])("is MONITORING_UNAVAILABLE when paused for %s", (pausedReason, reason) => {
    expect(
      projectFreshness(input({ monitor: { enabled: false, pausedReason } })),
    ).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE,
      reasons: [reason],
    });
  });

  it("is MONITORING_UNAVAILABLE when any repository lost access or legal state is unknown", () => {
    expect(
      projectFreshness(
        input({
          repositories: [
            {
              state: COMPLIANCE_MONITOR_REPOSITORY_STATES.ACCESS_LOST,
              lastObservedCommit: BASE,
              baselineCommit: BASE,
            },
          ],
        }),
      ).status,
    ).toBe(COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE);
    expect(
      projectFreshness(input({ legalDivergence: LEGAL_DIVERGENCES.UNKNOWN })),
    ).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE,
      reasons: [COMPLIANCE_FRESHNESS_REASONS.LEGAL_STATE_UNKNOWN],
    });
  });

  it("never produces CONTEXT_EXPIRED", () => {
    const statuses = [
      input(),
      input({ openEvents: [codeEvent, legalEvent] }),
      input({ runningReassessment: true }),
      input({ legalDivergence: LEGAL_DIVERGENCES.UNKNOWN }),
    ].map((candidate) => projectFreshness(candidate).status);
    expect(statuses).not.toContain(
      COMPLIANCE_FRESHNESS_STATUSES.CONTEXT_EXPIRED,
    );
  });
});

describe("projectFreshness precedence", () => {
  const everything = input({
    monitor: {
      enabled: false,
      pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.REPOSITORY_ACCESS_LOST,
    },
    openEvents: [{ ...codeEvent, requiresReview: true }, legalEvent],
    runningReassessment: true,
  });

  it("puts MONITORING_UNAVAILABLE above everything and still lists every active dimension", () => {
    expect(projectFreshness(everything)).toEqual({
      status: COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE,
      reasons: [
        COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_ACCESS_LOST,
        COMPLIANCE_FRESHNESS_REASONS.REASSESSMENT_IN_PROGRESS,
        COMPLIANCE_FRESHNESS_REASONS.PLAN_REQUIRES_REVIEW,
        COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_CODE_CHANGED,
        COMPLIANCE_FRESHNESS_REASONS.LEGAL_RULES_CHANGED,
      ],
    });
  });

  it("puts REASSESSMENT_RUNNING above REVIEW_REQUIRED and outdated", () => {
    expect(
      projectFreshness({
        ...everything,
        monitor: { enabled: true, pausedReason: null },
      }).status,
    ).toBe(COMPLIANCE_FRESHNESS_STATUSES.REASSESSMENT_RUNNING);
  });

  it("puts REVIEW_REQUIRED above CODE_OUTDATED and LAW_OUTDATED", () => {
    expect(
      projectFreshness({
        ...everything,
        monitor: { enabled: true, pausedReason: null },
        runningReassessment: false,
      }).status,
    ).toBe(COMPLIANCE_FRESHNESS_STATUSES.REVIEW_REQUIRED);
  });

  it("puts CODE_OUTDATED above LAW_OUTDATED", () => {
    expect(
      projectFreshness(input({ openEvents: [legalEvent, codeEvent] })).status,
    ).toBe(COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED);
  });
});
