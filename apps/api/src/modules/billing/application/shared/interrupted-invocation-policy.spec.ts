import {
  ADMISSION_STATES,
  RECONCILIATION_CASE_STATES,
} from "@lcsp/contracts/billing";
import {
  resumedAttemptOrdinal,
  PHYSICAL_SLOT_STATES,
} from "./interrupted-invocation-policy.js";

describe("interrupted invocation recovery", () => {
  const previous = {
    state: ADMISSION_STATES.OUTCOME_UNKNOWN,
    attemptOrdinal: 4,
    runId: "old-run",
    executionLeaseToken: "old-lease",
  };
  const resume = {
    runId: "new-run",
    executionLeaseToken: "new-lease",
    assessmentId: "assessment",
  };
  it("does not occupy a physical slot for uncertain completed transport", () => {
    expect(PHYSICAL_SLOT_STATES).not.toContain(
      ADMISSION_STATES.OUTCOME_UNKNOWN,
    );
    expect(PHYSICAL_SLOT_STATES).not.toContain(
      ADMISSION_STATES.DISPATCH_UNKNOWN,
    );
    expect(PHYSICAL_SLOT_STATES).toContain(ADMISSION_STATES.IN_FLIGHT);
    expect(PHYSICAL_SLOT_STATES).toContain(
      ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
    );
  });
  it("allocates the next ordinal only for an assessment with a replacement execution lease", () => {
    expect(resumedAttemptOrdinal([previous], resume)).toBe(5);
    expect(
      resumedAttemptOrdinal([previous], {
        ...resume,
        executionLeaseToken: "old-lease",
      }),
    ).toBeNull();
    expect(
      resumedAttemptOrdinal([previous], { ...resume, assessmentId: undefined }),
    ).toBeNull();
  });
  it("allocates a new ordinal after explicit no-usage reconciliation on a replacement lease", () => {
    const reconciled = {
      ...previous,
      state: ADMISSION_STATES.CONFIRMED_NO_USAGE,
      reconciliationState: RECONCILIATION_CASE_STATES.CONFIRMED_NO_USAGE,
    };
    expect(resumedAttemptOrdinal([reconciled], resume)).toBe(5);
    expect(
      resumedAttemptOrdinal([reconciled], {
        ...resume,
        executionLeaseToken: previous.executionLeaseToken,
      }),
    ).toBeNull();
  });
  // A provider receipt can settle zero usage directly without opening reconciliation.
  it("allocates the next ordinal after a durable provider no-usage settlement", () => {
    const settled = {
      ...previous,
      state: ADMISSION_STATES.CONFIRMED_NO_USAGE,
      settlementFingerprint: "provider-receipt",
    };
    expect(resumedAttemptOrdinal([settled], resume)).toBe(5);
    expect(
      resumedAttemptOrdinal([settled], {
        ...resume,
        executionLeaseToken: previous.executionLeaseToken,
      }),
    ).toBeNull();
    expect(
      resumedAttemptOrdinal(
        [{ ...settled, settlementFingerprint: null }],
        resume,
      ),
    ).toBeNull();
  });
  it("does not supersede a live call, completed result or integrity hold", () => {
    for (const state of [
      ADMISSION_STATES.IN_FLIGHT,
      ADMISSION_STATES.ADMITTED,
      ADMISSION_STATES.SETTLED,
      ADMISSION_STATES.PRICING_PENDING,
      ADMISSION_STATES.USAGE_PENDING,
      ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
    ]) {
      expect(
        resumedAttemptOrdinal([{ ...previous, state }], resume),
      ).toBeNull();
    }
  });
  it("retains exact prior identities and rejects two attempts with the same replacement lease", () => {
    const attempts = [
      previous,
      {
        ...previous,
        attemptOrdinal: 5,
        runId: resume.runId,
        executionLeaseToken: resume.executionLeaseToken,
      },
    ];
    expect(resumedAttemptOrdinal(attempts, resume)).toBeNull();
    expect(previous.attemptOrdinal).toBe(4);
  });
});
