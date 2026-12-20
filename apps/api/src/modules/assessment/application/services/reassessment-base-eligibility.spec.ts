import { describe, expect, it, jest } from "@jest/globals";
import { ASSESSMENT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_AUDIT_MODES,
  RULE_AUDIT_STATUSES,
} from "@lcsp/contracts/assessment-domain";

import { isReassessmentBaseEligibleInTx } from "./reassessment-plan.service.js";

/** A transaction whose only readable row is the newest audit request of the base (or none). */
function txWith(latestStatus: string | null) {
  const findFirst = jest.fn<
    (...args: unknown[]) => Promise<{ status: string } | null>
  >(() =>
    Promise.resolve(latestStatus === null ? null : { status: latestStatus }),
  );
  return {
    tx: { assessmentRuleAuditRequest: { findFirst } } as never,
    findFirst,
  };
}

const base = (
  lifecycleState: string | null,
  auditMode: string | null = ASSESSMENT_AUDIT_MODES.LEGACY_FULL,
) => ({ id: "base-1", lifecycleState, auditMode });

describe("isReassessmentBaseEligibleInTx", () => {
  it("accepts a finished or paused assessment without reading its audits", async () => {
    for (const state of [
      ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
      ASSESSMENT_LIFECYCLE_STATES.FAILED,
      ASSESSMENT_LIFECYCLE_STATES.CANCELLED,
      // A paused base can seed a separate version without resuming its run.
      ASSESSMENT_LIFECYCLE_STATES.PAUSED,
    ]) {
      const { tx, findFirst } = txWith(null);
      await expect(
        isReassessmentBaseEligibleInTx(tx, base(state)),
      ).resolves.toBe(true);
      expect(findFirst).not.toHaveBeenCalled();
    }
  });

  it("accepts an active customer-selected assessment whose latest rule run is closed", async () => {
    for (const status of [
      RULE_AUDIT_STATUSES.COMPLETED,
      RULE_AUDIT_STATUSES.FAILED,
      RULE_AUDIT_STATUSES.CANCELLED,
    ]) {
      const { tx, findFirst } = txWith(status);
      await expect(
        isReassessmentBaseEligibleInTx(
          tx,
          base(
            ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
            ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
          ),
        ),
      ).resolves.toBe(true);
      expect(findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { assessmentId: "base-1" },
          orderBy: { requestRevision: "desc" },
        }),
      );
    }
  });

  it("refuses while a rule run is queued, running, waiting or interrupted", async () => {
    for (const status of [
      RULE_AUDIT_STATUSES.QUEUED,
      RULE_AUDIT_STATUSES.RUNNING,
      RULE_AUDIT_STATUSES.WAITING_FOR_CUSTOMER,
      RULE_AUDIT_STATUSES.INTERRUPTED,
    ]) {
      const { tx } = txWith(status);
      await expect(
        isReassessmentBaseEligibleInTx(
          tx,
          base(
            ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
            ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
          ),
        ),
      ).resolves.toBe(false);
    }
  });

  it("refuses an active customer-selected assessment that has not run any rule yet", async () => {
    const { tx } = txWith(null);
    await expect(
      isReassessmentBaseEligibleInTx(
        tx,
        base(
          ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
          ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
        ),
      ),
    ).resolves.toBe(false);
  });

  it("refuses an active full-run assessment and other unsupported states", async () => {
    const { tx, findFirst } = txWith(RULE_AUDIT_STATUSES.COMPLETED);
    await expect(
      isReassessmentBaseEligibleInTx(
        tx,
        base(ASSESSMENT_LIFECYCLE_STATES.ACTIVE),
      ),
    ).resolves.toBe(false);
    for (const state of [
      ASSESSMENT_LIFECYCLE_STATES.BLOCKED,
      ASSESSMENT_LIFECYCLE_STATES.PREPARING,
      ASSESSMENT_LIFECYCLE_STATES.FINALIZING,
      null,
    ]) {
      await expect(
        isReassessmentBaseEligibleInTx(
          tx,
          base(state, ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED),
        ),
      ).resolves.toBe(false);
    }
    expect(findFirst).not.toHaveBeenCalled();
  });
});
