import { describe, expect, it } from "@jest/globals";
import { randomUUID } from "node:crypto";
import {
  DECISION_RESOLUTION_STATES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
} from "@lcsp/contracts/assessment-domain";
import { RuleDecisionRecorder } from "./rule-decision-recorder.js";

function fixture(previousRevision?: number) {
  const calls: string[] = [];
  const track = (name: string) => async () => {
    calls.push(name);
    await Promise.resolve();
  };
  const reference = {
    type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
    evidenceId: randomUUID(),
  };
  const decision: RuleDecision = {
    assessmentRuleId: "AR-1",
    assessmentRuleVersion: "1",
    scopeId: "scope-1",
    ruleSetVersionId: randomUUID(),
    repositorySnapshotId: randomUUID(),
    repositoryCommit: "a".repeat(40),
    caseRevision: 1,
    applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
    compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
    legalContextRefs: [{ legalContextId: "LR-1" }],
    rationale: "The source verifies the obligation.",
    references: [reference],
    criteria: [
      {
        criterionId: "C-1",
        outcome: RULE_DECISION_CRITERION_OUTCOMES.MET,
        rationale: "Source evidence supports this result.",
        references: [reference],
      },
    ],
  };
  const tx = {
    assessmentRuleDecision: {
      findFirst: () =>
        previousRevision === undefined
          ? null
          : {
              decisionId: randomUUID(),
              decisionRevision: previousRevision,
              state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
            },
      create: track("decision"),
      update: track("supersede"),
    },
    assessmentDecisionEvidenceDependency: { createMany: track("evidence") },
    assessmentDecisionTrace: { create: track("trace") },
  } as unknown as Parameters<RuleDecisionRecorder["recordAcceptedInTx"]>[0];
  const recorder = new RuleDecisionRecorder(
    { advanceCoverageToResolved: track("coverage") } as never,
    { appendInTx: track("event") } as never,
    { writeInTx: track("audit") } as never,
  );
  const input = {
    assessmentId: "assessment-1",
    correlationId: "corr-1",
    auditRequestId: null,
    pins: {
      ruleSetVersionId: decision.ruleSetVersionId,
      repositoryCommit: decision.repositoryCommit,
      repositorySetDigest: "pin-digest",
      caseRevision: decision.caseRevision,
    },
    decision,
    requestDigest: "digest",
    idempotencyKey: "idempotency-1",
    expectedDecisionRevision: previousRevision ?? 0,
    gateResult: { accepted: true, traceRecord: {} } as never,
    coverageState: DECISION_RESOLUTION_STATES.PENDING,
  };
  return { calls, tx, recorder, input };
}

describe("RuleDecisionRecorder", () => {
  it.each([undefined, 3])(
    "preserves ordered writes for prior revision %s",
    async (previous) => {
      const { calls, tx, recorder, input } = fixture(previous);
      await expect(
        recorder.recordAcceptedInTx(tx, input),
      ).resolves.toMatchObject({
        decisionRevision: (previous ?? 0) + 1,
      });
      expect(calls).toEqual([
        ...(previous === undefined ? [] : ["supersede"]),
        "decision",
        "evidence",
        "trace",
        "coverage",
        "event",
        "audit",
      ]);
    },
  );

  it("rejects a stale revision before writing anything", async () => {
    const { calls, tx, recorder, input } = fixture(3);
    await expect(
      recorder.recordAcceptedInTx(tx, {
        ...input,
        expectedDecisionRevision: 2,
      }),
    ).rejects.toMatchObject({
      response: {
        problem: {
          code: ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
        },
      },
    });
    expect(calls).toEqual([]);
  });
});
