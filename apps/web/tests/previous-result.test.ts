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

test("previousResultOf: an INSUFFICIENT_EVIDENCE verdict is its own recorded result, never not-requested or needs-information", () => {
  // The auditor looked and could not settle the rule: it is a finished result, shown as such in every progress state.
  for (const progress of [P.RESULT_READY, P.NOT_SELECTED, P.WAITING_FOR_CUSTOMER]) {
    assert.equal(
      previousResultOf({ progress, previousCompliance: C.INSUFFICIENT_EVIDENCE }),
      PREVIOUS_RESULT_KINDS.INSUFFICIENT_EVIDENCE,
      progress,
    );
  }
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
    { progress: P.RESULT_READY, previousCompliance: C.INSUFFICIENT_EVIDENCE },
    { progress: P.WAITING_FOR_CUSTOMER },
    { progress: P.NOT_SELECTED },
    { progress: P.QUEUED, previousCompliance: null },
  ]);
  // An insufficient-evidence rule is a verdict (withResult) counted apart from compliant and non-compliant.
  assert.deepEqual(summary, {
    total: 7,
    withResult: 4,
    compliant: 2,
    nonCompliant: 1,
    insufficientEvidence: 1,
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
    insufficientEvidence: 0,
    needsInformation: 0,
    notRequested: 0,
  });
});

test("summarizePreviousResults with selectedOnly excludes unselected rules without a decision so bucket counts sum to selected rules", () => {
  const summary = summarizePreviousResults(
    [
      { progress: P.RESULT_READY, previousCompliance: C.COMPLIANT, decisionId: "d1" },
      { progress: P.RESULT_READY, previousCompliance: null, decisionId: "d2" },
      { progress: P.QUEUED, previousCompliance: null, decisionId: null },
      { progress: P.NOT_SELECTED, previousCompliance: null, decisionId: null },
      { progress: P.NOT_SELECTED, previousCompliance: null, decisionId: null },
      { progress: P.NOT_SELECTED, previousCompliance: null, decisionId: null },
    ],
    { includeOtherResults: true, selectedOnly: true },
  );

  assert.deepEqual(summary, {
    total: 3,
    withResult: 2,
    compliant: 1,
    nonCompliant: 0,
    insufficientEvidence: 0,
    otherResults: 1,
    needsInformation: 0,
    notRequested: 1,
  });
  const bucketSum =
    summary.compliant +
    summary.nonCompliant +
    summary.insufficientEvidence +
    (summary.otherResults ?? 0) +
    summary.needsInformation +
    summary.notRequested;
  assert.equal(bucketSum, 3);
});
