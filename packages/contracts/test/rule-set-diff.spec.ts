import { describe, expect, it } from "@jest/globals";
import {
  RULE_SET_DIFF_CHANGE_KINDS,
  ruleSetDiffSchema,
} from "../src/compliance-rule-set/index.ts";
import {
  ACTIVE_BASELINE_ITEM_STATUSES,
  LEGAL_RULE_CATALOG_ERRORS,
  activeBaselineSchema,
  legalRuleActivationPreviewSchema,
  legalRuleActivationRequestSchema,
} from "../src/legal-rule-catalog/index.ts";

const digest = "a".repeat(64);
const uuid = "00000000-0000-4000-8000-000000000001";
const baseRequest = {
  expectedRevision: 1,
  idempotencyKey: uuid,
  results: [{ ruleId: uuid, resultId: uuid, revision: 1 }],
};
const diff = {
  baseRuleSetVersionId: uuid,
  candidateRuleSetVersionId: null,
  added: 0,
  removed: 1,
  changed: 0,
  unchanged: 2,
  overlap: 2,
  entries: [
    {
      assessmentRuleId: "r1",
      concept: "Logging",
      kind: RULE_SET_DIFF_CHANGE_KINDS.REMOVED,
      baseDigest: digest,
      candidateDigest: null,
    },
  ],
};

describe("rule set diff contracts", () => {
  it("accepts a consistent diff and rejects one whose entries disagree with the counts", () => {
    expect(ruleSetDiffSchema.parse(diff)).toEqual(diff);
    expect(ruleSetDiffSchema.safeParse({ ...diff, removed: 0 }).success).toBe(
      false,
    );
  });

  it("keeps acknowledgeRemovals optional on the activation request", () => {
    expect(
      legalRuleActivationRequestSchema.safeParse(baseRequest).success,
    ).toBe(true);
    expect(
      legalRuleActivationRequestSchema.parse({
        ...baseRequest,
        acknowledgeRemovals: true,
        expectedActiveRuleSetVersionId: uuid,
      }).acknowledgeRemovals,
    ).toBe(true);
    expect(
      legalRuleActivationRequestSchema.safeParse({
        ...baseRequest,
        acknowledgeRemovals: "yes",
      }).success,
    ).toBe(false);
  });

  it("pins an acknowledgement to the reviewed ACTIVE version", () => {
    const ackWithoutExpected = legalRuleActivationRequestSchema.safeParse({
      ...baseRequest,
      acknowledgeRemovals: true,
    });
    expect(ackWithoutExpected.success).toBe(false);
    expect(
      ackWithoutExpected.success
        ? []
        : ackWithoutExpected.error.issues.map((issue) => issue.path),
    ).toContainEqual(["expectedActiveRuleSetVersionId"]);
    expect(
      legalRuleActivationRequestSchema.safeParse({
        ...baseRequest,
        acknowledgeRemovals: true,
        expectedActiveRuleSetVersionId: uuid,
      }).success,
    ).toBe(true);
    expect(
      legalRuleActivationRequestSchema.safeParse(baseRequest).success,
    ).toBe(true);
    expect(
      legalRuleActivationRequestSchema.safeParse({
        ...baseRequest,
        expectedActiveRuleSetVersionId: uuid,
      }).success,
    ).toBe(true);
  });

  it("exposes the guard error code and strict preview/baseline shapes", () => {
    expect(LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED).toBe(
      "LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED",
    );
    expect(
      legalRuleActivationPreviewSchema.safeParse({
        diff,
        activeRuleSetVersionId: uuid,
        removedCount: 1,
        requiresAcknowledgement: true,
      }).success,
    ).toBe(true);
    expect(
      activeBaselineSchema.safeParse({
        activeRuleSetVersionId: uuid,
        items: [
          {
            ruleId: null,
            legalRuleId: "LR-1",
            status: ACTIVE_BASELINE_ITEM_STATUSES.MISSING,
            resultId: null,
            revision: null,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      activeBaselineSchema.safeParse({
        activeRuleSetVersionId: null,
        items: [],
        extra: 1,
      }).success,
    ).toBe(false);
  });
});
