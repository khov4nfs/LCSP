import assert from "node:assert/strict";
import { test } from "node:test";
import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";
import { RULE_DECISION_COMPLIANCE_OUTCOMES } from "@lcsp/contracts/assessment";
import { PREVIOUS_RESULT_KINDS } from "../src/features/assessment-runtime/config/rule-selection.config.ts";
import {
  previousResultOf,
  summarizePreviousResults,
} from "../src/features/assessment-runtime/utils/previous-result.ts";

/**
 * LCSP-426 Figma 76-78: the per-rule "Previous result" projection and the scope-banner counts. Behavior only.
 */
const P = RULE_AUDIT_PROGRESS_STATES;
const C = RULE_DECISION_COMPLIANCE_OUTCOMES;

test("previousResultOf: a stored COMPLIANT or NON_COMPLIANT verdict wins over the progress state", () => {
  assert.equal(
    previousResultOf({ progress: P.NOT_SELECTED, previousCompliance: C.COMPLIANT }),
    PREVIOUS_RESULT_KINDS.COMPLIANT,
  );
  assert.equal(
    previousResultOf({ progress: P.RESULT_READY, previousCompliance: C.NON_COMPLIANT }),
    PREVIOUS_RESULT_KINDS.NON_COMPLIANT,
  );
  // A verdict is kept even when the rule is currently waiting for the customer.
  assert.equal(
    previousResultOf({ progress: P.WAITING_FOR_CUSTOMER, previousCompliance: C.NON_COMPLIANT }),
    PREVIOUS_RESULT_KINDS.NON_COMPLIANT,
  );
});

test("previousResultOf: waiting for the customer without a verdict means needs information", () => {
  assert.equal(
    previousResultOf({ progress: P.WAITING_FOR_CUSTOMER }),
    PREVIOUS_RESULT_KINDS.NEEDS_INFORMATION,
  );
  assert.equal(
    previousResultOf({ progress: P.WAITING_FOR_CUSTOMER, previousCompliance: null }),
    PREVIOUS_RESULT_KINDS.NEEDS_INFORMATION,
  );
});

test("previousResultOf: everything else is not requested, never an invented verdict", () => {
  for (const progress of [
    P.NOT_SELECTED,
    P.QUEUED,
    P.INVESTIGATING,
    P.RESULT_READY,
    P.FAILED,
    P.INTERRUPTED,
    P.STALE,
  ]) {
    assert.equal(
      previousResultOf({ progress, previousCompliance: null }),
      PREVIOUS_RESULT_KINDS.NOT_REQUESTED,
      progress,
    );
  }
  assert.equal(
    previousResultOf({ progress: P.NOT_SELECTED }),
    PREVIOUS_RESULT_KINDS.NOT_REQUESTED,
  );
});

test("summarizePreviousResults counts each class once and only verdicts count as withResult", () => {
  const summary = summarizePreviousResults([
    { progress: P.RESULT_READY, previousCompliance: C.COMPLIANT },
    { progress: P.NOT_SELECTED, previousCompliance: C.COMPLIANT },
    { progress: P.RESULT_READY, previousCompliance: C.NON_COMPLIANT },
    { progress: P.WAITING_FOR_CUSTOMER },
    { progress: P.NOT_SELECTED },
    { progress: P.QUEUED, previousCompliance: null },
  ]);
  assert.deepEqual(summary, {
    total: 6,
    withResult: 3,
    compliant: 2,
    nonCompliant: 1,
    needsInformation: 1,
    notRequested: 2,
  });
});

test("summarizePreviousResults of no rules is all zeros", () => {
  assert.deepEqual(summarizePreviousResults([]), {
    total: 0,
    withResult: 0,
    compliant: 0,
    nonCompliant: 0,
    needsInformation: 0,
    notRequested: 0,
  });
});
